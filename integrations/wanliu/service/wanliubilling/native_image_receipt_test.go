package unihub

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Same billing evidence as the one-image QA run, without its identifiers or result.
const inlineImageLog = `{"is_task":true,"task_sync":true,"result_discarded":true,"request_path":"/v1/images/generations","task_id":"task_image","image_count":1,"usage_facts":{"image_count":1,"input_image_count":0},"matched_tier":"1K","group_ratio":2.5}`

func TestNativeImageReceiptSettlesTerminalInlineDebit(t *testing.T) {
	const model = "qwen-image-3.0-pro"
	const id, hold, dispatch = "native-image-qa", "hold-image-qa", "dispatch-image-qa"
	var taskReads, settlements atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/log/token":
			assert.Equal(t, http.MethodGet, r.Method)
			json.NewEncoder(w).Encode(map[string]any{"success": true, "data": []any{map[string]any{
				"request_id": id, "model_name": model, "type": 2, "quota": 42808, "other": inlineImageLog,
			}}})
		case "/v1/video/generations/task_image":
			taskReads.Add(1)
			w.WriteHeader(http.StatusBadRequest) // rc.52 cannot retrieve a discarded artifact.
		case "/internal/billing/v1/holds/" + hold + "/settle":
			settlements.Add(1)
			var got struct {
				BaseAmount     string
				UpstreamRef    string
				OfficialAmount struct{ NativeQuota int64 }
				ActualUsage    struct {
					Qty                          int64
					NativeRequestID, DispatchRef string
				}
			}
			assert.NoError(t, json.NewDecoder(r.Body).Decode(&got))
			assert.Equal(t, "0.6249968", got.BaseAmount)
			assert.EqualValues(t, 42808, got.OfficialAmount.NativeQuota)
			assert.EqualValues(t, 42808, got.ActualUsage.Qty)
			assert.Equal(t, id, got.UpstreamRef)
			assert.Equal(t, id, got.ActualUsage.NativeRequestID)
			assert.Equal(t, dispatch, got.ActualUsage.DispatchRef)
			json.NewEncoder(w).Encode(map[string]any{"hold": map[string]any{"id": hold, "status": "settled", "settledUnits": "187499040"}})
		default:
			t.Error("unexpected request")
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	c := NewClient(Config{InternalURL: srv.URL, UpstreamBaseURL: srv.URL, Currency: "CNY"})
	meter := routeMeter{ModelID: model, Operation: "image_generation", BaseAmountDecimal: "0.0000146", Unit: "网关消费额度"}
	got, err := c.settleNativeDebit(t.Context(), hold, dispatch, id, meter, "CNY")
	require.NoError(t, err)
	require.Equal(t, "187499040", got.Hold.SettledUnits)
	require.Zero(t, taskReads.Load())
	require.EqualValues(t, 1, settlements.Load())
}

func TestNativeImageReceiptRequiresFinalEvidence(t *testing.T) {
	const model, id = "qwen-image-3.0-pro", "native-image"
	const retained = `{"is_task":true,"task_sync":true,"task_id":"task_image","request_path":"/v1/images/generations"}`
	const noFinal = `{"code":"success","data":{"status":"IN_PROGRESS","task_id":"task_image","quota":42808}}`
	for _, tc := range []struct {
		name, meta, task  string
		quota, wantQuota  int64
		wantTask, wantErr bool
	}{
		{"retained async behind sync protocol", retained, `{"code":"success","data":{"task_id":"task_image","status":"SUCCESS","quota":21000,"properties":{"origin_model_name":"qwen-image-3.0-pro"}}}`, 42808, 21000, true, false},
		{"retained task pending", retained, noFinal, 42808, 0, true, true},
		{"terminal refund", inlineImageLog, "", 0, 0, false, false},
		{"direct image", `{"request_path":"/v1/images/generations","image_count":1}`, "", 567, 567, false, false},
		{"discarded without sync", `{"is_task":true,"result_discarded":true,"task_id":"task_image","request_path":"/v1/images/generations"}`, "", 42808, 0, false, true},
		{"discarded without task", `{"result_discarded":true,"task_sync":true}`, "", 42808, 0, false, true},
		{"wrong protocol", `{"is_task":true,"task_sync":true,"result_discarded":true,"task_id":"task_image","request_path":"/v1/videos"}`, "", 42808, 0, false, true},
		{"no linked ID", `{"is_task":true,"task_sync":true,"result_discarded":true,"request_path":"/v1/images/generations"}`, "", 42808, 0, false, true},
		{"missing metadata", "null", "", 42808, 0, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var taskRead atomic.Bool
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/api/log/self":
					assert.Equal(t, id, r.URL.Query().Get("request_id"))
					json.NewEncoder(w).Encode(map[string]any{"success": true, "data": map[string]any{"total": 1, "items": []nativeReceipt{
						{RequestID: id, Model: model, Type: 2, Quota: &tc.quota, Other: tc.meta},
					}}})
				case "/v1/video/generations/task_image":
					taskRead.Store(true)
					_, _ = w.Write([]byte(tc.task))
				default:
					t.Error("unexpected request")
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer srv.Close()
			c := NewClient(Config{UpstreamBaseURL: srv.URL, NativeUsageToken: "test-scope"})
			quota, err := c.finalNativeQuota(t.Context(), routeMeter{Operation: "image_generation", ModelID: model}, id)
			if tc.wantErr {
				want := errNativeReceiptUnverifiable
				if tc.wantTask {
					want = errProEvidence // A retained task can still be running.
				}
				require.ErrorIs(t, err, want)
			} else {
				require.NoError(t, err)
			}
			require.Equal(t, tc.wantQuota, quota)
			require.Equal(t, tc.wantTask, taskRead.Load())
		})
	}
}
