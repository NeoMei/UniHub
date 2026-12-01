package unihub

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"encoding/base64"
	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

func TestNativeVideoInput(t *testing.T) {
	for _, m := range []string{"wan3.0-video", "wan3.0-video-prime", "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115"} {
		raw, _ := json.Marshal(gin.H{"model": m, "prompt": "a cat", "seconds": "6", "size": "1280x720"})
		got, err := prepareVideo(raw)
		require.NoError(t, err)
		var wire map[string]any
		require.NoError(t, json.Unmarshal(got.body, &wire))
		require.Equal(t, float64(6), wire["seconds"])
		if strings.HasPrefix(m, "wan") {
			require.Equal(t, map[string]float64{"seconds": 6}, got.facts)
			require.Equal(t, "720P", wire["resolution"])
		} else {
			require.Equal(t, map[string]float64{"tokens": 129600}, got.facts)
			require.Equal(t, map[string]any{"resolution": "720p", "ratio": "16:9"}, wire["metadata"])
		}
	}
	for _, field := range []string{`"seconds":-1`, `"seconds":null`, `"seconds":31`, `"seconds":4.5`, `"size":"1080p"`, `"size":null`, `"task_id":"foreign"`, `"metadata":{}`, `"input_reference":"x"`, `"n":2`, `"size":"4k"`, `"prompt":"a --dur 30"`} {
		_, err := prepareVideo([]byte(`{"model":"doubao-seedance-2-5-flash-261115","prompt":"a",` + field + `}`))
		require.Error(t, err, field)
	}
}

func TestNativeVideoRequiresPrivateSpool(t *testing.T) {
	client := NewClient(Config{Enabled: true, UpstreamBaseURL: "http://localhost", UpstreamAPIKey: uuid.NewString()})
	dir := filepath.Join(t.TempDir(), "spool")
	require.NoError(t, os.Mkdir(dir, 0700))
	require.NoError(t, os.Chmod(dir, 0755))
	_, err := StartNativeVideo(t.Context(), client, dir)
	require.ErrorContains(t, err, "private")
	require.False(t, client.videoAvailable())
}

