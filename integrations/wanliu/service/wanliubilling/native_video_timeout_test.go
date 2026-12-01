package unihub

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

func TestNativeVideoUnconfirmedSubmission(t *testing.T) {
	const requestID = "rc52-submit"
	for _, tc := range []struct {
		name, request, reason string
		status                int
	}{
		{"rejected with request ID", requestID, "rejected_without_receipt", 502},
		{"rejected without identifiers", "", "missing_native_id", 400},
		{"unreadable success with request ID", requestID, "receipt_not_found", 200},
		{"unreadable success without identifiers", "", "missing_native_id", 202},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var posts, timeouts atomic.Int64
			var offline atomic.Bool
			hold := uuid.NewString()
			id := "video_" + strings.Repeat("a", 64)
			mux := http.NewServeMux()
			mux.HandleFunc("POST /internal/billing/v1/holds/"+hold+"/commit", func(w http.ResponseWriter, r *http.Request) {
				_ = json.NewEncoder(w).Encode(gin.H{"hold": gin.H{"id": hold, "status": "in_flight", "upstreamRef": id, "committedBy": "bridge", "commitAttempt": 1}})
			})
			mux.HandleFunc("POST /v1/videos", func(w http.ResponseWriter, r *http.Request) {
				posts.Add(1)
				if tc.request != "" {
					w.Header().Set(common.RequestIdKey, tc.request)
				}
				w.WriteHeader(tc.status)
			})
			mux.HandleFunc("GET /api/log/token", func(w http.ResponseWriter, r *http.Request) {
				if offline.Load() {
					w.WriteHeader(503)
					return
				}
				_, _ = w.Write([]byte(`{"success":true,"data":[]}`))
			})
			mux.HandleFunc("POST /internal/billing/v1/holds/"+hold+"/native-receipt-timeout", func(w http.ResponseWriter, r *http.Request) {
				var body map[string]string
				if json.NewDecoder(r.Body).Decode(&body) != nil || body["dispatchRef"] != id || body["nativeRequestId"] != tc.request || body["reason"] != tc.reason {
					t.Error("timeout did not identify the exact dispatch and evidence")
				}
				switch timeouts.Add(1) {
				case 1:
					w.WriteHeader(409)
					_, _ = w.Write([]byte(`{"error":"receipt_timeout_unavailable"}`))
					return
				case 2:
					w.WriteHeader(502) // An audited release succeeded but its reply was lost.
					return
				}
				_ = json.NewEncoder(w).Encode(gin.H{"holdId": hold, "status": "released"})
			})
			server := httptest.NewServer(mux)
			defer server.Close()
			cfg := Config{Enabled: true, UpstreamBaseURL: server.URL, InternalURL: server.URL, ExecutorID: "bridge", UpstreamAPIKey: "fixture"}
			dir := filepath.Join(t.TempDir(), "video")
			start := func() *NativeVideo {
				v, err := StartNativeVideo(t.Context(), NewClient(cfg), dir)
				require.NoError(t, err)
				v.cancel()
				v.wg.Wait() // Step the worker through each crash boundary.
				return v
			}
			v := start()
			defer func() { require.NoError(t, v.Close()) }()
			ctx := t.Context()
			job := &videoJob{ID: id, Hold: hold, Phase: "reserved", Deadline: time.Now().Add(time.Hour), Body: json.RawMessage(`{}`)}
			_ = v.advance(ctx, job) // A 2xx with a lost body can return a decode error.
			load := func() *videoJob {
				j, err := v.load(ctx, id)
				require.NoError(t, err)
				return j
			}
			job = load()
			require.Equal(t, tc.status, job.SubmitHTTPStatus)
			require.Equal(t, tc.request, job.NativeRequestID)
			require.Equal(t, "polling", job.Phase)
			require.NoError(t, v.advance(ctx, job))
			require.Equal(t, "unconfirmed", load().Phase)
			if tc.reason == "receipt_not_found" {
				job.Deadline = time.Now().Add(-23 * time.Hour)
				require.NoError(t, v.advance(ctx, job))
				require.Equal(t, "unconfirmed", load().Phase)
			}
			job.Deadline = time.Now().Add(-25 * time.Hour)
			require.NoError(t, v.save(ctx, job, time.Hour))
			require.NoError(t, v.Close())
			offline.Store(true)
			v = start()
			job = load()
			if tc.request != "" {
				require.Error(t, v.advance(ctx, job), "outage is not a healthy empty receipt lookup")
				require.Equal(t, "unconfirmed", load().Phase)
			}
			offline.Store(false)
			require.NoError(t, v.advance(ctx, job))
			require.Equal(t, "timing_out", load().Phase)
			require.Zero(t, timeouts.Load())
			require.NoError(t, v.advance(ctx, load()))
			require.Equal(t, "unconfirmed", load().Phase, "ledger clock governs eligibility")
			require.NoError(t, v.advance(ctx, load()))
			require.Error(t, v.advance(ctx, load()))
			require.Equal(t, "timing_out", load().Phase)
			require.NoError(t, v.advance(ctx, load()))
			job = load()
			require.Equal(t, "done", job.Phase)
			require.Equal(t, "failed", job.Status)
			require.Equal(t, tc.reason, job.TimeoutReason)
			var inactive bool
			require.NoError(t, v.db.QueryRow("SELECT due IS NULL FROM jobs WHERE id=?", id).Scan(&inactive))
			require.True(t, inactive)
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			videoReply(c, job, 200)
			require.Equal(t, "released", w.Header().Get("X-UniHub-Billing-State"))
			require.Equal(t, "0", w.Header().Get("X-UniHub-Settled-Units"))
			require.Contains(t, w.Body.String(), tc.reason)
			require.EqualValues(t, 1, posts.Load())
			require.EqualValues(t, 3, timeouts.Load())
		})
	}
}

