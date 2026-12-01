package unihub

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"github.com/shopspring/decimal"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const crashTestHold = "fe011e58-cf42-4bfa-9977-b3e4837a845a"

func crashTestConfig(url string) Config {
	return Config{Region: "cn", Currency: "CNY", InternalURL: url, UpstreamBaseURL: url,
		ExecutorID: "test-bridge", ServiceToken: "test-service-secret", UpstreamAPIKey: "test-relay-secret"}
}

func TestNativeReconcileAfterProcessDeath(t *testing.T) {
	if dir := os.Getenv("WANLIU_TEST_CRASH_CHILD_DIR"); dir != "" {
		client := NewClient(crashTestConfig(os.Getenv("WANLIU_TEST_CRASH_FAKE_URL")))
		_, err := StartNativeReconciler(t.Context(), client, dir)
		require.NoError(t, err)
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
		rate := nativeTariff{Meter: journalTestMeter(), unitPrice: decimal.RequireFromString(journalTestMeter().BaseAmountDecimal),
			rates: nativeRates{"image_count": decimal.NewFromInt(100)}}
		handleNativeMetered(c, client, "test-user-secret", rate, []byte(`{"model":"test-image","prompt":"test-private-prompt"}`))
		t.Fatal("dispatch returned before process death")
	}

	// Only headers arrive in the first process. Restart in a new client, lose
	// one settlement acknowledgment, and then return a conflicting replay.
	var submissions, reads, taskReads, posts, debits atomic.Int32
	var commitRef atomic.Value
	dir := filepath.Join(t.TempDir(), "receipt state #1")
	headers := make(chan struct{}, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/internal/billing/v1/holds":
			var req HoldRequest
			assert.NoError(t, json.NewDecoder(r.Body).Decode(&req))
			assert.True(t, req.NativeReceiptRecovery)
			fmt.Fprintf(w, `{"hold":{"id":%q,"status":"reserved","authorizedUnits":"800000","pricingSnapshot":{"nativeReceiptRecovery":true}}}`, crashTestHold)
		case "/internal/billing/v1/holds/" + crashTestHold + "/commit":
			var req struct{ UpstreamRef string }
			if !assert.NoError(t, json.NewDecoder(r.Body).Decode(&req)) || !assert.NotEmpty(t, req.UpstreamRef) {
				w.WriteHeader(400)
				return
			}
			db, err := openNativeJournal(r.Context(), dir)
			if !assert.NoError(t, err) {
				w.WriteHeader(500)
				return
			}
			defer db.Close()
			var savedRef, nativeID string
			assert.NoError(t, db.QueryRow("SELECT json_extract(dispatch, '$.dispatchRef'), json_extract(dispatch, '$.nativeId') FROM native_receipts WHERE hold_id = ?", crashTestHold).Scan(&savedRef, &nativeID))
			assert.Equal(t, req.UpstreamRef, savedRef)
			assert.Empty(t, nativeID)
			commitRef.Store(req.UpstreamRef)
			fmt.Fprintf(w, `{"hold":{"id":%q,"status":"in_flight","commitAttempt":1,"committedBy":"test-bridge","upstreamRef":%q}}`, crashTestHold, req.UpstreamRef)
		case "/v1/images/generations":
			submissions.Add(1)
			w.Header().Set(common.RequestIdKey, "native-crash-id")
			w.(http.Flusher).Flush()
			headers <- struct{}{}
			<-r.Context().Done()
		case "/api/log/token":
			assert.Equal(t, "Bearer test-relay-secret", r.Header.Get("Authorization"))
			if reads.Add(1) == 1 {
				w.Header().Set("Retry-After", "1")
				w.WriteHeader(http.StatusTooManyRequests)
				return
			}
			if posts.Load() > 0 {
				w.WriteHeader(503) // History is unavailable after the ledger applied the debit.
				return
			}
			fmt.Fprint(w, `{"success":true,"data":[{"request_id":"native-crash-id","type":2,"quota":3,"model_name":"test-image","other":"{\"is_task\":true,\"task_id\":\"task-id\"}"}]}`)
		case "/v1/video/generations/task-id":
			taskReads.Add(1)
			fmt.Fprint(w, `{"code":"success","data":{"task_id":"task-id","status":"SUCCESS","quota":91,"properties":{"origin_model_name":"test-image"}}}`)
		case "/internal/billing/v1/holds/" + crashTestHold + "/settle":
			var request map[string]any
			if !assert.NoError(t, json.NewDecoder(r.Body).Decode(&request)) {
				w.WriteHeader(400)
				return
			}
			ref := commitRef.Load().(string)
			usage := map[string]any{"dispatchRef": ref, "nativeRequestId": "native-crash-id", "unit": journalTestMeter().Unit, "modelId": "test-image", "qty": float64(91)}
			official := map[string]any{"nativeQuota": float64(91), "baseAmountDecimal": "0.000000123456", "currency": "CNY", "routerRateVersion": "original-version"}
			assert.Equal(t, map[string]any{"baseAmount": "0.000011234496", "providerCurrency": "CNY", "actualUsage": usage,
				"upstreamRef": "native-crash-id", "officialAmount": official}, request)
			n := posts.Add(1)
			if n == 1 {
				debits.Add(1) // Applied in the ledger, but the response is lost.
				w.WriteHeader(503)
				return
			}
			if n == 2 {
				usage["dispatchRef"] = "different-dispatch"
			}
			json.NewEncoder(w).Encode(gin.H{"duplicate": true, "hold": gin.H{
				"id": crashTestHold, "status": "settled", "settledUnits": "2247", "upstreamRef": "native-crash-id", "actualUsage": usage,
			}})
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	child := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestNativeReconcileAfterProcessDeath$")
	child.Env = append(os.Environ(), "WANLIU_TEST_CRASH_CHILD_DIR="+dir, "WANLIU_TEST_CRASH_FAKE_URL="+server.URL)
	var childOutput bytes.Buffer
	child.Stdout, child.Stderr = &childOutput, &childOutput
	require.NoError(t, child.Start())
	defer func() {
		if child.ProcessState == nil {
			child.Process.Kill()
			child.Wait()
		}
	}()
	select {
	case <-headers:
	case <-time.After(10 * time.Second):
		child.Process.Kill()
		child.Wait()
		t.Fatalf("native headers did not arrive: %s", childOutput.String())
	}
	observer, err := openNativeJournal(t.Context(), dir)
	require.NoError(t, err)
	defer observer.Close()
	var raw []byte
	require.Eventually(t, func() bool {
		return observer.QueryRow("SELECT dispatch FROM native_receipts WHERE hold_id = ? AND json_extract(dispatch, '$.nativeId') <> ''", crashTestHold).Scan(&raw) == nil
	}, 5*time.Second, 10*time.Millisecond)
	require.NoError(t, child.Process.Kill())
	require.Error(t, child.Wait(), "the first bridge must exit without graceful cleanup")
	require.Zero(t, reads.Load())
	require.Zero(t, posts.Load())
	var saved nativeDispatchRecord
	require.NoError(t, json.Unmarshal(raw, &saved))
	require.Equal(t, nativeDispatchRecord{DispatchRef: commitRef.Load().(string), NativeID: "native-crash-id", Meter: journalTestMeter(), Currency: "CNY"}, saved)
	entries, err := os.ReadDir(dir)
	require.NoError(t, err)
	for _, e := range entries {
		info, err := e.Info()
		require.NoError(t, err)
		require.Zero(t, int(info.Mode().Perm()&0077))
		content, err := os.ReadFile(filepath.Join(dir, e.Name()))
		require.NoError(t, err)
		for _, secret := range []string{"test-user-secret", "test-service-secret", "test-relay-secret", "test-private-prompt"} {
			require.NotContains(t, string(content), secret)
		}
	}

	// Advance only the scheduling timestamp to keep the test fast. The
	// restarted worker performs every claim and settlement on its normal loop.
	makeDue := func() {
		_, err := observer.Exec("UPDATE native_receipts SET due_ms = 0 WHERE hold_id = ?", crashTestHold)
		require.NoError(t, err)
	}
	makeDue()
	cfg := crashTestConfig(server.URL)
	cfg.Currency = "USD" // The stored dispatch still settles in CNY.
	recovered, err := StartNativeReconciler(context.Background(), NewClient(cfg), dir)
	require.NoError(t, err)
	defer recovered.Close()
	for failures := 1; failures <= 3; failures++ {
		require.Eventually(t, func() bool {
			var count int
			var due int64
			err := observer.QueryRow("SELECT failures, due_ms FROM native_receipts WHERE hold_id = ?", crashTestHold).Scan(&count, &due)
			return err == nil && count == failures && due > time.Now().UnixMilli()
		}, 10*time.Second, 20*time.Millisecond)
		if failures == 1 {
			require.EqualValues(t, 0, posts.Load(), "a 429 cannot settle or release a hold")
			continue // Actually wait through the first scheduled backoff.
		}
		if failures == 2 {
			require.NoError(t, recovered.Close())
			recovered, err = StartNativeReconciler(context.Background(), NewClient(cfg), dir)
			require.NoError(t, err)
			defer recovered.Close()
		}
		makeDue()
	}
	require.Eventually(t, func() bool {
		var remaining int
		return observer.QueryRow("SELECT count(*) FROM native_receipts").Scan(&remaining) == nil && remaining == 0
	}, 5*time.Second, 20*time.Millisecond)
	require.EqualValues(t, 1, submissions.Load())
	require.EqualValues(t, 3, posts.Load())
	require.EqualValues(t, 1, taskReads.Load(), "replay must use the durably recorded final task debit")
	require.EqualValues(t, 1, debits.Load())
}