func TestNativeVideoWorkerSurvivesLostReplies(t *testing.T) {
	gin.SetMode(gin.TestMode)
	const model = "wan3.0-video"
	key, other := "uh_live_"+uuid.NewString(), "uh_live_"+uuid.NewString()
	relayKey := uuid.NewString()
	var submits, polls, settles, charges, holds, contents atomic.Int64
	var proof, protected, historyGone atomic.Bool
	var nativeID atomic.Value
	var settleMu sync.Mutex
	var settled map[string]any
	store := filepath.Join(t.TempDir(), "spool")
	hold := uuid.NewString()
	prices := nativePriceList{Success: true, GroupRatios: map[string]json.RawMessage{"default": json.RawMessage("1")},
		Endpoints: map[string]nativeEndpoint{"openai": {"POST", "/v1/chat/completions"}},
		Rows: []nativePriceRow{{Model: model, Mode: "tiered_expr", Expr: `u("seconds") * 0.2`, Groups: []string{"default"}, Endpoints: []string{"openai"},
			Schema: map[string]nativeUsageField{"seconds": {Type: "number", Unit: "second"}}}}}
	native := gin.New()
	native.GET("/api/status", func(c *gin.Context) {
		c.Data(200, "application/json", []byte(`{"success":true,"data":{"quota_per_unit":500000,"usd_exchange_rate":7.3}}`))
	})
	native.GET("/api/pricing", func(c *gin.Context) { c.JSON(200, prices) })
	native.Use(func(c *gin.Context) {
		if c.GetHeader("Authorization") != "Bearer "+relayKey {
			c.AbortWithStatus(401)
			return
		}
		c.Next()
	})
	native.GET("/v1/models", func(c *gin.Context) { c.JSON(200, gin.H{"data": []gin.H{{"id": model}}}) })
	native.GET("/api/log/token", func(c *gin.Context) {
		records := []gin.H{}
		if id := nativeID.Load(); id != nil && !historyGone.Load() {
			other, _ := json.Marshal(gin.H{"is_task": true, "task_id": id, "request_path": "/v1/videos", "billing_mode": "tiered_expr", "expr_b64": base64.StdEncoding.EncodeToString([]byte(prices.Rows[0].Expr)),
				"group_ratio": 1, "usage_facts": gin.H{"seconds": 5, "resolution": "720P"}})
			records = append(records, gin.H{"request_id": "native-submit", "model_name": model, "type": 2, "quota": 500000, "other": string(other)})
			if proof.Load() {
				delta, _ := json.Marshal(gin.H{"is_task": true, "task_id": id, "pre_consumed_quota": 500000, "actual_quota": 9000})
				records = append(records, gin.H{"model_name": model, "type": 6, "quota": 491000, "other": string(delta)})
			}
		}
		c.JSON(200, gin.H{"success": true, "data": records})
	})
	native.POST("/v1/videos", func(c *gin.Context) {
		nativeID.Store("task_" + strings.Repeat("a", 32))
		submits.Add(1)
		// A failed submit reply can still have a correlated native debit.
		c.Header(common.RequestIdKey, "native-submit")
		c.Data(502, "application/json", []byte("{"))
	})
	native.GET("/v1/video/generations/:id", func(c *gin.Context) {
		polls.Add(1)
		if c.Param("id") != nativeID.Load() {
			c.Status(404)
			return
		}
		data := gin.H{}
		quota := int64(500000)
		if proof.Load() {
			quota = 9000
		}
		c.JSON(200, gin.H{"code": "success", "data": gin.H{"id": 12, "user_id": 22, "task_id": c.Param("id"), "action": "text_to_video", "status": "SUCCESS", "finish_time": time.Now().Unix(),
			"quota": quota, "properties": gin.H{"origin_model_name": model}, "data": data}})
	})
	native.GET("/v1/videos/:id/content", func(c *gin.Context) {
		if c.Param("id") != nativeID.Load() {
			c.Status(404)
			return
		}
		contents.Add(1)
		c.Data(200, "video/mp4", []byte("clip"))
	})
	up := httptest.NewServer(native)
	defer up.Close()

	client := NewClient(Config{Enabled: true, Region: "cn", Currency: "CNY", ExecutorID: "bridge", UpstreamBaseURL: up.URL, UpstreamAPIKey: relayKey})
	rates, err := client.nativeTariffs(t.Context())
	require.NoError(t, err)
	meter := rates[model].Meter
	require.Equal(t, model, meter.ModelID)
	billing := http.NewServeMux()
	write := func(w http.ResponseWriter, obj any) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(obj)
	}
	billing.HandleFunc("POST /internal/billing/v1/catalog", func(w http.ResponseWriter, r *http.Request) {
		write(w, gin.H{"hasAppSeat": true, "region": "cn", "currency": "CNY", "models": []gin.H{{"modelId": model, "operations": []string{"video_generation"}, "routes": []routeMeter{meter}}}})
	})
	billing.HandleFunc("POST /internal/billing/v1/holds", func(w http.ResponseWriter, r *http.Request) {
		holds.Add(1)
		var req HoldRequest
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.APIKey != key || req.BaseAmount != "7.3" || !req.NativeReceiptRecovery || req.ReconcileTTLSeconds != 3600 {
			t.Error("incorrect bounded reservation")
		}
		write(w, gin.H{"hold": gin.H{"id": hold, "status": "reserved", "authorizedUnits": "10000", "reconcileDeadline": time.Now().Add(time.Hour), "pricingSnapshot": gin.H{"nativeReceiptRecovery": protected.Load()}}})
	})
	billing.HandleFunc("POST /internal/billing/v1/holds/"+hold+"/commit", func(w http.ResponseWriter, r *http.Request) {
		var data map[string]any
		_ = json.NewDecoder(r.Body).Decode(&data)
		write(w, gin.H{"hold": gin.H{"id": hold, "status": "in_flight", "commitAttempt": 1, "committedBy": "bridge", "upstreamRef": data["upstreamRef"]}})
	})
	billing.HandleFunc("POST /internal/billing/v1/holds/"+hold+"/settle", func(w http.ResponseWriter, r *http.Request) {
		sets := settles.Add(1)
		var req SettleRequest
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.BaseAmount != "0.1314" || req.UpstreamRef != nativeID.Load() {
			t.Error("incorrect final ledger amount")
		}
		if sets == 1 {
			http.Error(w, "ledger offline", 503)
			return
		}
		settleMu.Lock()
		defer settleMu.Unlock()
		if settled == nil {
			charges.Add(1)
			settled = gin.H{"id": hold, "status": "settled", "settledUnits": "27", "upstreamRef": req.UpstreamRef, "actualUsage": req.ActualUsage}
		}
		if sets == 2 {
			http.Error(w, "response lost", 502)
			return
		}
		write(w, gin.H{"hold": settled, "duplicate": true, "platformDifferenceUnits": "0"})
	})
	ledger := httptest.NewServer(billing)
	defer ledger.Close()
	client.cfg.InternalURL = ledger.URL

	start := func() (*NativeVideo, *gin.Engine) {
		client = NewClient(client.cfg) // A restart also discards all receipt caches.
		v, err := StartNativeVideo(context.Background(), client, store)
		require.NoError(t, err)
		require.Eventually(t, client.videoAvailable, 2*time.Second, 10*time.Millisecond)
		router := gin.New()
		router.Use(v.Middleware())
		Register(router, client)
		return v, router
	}
	v, router := start()
	defer func() {
		if v != nil {
			v.Close()
		}
	}()
	_, err = StartNativeVideo(t.Context(), client, store)
	require.Error(t, err)
	call := func(method, path, owner, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		req.Header.Set("Authorization", "Bearer "+owner)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Request-Id", "repeatable")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	body := `{"model":"wan3.0-video","prompt":"a cat"}`
	// A ledger that has not enabled protected video reservations cannot dispatch.
	require.Equal(t, 503, call("POST", "/v1/videos", key, body).Code)
	require.Zero(t, submits.Load())
	protected.Store(true)
	resp := call("POST", "/v1/videos", key, body)
	require.Equal(t, 202, resp.Code, resp.Body.String())
	var ack struct{ ID string }
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &ack))
	require.Regexp(t, videoPublicID, ack.ID)
	require.Eventually(t, func() bool { return submits.Load() == 1 }, 3*time.Second, 10*time.Millisecond)
	require.Equal(t, 200, call("POST", "/v1/videos", key, body).Code)
	require.Equal(t, 409, call("POST", "/v1/videos", key, strings.ReplaceAll(body, "cat", "dog")).Code)
	require.Equal(t, 404, call("GET", "/v1/videos/"+ack.ID, other, "").Code)
	require.Equal(t, 404, call("GET", "/v1/videos/"+nativeID.Load().(string), key, "").Code)
	require.Equal(t, 404, call("GET", "/v1/videos/"+ack.ID+"/content", other, "").Code)
	require.Zero(t, contents.Load())
	require.Equal(t, 409, call("GET", "/v1/videos/"+ack.ID+"/content", key, "").Code)
	require.NoError(t, v.Close())
	v = nil
	v, router = start()
	// Advance the persistent due time to exercise retries without wall-clock sleeps.
	tick := func() {
		_, err := v.db.Exec("UPDATE jobs SET due=0 WHERE due IS NOT NULL")
		require.NoError(t, err)
		v.signal()
	}
	require.Eventually(t, func() bool { tick(); return polls.Load() >= 3 }, 8*time.Second, 20*time.Millisecond)
	require.Zero(t, settles.Load(), "repeated terminal status still carried the provisional quota")
	proof.Store(true)
	require.Eventually(t, func() bool { tick(); return settles.Load() == 1 }, 8*time.Second, 20*time.Millisecond)
	v.cancel()
	v.wg.Wait()
	require.Zero(t, charges.Load())
	j, err := v.load(t.Context(), ack.ID)
	require.NoError(t, err)
	require.Equal(t, "settling", j.Phase)
	require.NotEmpty(t, j.Proof)
	j.Deadline = time.Now().Add(-8 * 24 * time.Hour)
	require.NoError(t, v.save(t.Context(), j, 0))
	historyGone.Store(true)
	require.NoError(t, v.Close())
	v = nil
	v, router = start()
	require.Eventually(t, func() bool { tick(); j, err := v.load(t.Context(), ack.ID); return err == nil && j.Phase == "done" }, 8*time.Second, 20*time.Millisecond)
	require.EqualValues(t, 1, submits.Load())
	require.EqualValues(t, 1, charges.Load())
	require.EqualValues(t, 2, holds.Load()) // the same idempotent reservation was read twice
	final := call("GET", "/v1/videos/"+ack.ID, key, "")
	require.Equal(t, 200, final.Code)
	require.Contains(t, final.Body.String(), "completed")
	require.Equal(t, "27", final.Header().Get("X-UniHub-Settled-Units"))
	require.Equal(t, "clip", call("GET", "/v1/videos/"+ack.ID+"/content", key, "").Body.String())
	require.EqualValues(t, 1, contents.Load())
}

