package unihub

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestPublishedNativeChatUsesGatewayDebit(t *testing.T) {
	const model = "MiniMax-M2.5"
	const id = "88888888-8888-4888-8888-888888888888"
	for _, mode := range []string{"json", "stream", "wrong_receipt", "duplicate", "withdrawn", "zero"} {
		t.Run(mode, func(t *testing.T) {
			var submitted, settlements int
			native := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/v1/models":
					fmt.Fprintf(w, `{"data":[{"id":%q}]}`, model)
				case "/api/status":
					fmt.Fprint(w, `{"success":true,"data":{"quota_per_unit":500000,"usd_exchange_rate":7.3}}`)
				case "/api/pricing":
					fmt.Fprint(w, `{"success":true,"data":[{"model_name":"MiniMax-M2.5","billing_mode":"tiered_expr","billing_expr":"tier(\"standard\", p * 1 + c * 4)","supported_endpoint_types":["openai"],"enable_groups":["default"]}],"group_ratio":{"default":2.5},"supported_endpoint":{"openai":{"method":"POST","path":"/v1/chat/completions"}}}`)
				case "/v1/chat/completions":
					require.Equal(t, "Bearer native", r.Header.Get("Authorization"))
					submitted++
					w.Header().Set(common.RequestIdKey, "native-782")
					if mode == "stream" {
						w.Header().Set("Content-Type", "text/event-stream")
						fmt.Fprint(w, "data: {\"choices\":[]}\n\ndata: [DONE]\n\n")
					} else {
						fmt.Fprint(w, `{"choices":[{"message":{"content":"ok"}}]}`)
					}
				case "/api/log/self":
					require.Equal(t, "Bearer receipts", r.Header.Get("Authorization"))
					if r.URL.Query().Get("request_id") == "unihub-receipt-readiness" {
						fmt.Fprint(w, `{"success":true,"data":{"total":0,"items":[]}}`)
						return
					}
					require.Equal(t, "native-782", r.URL.Query().Get("request_id"))
					recordModel := model
					if mode == "wrong_receipt" {
						recordModel = "other"
					}
					quota := 31
					if mode == "zero" {
						quota = 0
					}
					fmt.Fprintf(w, `{"success":true,"data":{"total":1,"items":[{"request_id":"native-782","model_name":%q,"type":2,"quota":%d}]}}`, recordModel, quota)
				default:
					t.Errorf("unexpected native path %s", r.URL.Path)
					w.WriteHeader(404)
				}
			}))
			defer native.Close()
			cfg := Config{Enabled: true, Region: "cn", Currency: "CNY", ExecutorID: "bridge", ServiceToken: "svc", UpstreamBaseURL: native.URL, UpstreamAPIKey: "native", NativeUsageToken: "receipts"}
			list, err := NewClient(cfg).nativeTariffs(t.Context())
			require.NoError(t, err)
			meter := list[model].Meter
			require.NotEmpty(t, meter.RouteID)
			billing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				require.Equal(t, "svc", r.Header.Get("X-UniHub-Service-Token"))
				switch path.Base(r.URL.Path) {
				case "catalog":
					snapshot := []routeMeter{meter}
					if mode == "withdrawn" {
						snapshot = nil
					}
					json.NewEncoder(w).Encode(gin.H{"hasAppSeat": true, "region": "cn", "currency": "CNY", "models": []any{gin.H{"modelId": model, "operations": []string{"chat"}, "routes": snapshot}}})
				case "holds":
					var req HoldRequest
					require.NoError(t, json.NewDecoder(r.Body).Decode(&req))
					require.Equal(t, meter.RouterRateVersion, req.RouterRateVersion)
					fmt.Fprintf(w, `{"duplicate":%t,"hold":{"id":%q,"status":"reserved","authorizedUnits":"800000"}}`, mode == "duplicate", id)
				case "commit":
					var data map[string]any
					require.NoError(t, json.NewDecoder(r.Body).Decode(&data))
					fmt.Fprintf(w, `{"hold":{"id":%q,"status":"in_flight","committedBy":"bridge","commitAttempt":1,"upstreamRef":%q}}`, id, data["upstreamRef"])
				case "settle":
					settlements++
					var req SettleRequest
					require.NoError(t, json.NewDecoder(r.Body).Decode(&req))
					require.Equal(t, "native-782", req.UpstreamRef)
					state, units, amount := "settled", "90520", "0.0004526"
					if mode == "zero" {
						state, units, amount = "released", "0", "0"
					}
					require.Equal(t, amount, req.BaseAmount)
					fmt.Fprintf(w, `{"hold":{"id":%q,"status":%q,"settledUnits":%q}}`, id, state, units)
				default:
					t.Errorf("unexpected billing path %s", r.URL.Path)
					w.WriteHeader(404)
				}
			}))
			defer billing.Close()
			cfg.InternalURL = billing.URL
			router := gin.New()
			Register(router, NewClient(cfg))
			reader := bytes.NewBufferString(fmt.Sprintf(`{"model":%q,"stream":%t,"messages":[{"role":"user","content":"test"}]}`, model, mode == "stream"))
			req := httptest.NewRequest("POST", "/v1/chat/completions", reader)
			req.Header.Set("Authorization", "Bearer uh_live_qa")
			result := httptest.NewRecorder()
			router.ServeHTTP(result, req)
			switch mode {
			case "withdrawn":
				require.Equal(t, 403, result.Code)
				require.Zero(t, submitted)
			case "duplicate":
				require.Equal(t, 409, result.Code)
				require.Zero(t, submitted)
			case "wrong_receipt":
				require.Equal(t, 502, result.Code)
				require.Zero(t, settlements)
			default:
				require.Equal(t, 200, result.Code, result.Body.String())
				require.Equal(t, 1, submitted)
				require.Equal(t, 1, settlements)
				if mode == "stream" {
					require.Contains(t, result.Body.String(), "[DONE]")
				}
			}
		})
	}
}
