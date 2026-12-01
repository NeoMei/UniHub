package unihub

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func journalTestMeter() routeMeter {
	return routeMeter{
		RouteID: "native:test-image", ModelID: "test-image", Operation: "image_generation",
		Unit: "网关消费额度", MeterVersion: nativeQuotaMeter, RouterRateVersion: "original-version",
		BaseAmountDecimal: "0.000000123456", MinBillableQty: "1",
	}
}

func TestNativeReconcileJournalPrivacy(t *testing.T) {
	client := NewClient(Config{})
	for _, dir := range []string{"", "relative"} {
		_, err := StartNativeReconciler(t.Context(), client, dir)
		require.Error(t, err)
		require.Nil(t, client.reconciler)
	}
	dir := filepath.Join(t.TempDir(), "journal")
	require.NoError(t, os.Mkdir(dir, 0700))
	require.NoError(t, os.Chmod(dir, 0755))
	_, err := StartNativeReconciler(t.Context(), client, dir)
	require.Error(t, err)
	require.NoError(t, os.Chmod(dir, 0700))
	require.NoError(t, os.Symlink(filepath.Join(dir, "elsewhere"), filepath.Join(dir, "native-receipts.sqlite")))
	_, err = StartNativeReconciler(t.Context(), client, dir)
	require.Error(t, err)
	require.Nil(t, client.reconciler)
}

func TestNativeReconcileTrackAndDone(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")
	client := NewClient(Config{})
	r, err := StartNativeReconciler(t.Context(), client, dir)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, r.Close()) })
	require.Same(t, r, client.reconciler)

	// The transaction still commits if the caller disconnected after headers.
	disconnected, cancel := context.WithCancel(t.Context())
	cancel()
	meter := journalTestMeter()
	var writers sync.WaitGroup
	failures := make(chan error, 16)
	for range cap(failures) {
		writers.Go(func() { failures <- r.Track(disconnected, "hold", "ref", "native-id", meter, "CNY") })
	}
	writers.Wait()
	close(failures)
	for err := range failures {
		require.NoError(t, err)
	}
	var firstDue, nextDue int64
	require.NoError(t, r.db.QueryRow("SELECT due_ms FROM native_receipts WHERE hold_id = 'hold'").Scan(&firstDue))
	require.Greater(t, firstDue, time.Now().UnixMilli())
	require.NoError(t, r.Track(disconnected, "hold", "ref", "native-id", meter, "CNY"))
	require.Error(t, r.Track(disconnected, "hold", "ref", "other", meter, "CNY"))
	require.Error(t, r.Track(disconnected, "hold", "other", "native-id", meter, "CNY"))
	require.Error(t, r.Track(disconnected, "hold", "ref", "native-id", meter, "USD"))
	meter.BaseAmountDecimal = "0.01"
	require.Error(t, r.Track(disconnected, "hold", "ref", "native-id", meter, "CNY"))
	require.NoError(t, r.db.QueryRow("SELECT due_ms FROM native_receipts WHERE hold_id = 'hold'").Scan(&nextDue))
	require.Equal(t, firstDue, nextDue)
	require.NoError(t, r.Done(disconnected, "hold"))
	require.NoError(t, r.Done(disconnected, "hold"))
	require.ErrorIs(t, r.db.QueryRow("SELECT due_ms FROM native_receipts").Scan(&nextDue), sql.ErrNoRows)
}