func TestNativeVideoStockNoDelta(t *testing.T) {
	wan := `{"output":{"task_status":"SUCCEEDED","resolution":"720P"},"usage":{"input_video_duration":0,"output_video_duration":5,"served_model":"wan3.0-video-prime"}}`
	ark := `{"status":"succeeded","usage":{"completion_tokens":108000},"content":{"resolution":"720p"}}`
	for _, tc := range []struct {
		model, expr, body string
		facts             map[string]any
	}{
		{"wan3.0-video", `u("resolution") == "720P" ? u("seconds") * 2 : u("seconds") * 4`, wan, map[string]any{"resolution": "720P", "seconds": 5.0}},
		{"wan3.0-video-prime", `u("served_model") == "wan3.0-video-prime" ? u("seconds") * 3 : u("seconds") * 2`, wan, map[string]any{"served_model": "wan3.0-video-prime", "seconds": 5.0}},
		{"doubao-seedance-2-5-260628", `u("video_input") == "video" ? u("tokens") * 46 : u("tokens") * 70`, ark, map[string]any{"tokens": 108000.0, "video_input": "none"}},
		{"doubao-seedance-2-5-flash-261115", `u("tokens") * 46 / 1000000`, ark, map[string]any{"tokens": 108000.0, "video_input": "none"}},
	} {
		t.Run(tc.model, func(t *testing.T) {
			s := &videoSubmitEvidence{Expr: tc.expr, Facts: tc.facts, Group: 1.25}
			require.True(t, videoNoDelta(tc.model, s, []byte(tc.body)))
			if tc.model == "wan3.0-video" {
				var body map[string]any
				require.NoError(t, json.Unmarshal([]byte(tc.body), &body))
				expected := tc.facts["resolution"].(string)
				numeric, err := strconv.Atoi(strings.TrimSuffix(expected, "P"))
				require.NoError(t, err)
				body["usage"].(map[string]any)["SR"] = numeric
				b, err := json.Marshal(body)
				require.NoError(t, err)
				require.True(t, videoNoDelta(tc.model, s, b))
			}
			different := strings.ReplaceAll(strings.ReplaceAll(tc.body, "108000", "108001"), "duration\":5", "duration\":6")
			require.False(t, videoNoDelta(tc.model, s, []byte(different)))
			require.False(t, videoNoDelta(tc.model, s, []byte("{}")))
			if tc.model == "wan3.0-video-prime" {
				require.False(t, videoNoDelta(tc.model, s, []byte(strings.ReplaceAll(tc.body, "wan3.0-video-prime", "wan3.0-video"))))
			}
		})
	}
}