// Old acknowledged jobs and never-acknowledged reservations used NULL due
// times. Reopening the spool must schedule both, without another native POST.
func TestNativeVideoRecoverUnscheduledIntents(t *testing.T) {
	var releases atomic.Int64
	hold := uuid.NewString()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /api/log/token":
			_, _ = w.Write([]byte(`{"success":true,"data":[]}`))
		case "GET /internal/billing/v1/holds/" + hold:
			releases.Add(1)
			_ = json.NewEncoder(w).Encode(gin.H{"hold": gin.H{"id": hold, "requestId": "ledger-request", "status": "released", "authorizedUnits": "19", "releasedUnits": "19", "settledUnits": "0", "upstreamRef": "old-video"}})
		default:
			t.Error("unexpected dispatch or ledger write")
			w.WriteHeader(500)
		}
	}))
	defer server.Close()
	client := NewClient(Config{Enabled: true, InternalURL: server.URL, UpstreamBaseURL: server.URL, UpstreamAPIKey: "fixture"})
	dir := filepath.Join(t.TempDir(), "video")
	v, err := StartNativeVideo(t.Context(), client, dir)
	require.NoError(t, err)
	v.cancel()
	v.wg.Wait()
	for _, j := range []*videoJob{
		{ID: "old-video", Hold: hold, LedgerRequest: "ledger-request", Phase: "unconfirmed"},
		{ID: "old-reservation", Created: time.Now().Add(-time.Hour).Unix(), Phase: "creating"},
	} {
		require.NoError(t, v.save(t.Context(), j, -1))
	}
	require.NoError(t, v.Close())
	v, err = StartNativeVideo(t.Context(), client, dir)
	require.NoError(t, err)
	defer v.Close()
	require.Eventually(t, func() bool {
		v.signal()
		var resolved int
		err := v.db.QueryRow("SELECT count(*) FROM jobs WHERE due IS NULL AND json_extract(record,'$.Status')='failed'").Scan(&resolved)
		return err == nil && resolved == 2
	}, 3*time.Second, 10*time.Millisecond)
	require.EqualValues(t, 1, releases.Load())
}

func TestNativeVideoAcknowledgedTaskWithoutSubmitLog(t *testing.T) {
	taskID := "task_" + strings.Repeat("9", 32)
	var terminal atomic.Bool
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/log/token", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"success":true,"data":[]}`))
	})
	mux.HandleFunc("GET /v1/video/generations/"+taskID, func(w http.ResponseWriter, r *http.Request) {
		status := "IN_PROGRESS"
		var finished int64
		if terminal.Load() {
			status, finished = "FAILURE", time.Now().Unix()
		}
		_ = json.NewEncoder(w).Encode(gin.H{"code": "success", "data": gin.H{"id": 7, "task_id": taskID, "user_id": 9, "action": "text_to_video", "status": status, "finish_time": finished, "properties": gin.H{"origin_model_name": "wan3.0-video"}}})
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	v, err := StartNativeVideo(t.Context(), NewClient(Config{Enabled: true, UpstreamBaseURL: server.URL, UpstreamAPIKey: "fixture"}), filepath.Join(t.TempDir(), "video"))
	require.NoError(t, err)
	defer v.Close()
	v.cancel()
	v.wg.Wait()
	j := &videoJob{ID: "task-only", Phase: "polling", NativeID: taskID, Meter: routeMeter{ModelID: "wan3.0-video"}, Deadline: time.Now().Add(-8 * 24 * time.Hour)}
	require.NoError(t, v.advance(t.Context(), j))
	require.Equal(t, "unconfirmed", j.Phase)
	terminal.Store(true)
	require.NoError(t, v.advance(t.Context(), j))
	require.Equal(t, "timing_out", j.Phase)
	require.Equal(t, "missing_native_id", j.TimeoutReason)

	// With a durable submit receipt, an unproved failure is also auditable,
	// after the additional review day. Its provisional quota is never charged.
	j.Submit = &videoSubmitEvidence{RequestID: "native-req", TaskID: taskID, Quota: 20}
	j.NativeRequestID, j.Phase, j.TimeoutReason = j.Submit.RequestID, "polling", ""
	j.Deadline = time.Now().Add(-time.Hour)
	require.NoError(t, v.advance(t.Context(), j))
	require.Equal(t, "unconfirmed", j.Phase)
	j.Deadline = time.Now().Add(-25 * time.Hour)
	require.NoError(t, v.advance(t.Context(), j))
	require.Equal(t, "timing_out", j.Phase)
	require.Equal(t, "receipt_unverifiable", j.TimeoutReason)

}