func TestNativeReconcileLeaseAndConcurrentDone(t *testing.T) {
	reading, release := make(chan struct{}), make(chan struct{})
	native := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(reading)
		<-release
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer native.Close()
	// Close the gate even if an assertion fails while the request is blocked.
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	cfg := Config{UpstreamBaseURL: native.URL, UpstreamAPIKey: "fake-relay"}
	dir := filepath.Join(t.TempDir(), "receipts")
	open := func() *NativeReconciler {
		db, err := openNativeJournal(t.Context(), dir)
		require.NoError(t, err)
		t.Cleanup(func() { db.Close() })
		return &NativeReconciler{db: db, client: NewClient(cfg)}
	}
	first, second := open(), open()
	handling, finish := context.WithTimeout(t.Context(), 3*time.Minute)
	defer finish()
	require.NoError(t, first.Track(handling, "hold", "dispatch", "native", journalTestMeter(), "CNY"))
	now := time.Now().Add(nativeReceiptGrace + time.Second)
	worked, err := first.reconcileOne(t.Context(), now)
	require.NoError(t, err)
	require.True(t, worked)
	select {
	case <-reading:
		t.Fatal("receipt lookup raced the live response body")
	default:
	}
	finish()
	lookup := make(chan error, 1)
	go func() {
		_, err := first.reconcileOne(t.Context(), now)
		lookup <- err
	}()
	select {
	case <-reading:
	case <-time.After(5 * time.Second):
		t.Fatal("receipt lookup did not start")
	}
	worked, err = second.reconcileOne(t.Context(), now)
	require.NoError(t, err)
	require.False(t, worked, "the live worker already owns this lease")
	require.NoError(t, second.Done(t.Context(), "hold"))
	unblock()
	require.NoError(t, <-lookup)
	worked, err = second.reconcileOne(t.Context(), now.Add(time.Hour))
	require.NoError(t, err)
	require.False(t, worked, "a failed stale attempt must not recreate an acknowledged row")

	handling, finish = context.WithTimeout(t.Context(), time.Minute)
	defer finish()
	require.NoError(t, first.Track(handling, "peer-settled", "dispatch", "native", journalTestMeter(), "CNY"))
	require.NoError(t, second.Done(t.Context(), "peer-settled"))
	finish()
	require.Eventually(t, func() bool {
		_, active := first.foreground.Load("peer-settled")
		return !active
	}, time.Second, time.Millisecond)
}

func TestNativeReceiptTimeoutRequiresClassifiedEvidence(t *testing.T) {
	for _, tc := range []struct {
		name, history, nativeID, wantReason string
		rejected                            bool
	}{
		{"no ID", "", "", "missing_native_id", false},
		{"rejection with only an error log", `{"success":true,"data":[{"request_id":"native","type":5}]}`, "native", "rejected_without_receipt", true},
		{"missing success receipt", `{"success":true,"data":[]}`, "native", "receipt_not_found", false},
		{"conflict", `{"success":true,"data":[{"request_id":"native","model_name":"other","quota":91,"type":2}]}`, "native", "receipt_unverifiable", false},
		{"throttled rejection", "", "native", "", true},
		{"malformed success", `{"success":true}`, "native", "", true},
		{"running task", `{"success":true,"data":[{"request_id":"native","model_name":"test-image","type":2,"quota":20,"other":"{\"is_task\":true,\"task_id\":\"task-1\"}"}]}`, "native", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var reported atomic.Bool
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				switch req.URL.Path {
				case "/api/log/token":
					if tc.nativeID == "" {
						t.Error("unexpected lookup without native ID")
					}
					if tc.history == "" {
						w.WriteHeader(429)
						return
					}
					fmt.Fprint(w, tc.history)
				case "/v1/video/generations/task-1":
					fmt.Fprint(w, `{"code":"success","data":{"task_id":"task-1","status":"IN_PROGRESS"}}`)
				case "/internal/billing/v1/holds/hold/native-receipt-timeout":
					var evidence map[string]string
					assert.NoError(t, json.NewDecoder(req.Body).Decode(&evidence))
					assert.Equal(t, map[string]string{"dispatchRef": "ref", "nativeRequestId": tc.nativeID, "reason": tc.wantReason}, evidence)
					reported.Store(true)
					fmt.Fprint(w, `{"holdId":"hold","status":"released"}`)
				default:
					t.Errorf("unexpected path %s", req.URL.Path)
					w.WriteHeader(404)
				}
			}))
			defer server.Close()
			r := &NativeReconciler{client: NewClient(Config{InternalURL: server.URL, UpstreamBaseURL: server.URL})}
			err := r.recoverDispatch(t.Context(), "hold", nativeDispatchRecord{DispatchRef: "ref", NativeID: tc.nativeID,
				Meter: journalTestMeter(), Currency: "CNY", Rejected: tc.rejected})
			if tc.wantReason == "" {
				require.Error(t, err)
			} else {
				require.NoError(t, err)
			}
			require.Equal(t, tc.wantReason != "", reported.Load())
		})
	}
}