func TestNativeVideoRejectsUncorrelatedAccounting(t *testing.T) {
	id := "task_" + strings.Repeat("f", 32)
	j := &videoJob{NativeRequestID: "request", NativeID: id, MaxQuota: 100, Meter: routeMeter{ModelID: "wan3.0-video"}}
	meta := gin.H{"is_task": true, "task_id": id, "request_path": "/v1/videos", "billing_mode": "tiered_expr", "expr_b64": base64.StdEncoding.EncodeToString([]byte(`u("seconds") * 2`)), "group_ratio": 1, "usage_facts": gin.H{"seconds": 5.0}}
	raw, _ := json.Marshal(meta)
	amount := int64(10)
	sub := nativeReceipt{Type: 2, Model: j.Meter.ModelID, RequestID: "request", Quota: &amount, Other: string(raw)}
	var err error
	j.Submit, err = videoSubmitReceipt(j, []nativeReceipt{sub})
	require.NoError(t, err)
	_, err = videoSubmitReceipt(j, []nativeReceipt{sub, sub})
	require.Error(t, err)
	meta["task_id"] = "task_" + strings.Repeat("a", 32)
	raw, _ = json.Marshal(meta)
	sub.Other = string(raw)
	_, err = videoSubmitReceipt(j, []nativeReceipt{sub})
	require.Error(t, err)
	zero := int64(0)
	r := videoReceipt{TaskID: id, Quota: &zero, Status: "FAILURE"}
	raw, _ = json.Marshal(gin.H{"is_task": true, "task_id": id, "reason": "native failure"})
	refund := nativeReceipt{Model: j.Meter.ModelID, Type: 6, Quota: &amount, Other: string(raw)}
	proof, err := videoFinalEvidence(j, r, []nativeReceipt{refund})
	require.NoError(t, err)
	require.Equal(t, "native_task_refund", proof)
	_, err = videoFinalEvidence(j, r, nil)
	require.Error(t, err)
	refund.Model = "other"
	_, err = videoFinalEvidence(j, r, []nativeReceipt{refund})
	require.Error(t, err)
}

func TestStartGatewayVideoIsolation(t *testing.T) {
	const videoModel = "wan3.0-video"
	prices := nativeTestPricing(`p * 1 + c * 2`)
	video := nativePriceRow{Model: videoModel, Groups: []string{"default"}, Endpoints: []string{"openai"}, Mode: "tiered_expr", Expr: `u("seconds") * 0.2`, Schema: map[string]nativeUsageField{"seconds": {Type: "number", Unit: "second"}}}
	hidden := video
	hidden.Model = "wan3.0-video-prime" // Priced but absent from the relay key's model list.
	prices.Rows = append(prices.Rows, video, hidden)
	var readable atomic.Bool
	var probes atomic.Int64
	var published []CatalogModel
	upstream := http.NewServeMux()
	reply := func(w http.ResponseWriter, body any) { _ = json.NewEncoder(w).Encode(body) }
	upstream.HandleFunc("GET /api/status", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(nativeTestStatus)) })
	upstream.HandleFunc("GET /api/pricing", func(w http.ResponseWriter, r *http.Request) { reply(w, prices) })
	upstream.HandleFunc("GET /v1/models", func(w http.ResponseWriter, r *http.Request) {
		reply(w, gin.H{"data": []gin.H{{"id": "test/Chat"}, {"id": videoModel}, {"id": "unsupported-video"}}})
	})
	upstream.HandleFunc("GET /api/log/self", func(w http.ResponseWriter, r *http.Request) {
		reply(w, gin.H{"success": true, "data": gin.H{"total": 0, "items": []any{}}})
	})
	upstream.HandleFunc("GET /api/log/token", func(w http.ResponseWriter, r *http.Request) {
		probes.Add(1)
		if !readable.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		reply(w, gin.H{"success": true, "data": []any{}})
	})
	upstream.HandleFunc("POST /internal/billing/v1/catalog", func(w http.ResponseWriter, r *http.Request) {
		reply(w, gin.H{"hasAppSeat": true, "region": "cn", "currency": "CNY", "models": published})
	})
	server := httptest.NewServer(upstream)
	defer server.Close()
	cfg := Config{Enabled: true, Region: "cn", Currency: "CNY", InternalURL: server.URL, ServiceToken: uuid.NewString(), UpstreamBaseURL: server.URL, UpstreamAPIKey: uuid.NewString(), NativeUsageToken: uuid.NewString()}
	rates, err := NewClient(cfg).nativeTariffs(t.Context())
	require.NoError(t, err)
	for _, name := range []string{"test/Chat", videoModel, hidden.Model} {
		m := rates[name].Meter
		require.Equal(t, name, m.ModelID)
		published = append(published, CatalogModel{ModelID: name, Operations: []string{m.Operation}, Routes: []CatalogRoute{{RouteID: m.RouteID, Operation: m.Operation, Unit: m.Unit, MeterVersion: m.MeterVersion, RouterRateVersion: m.RouterRateVersion}}})
	}

	for _, kind := range []string{"unconfigured", "invalid spool", "receipt outage"} {
		t.Run(kind, func(t *testing.T) {
			t.Setenv("UNIHUB_RECEIPT_STATE_DIR", "")
			dir := ""
			switch kind {
			case "invalid spool":
				dir = "relative-spool"
			case "receipt outage":
				dir = filepath.Join(t.TempDir(), "video")
			}
			t.Setenv("UNIHUB_VIDEO_SPOOL_DIR", dir)
			readable.Store(false)
			router := gin.New()
			stop, err := StartGateway(t.Context(), router, cfg)
			require.NoError(t, err)
			defer stop()
			routeIDs := func() []string {
				req := httptest.NewRequest("GET", "/api/internal/unihub/route-catalog?region=cn&currency=CNY", nil)
				req.Header.Set("X-UniHub-Service-Token", cfg.ServiceToken)
				rec := httptest.NewRecorder()
				router.ServeHTTP(rec, req)
				require.Equal(t, 200, rec.Code)
				var body struct{ Routes []routeMeter }
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
				var ids []string
				for _, r := range body.Routes {
					ids = append(ids, r.ModelID)
				}
				return ids
			}
			modelIDs := func() []string {
				req := httptest.NewRequest("GET", "/v1/models", nil)
				req.Header.Set("Authorization", "Bearer uh_live_fixture")
				rec := httptest.NewRecorder()
				router.ServeHTTP(rec, req)
				require.Equal(t, 200, rec.Code)
				var body struct{ Data []struct{ ID string } }
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
				var ids []string
				for _, m := range body.Data {
					ids = append(ids, m.ID)
				}
				return ids
			}
			require.Equal(t, []string{"test/Chat"}, routeIDs())
			require.Equal(t, []string{"test/Chat"}, modelIDs())
			if kind == "receipt outage" {
				req := httptest.NewRequest("POST", "/v1/videos", strings.NewReader(`{"model":"wan3.0-video","prompt":"a cat"}`))
				req.Header.Set("Authorization", "Bearer uh_live_fixture")
				req.Header.Set("Content-Type", "application/json")
				rec := httptest.NewRecorder()
				router.ServeHTTP(rec, req)
				require.Equal(t, http.StatusServiceUnavailable, rec.Code)
				require.Eventually(t, func() bool { return probes.Load() > 0 }, time.Second, 10*time.Millisecond)
				readable.Store(true)
				require.Eventually(t, func() bool { return len(routeIDs()) == 2 }, 4*time.Second, 25*time.Millisecond)
				require.ElementsMatch(t, []string{"test/Chat", videoModel}, routeIDs())
				require.ElementsMatch(t, []string{"test/Chat", videoModel}, modelIDs())
				// The video middleware handles this before the generic route map.
				req = httptest.NewRequest("POST", "/v1/videos", nil)
				req.Header.Set("Authorization", "Bearer uh_live_fixture")
				rec = httptest.NewRecorder()
				router.ServeHTTP(rec, req)
				require.Equal(t, http.StatusUnsupportedMediaType, rec.Code)
			} else {
				require.Zero(t, probes.Load())
			}
		})
	}
}
