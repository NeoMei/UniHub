package unihub

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

const productionTestImageDataURI = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeklEQVR4nO3PUQkAIBTAwBfROMYxqiH8OITBAtxmr/N1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYBgCOBS6KdMakAAAAASUVORK5CYII="
const productionLongText = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const productionLongDocument = "wwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwww"

type productionRouteFixture struct {
	name                     string
	path                     string
	model                    string
	operation                string
	unit                     string
	routeID                  string
	meterVersion             string
	routerRateVersion        string
	request                  string
	successBody              string
	missingUsageBody         string
	conflictBody             string
	upstreamSuccessBody      string
	upstreamMissingUsageBody string
	upstreamConflictBody     string
	nativePath               string
	nativeRequest            string
	actualQty                int64
	settledAmount            string
}

func productionRouteFixtures() []productionRouteFixture {
	return []productionRouteFixture{
		{
			name: "embedding", path: "/v1/embeddings", model: "text-embedding-v4", operation: "embedding",
			unit: "1K tokens", routeID: "ali:text-embedding-v4", meterVersion: "m_ali_emb_v4", routerRateVersion: "r_ali_v1",
			request:          `{"model":"text-embedding-v4","input":"` + productionLongText + `"}`,
			successBody:      `{"model":"text-embedding-v4","data":[{"embedding":[0.1]}],"usage":{"prompt_tokens":120,"completion_tokens":0,"total_tokens":120}}`,
			missingUsageBody: `{"model":"text-embedding-v4","data":[{"embedding":[0.1]}]}`,
			conflictBody:     `{"model":"text-embedding-v4","data":[{"embedding":[0.1]}],"usage":{"prompt_tokens":120,"completion_tokens":0,"total_tokens":121}}`,
			actualQty:        120,
			settledAmount:    "0.00006",
		},
		{
			name: "rerank", path: "/api/v1/services/rerank/text-rerank/text-rerank", model: "gte-rerank-v2", operation: "rerank",
			unit: "1K tokens", routeID: "ali:gte-rerank-v2", meterVersion: "m_ali_rerank_v2", routerRateVersion: "r_ali_v1",
			request:                  `{"model":"gte-rerank-v2","input":{"query":"hello","documents":["` + productionLongDocument + `"]}}`,
			nativePath:               "/v1/rerank",
			nativeRequest:            `{"model":"gte-rerank-v2","query":"hello","documents":["` + productionLongDocument + `"]}`,
			upstreamSuccessBody:      `{"model":"gte-rerank-v2","results":[{"index":0,"relevance_score":0.9}],"usage":{"prompt_tokens":80,"completion_tokens":0,"total_tokens":80}}`,
			upstreamMissingUsageBody: `{"model":"gte-rerank-v2","results":[{"index":0,"relevance_score":0.9}]}`,
			upstreamConflictBody:     `{"model":"gte-rerank-v2","results":[],"usage":{"prompt_tokens":79,"completion_tokens":0,"total_tokens":80}}`,
			successBody:              `{"request_id":"native-rerank","output":{"results":[{"index":0,"relevance_score":0.9}]},"usage":{"input_tokens":0,"output_tokens":0,"total_tokens":80}}`,
			missingUsageBody:         `{"request_id":"native-rerank","output":{"results":[{"index":0,"relevance_score":0.9}]}}`,
			conflictBody:             `{"request_id":"native-rerank","output":{"results":[]},"usage":{"input_tokens":79,"output_tokens":0,"total_tokens":80}}`,
			actualQty:                80,
			settledAmount:            "0.00008",
		},
		{
			name: "image_generation", path: "/v1/images/generations", model: "doubao-seedream-5-5-261028", operation: "image_generation",
			unit: "张", routeID: "volc:doubao-seedream-5-5-261028", meterVersion: "m_volc_seedream_55_v1", routerRateVersion: "r_volc_v1",
			request:          `{"model":"doubao-seedream-5-5-261028","prompt":"two flowers","n":2}`,
			successBody:      `{"model":"doubao-seedream-5-5-261028","data":[{"url":"https://example.invalid/1.png"},{"url":"https://example.invalid/2.png"}],"usage":{"generated_images":2,"output_tokens":100,"total_tokens":100}}`,
			missingUsageBody: `{"model":"doubao-seedream-5-5-261028","data":[{"url":"https://example.invalid/1.png"},{"url":"https://example.invalid/2.png"}]}`,
			conflictBody:     `{"model":"doubao-seedream-5-5-261028","data":[{"url":"https://example.invalid/1.png"},{"url":"https://example.invalid/2.png"}],"usage":{"generated_images":1}}`,
			actualQty:        2,
			settledAmount:    "0.4",
		},
		{
			name: "multimodal_embedding", path: "/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding", model: "qwen3-vl-embedding", operation: "multimodal_embedding",
			unit: "1K tokens", routeID: "ali:qwen3-vl-embedding", meterVersion: "m_ali_vl_emb_v1", routerRateVersion: "r_ali_v1",
			request:                  `{"model":"qwen3-vl-embedding","input":{"contents":[{"text":"hello"},{"image":"` + productionTestImageDataURI + `"}]}}`,
			nativePath:               "/v1/embeddings",
			nativeRequest:            `{"model":"qwen3-vl-embedding","input":["hello",{"type":"image_url","image_url":{"url":"` + productionTestImageDataURI + `"}}]}`,
			upstreamSuccessBody:      `{"model":"qwen3-vl-embedding","data":[{"index":0,"embedding":[0.2]}],"usage":{"prompt_tokens":80,"completion_tokens":0,"total_tokens":80,"prompt_tokens_details":{"text_tokens":50,"image_tokens":30}}}`,
			upstreamMissingUsageBody: `{"model":"qwen3-vl-embedding","data":[{"index":0,"embedding":[0.2]}]}`,
			upstreamConflictBody:     `{"model":"qwen3-vl-embedding","data":[],"usage":{"prompt_tokens":81,"completion_tokens":0,"total_tokens":81,"prompt_tokens_details":{"text_tokens":50,"image_tokens":30}}}`,
			successBody:              `{"request_id":"native-multimodal_embedding","output":{"embeddings":[{"index":0,"embedding":[0.2]}]},"usage":{"input_tokens":50,"image_tokens":30,"output_tokens":0,"total_tokens":80}}`,
			missingUsageBody:         `{"request_id":"native-multimodal_embedding","output":{"embeddings":[{"index":0,"embedding":[0.2]}]}}`,
			conflictBody:             `{"request_id":"native-multimodal_embedding","output":{"embeddings":[]},"usage":{"input_tokens":50,"image_tokens":30,"output_tokens":0,"total_tokens":81}}`,
			actualQty:                80,
			settledAmount:            "0.00016",
		},
		{
			name: "ocr_parse", path: "/v1/ocr/parse", model: "PaddleOCR-VL-1.6", operation: "ocr_parse",
			unit: "页", routeID: "baidu:PaddleOCR-VL-1.6", meterVersion: "m_baidu_ocr_16_v1", routerRateVersion: "r_baidu_v1",
			request:          `{"model":"PaddleOCR-VL-1.6","document":"https://example.invalid/document.pdf","pages":3}`,
			successBody:      `{"model":"PaddleOCR-VL-1.6","pages":3,"markdown":"parsed","usage":{"pages":3}}`,
			missingUsageBody: `{"model":"PaddleOCR-VL-1.6","pages":3,"markdown":"parsed"}`,
			conflictBody:     `{"model":"PaddleOCR-VL-1.6","pages":3,"markdown":"parsed","usage":{"pages":2}}`,
			actualQty:        3,
			settledAmount:    "0.09",
		},
	}
}

func (f productionRouteFixture) expectedNativePath() string {
	if f.nativePath != "" {
		return f.nativePath
	}
	return f.path
}

func (f productionRouteFixture) expectedNativeRequest() string {
	if f.nativeRequest != "" {
		return f.nativeRequest
	}
	return f.request
}

func (f productionRouteFixture) expectedUpstreamBody(body string) string {
	switch body {
	case f.successBody:
		if f.upstreamSuccessBody != "" {
			return f.upstreamSuccessBody
		}
	case f.missingUsageBody:
		if f.upstreamMissingUsageBody != "" {
			return f.upstreamMissingUsageBody
		}
	case f.conflictBody:
		if f.upstreamConflictBody != "" {
			return f.upstreamConflictBody
		}
	}
	return body
}

func TestProductionRoutesRequireNativeEvidenceAndIdempotentSettlement(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, fixture := range productionRouteFixtures() {
		for _, mode := range []string{"success", "missing_usage", "conflicting_usage", "http_500", "transport", "retry"} {
			t.Run(fixture.name+"/"+mode, func(t *testing.T) {
				const holdID = "44444444-4444-4444-4444-444444444444"
				nativeID := "native-" + fixture.name
				requestID := "logical-" + fixture.name
				var holds []HoldRequest
				var settlements []SettleRequest
				var releases, nativePosts int

				native := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					expectedKey := "native-test-token"
					if fixture.operation == "ocr_parse" && r.Method != http.MethodGet {
						expectedKey = "ocr-test-token"
					}
					require.Equal(t, "Bearer "+expectedKey, r.Header.Get("Authorization"))
					if r.Method == http.MethodGet && r.URL.Path == "/v1/models" {
						fmt.Fprintf(w, `{"data":[{"id":%q}]}`, fixture.model)
						return
					}
					require.Equal(t, http.MethodPost, r.Method)
					require.Equal(t, fixture.expectedNativePath(), r.URL.Path)
					require.Equal(t, "test=1", r.URL.RawQuery)
					require.NotEmpty(t, r.Header.Get("X-Request-Id"))
					forwarded, err := io.ReadAll(r.Body)
					require.NoError(t, err)
					require.JSONEq(t, fixture.expectedNativeRequest(), string(forwarded))
					nativePosts++
					if mode == "transport" {
						connection, _, err := w.(http.Hijacker).Hijack()
						require.NoError(t, err)
						require.NoError(t, connection.Close())
						return
					}
					w.Header().Set(common.RequestIdKey, nativeID)
					if mode == "http_500" {
						w.WriteHeader(http.StatusServiceUnavailable)
						fmt.Fprint(w, `{"error":"vendor unavailable"}`)
						return
					}
					body := fixture.successBody
					if mode == "missing_usage" {
						body = fixture.missingUsageBody
					}
					if mode == "conflicting_usage" {
						body = fixture.conflictBody
					}
					fmt.Fprint(w, fixture.expectedUpstreamBody(body))
				}))
				defer native.Close()

				billing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					switch {
					case r.URL.Path == "/internal/billing/v1/catalog":
						fmt.Fprintf(w, `{"hasAppSeat":true,"region":"cn","currency":"CNY","models":[{"modelId":%q,"operations":[%q],"routes":[{"routeId":%q,"operation":%q,"unit":%q,"meterVersion":%q,"routerRateVersion":%q}]}]}`,
							fixture.model, fixture.operation, fixture.routeID, fixture.operation, fixture.unit, fixture.meterVersion, fixture.routerRateVersion)
					case r.URL.Path == "/internal/billing/v1/holds":
						var hold HoldRequest
						require.NoError(t, json.NewDecoder(r.Body).Decode(&hold))
						holds = append(holds, hold)
						if len(holds) > 1 {
							status := "in_flight"
							if mode == "retry" {
								status = "settled"
							}
							fmt.Fprintf(w, `{"hold":{"id":%q,"status":%q},"duplicate":true}`, holdID, status)
							return
						}
						fmt.Fprintf(w, `{"hold":{"id":%q,"status":"reserved","authorizedUnits":"999999999999"},"duplicate":false}`, holdID)
					case strings.HasSuffix(r.URL.Path, "/commit"):
						var input map[string]any
						require.NoError(t, json.NewDecoder(r.Body).Decode(&input))
						fmt.Fprintf(w, `{"hold":{"id":%q,"status":"in_flight","upstreamRef":%q,"committedBy":"smoke","commitAttempt":1}}`, holdID, input["upstreamRef"])
					case strings.HasSuffix(r.URL.Path, "/settle"):
						var settlement SettleRequest
						require.NoError(t, json.NewDecoder(r.Body).Decode(&settlement))
						settlements = append(settlements, settlement)
						fmt.Fprintf(w, `{"hold":{"id":%q,"status":"settled","settledUnits":"123"},"duplicate":false,"platformDifferenceUnits":"0"}`, holdID)
					case strings.HasSuffix(r.URL.Path, "/release"):
						releases++
						fmt.Fprintf(w, `{"hold":{"id":%q,"status":"released"},"duplicate":false}`, holdID)
					default:
						t.Errorf("unexpected billing request %s", r.URL.Path)
					}
				}))
				defer billing.Close()

				router := gin.New()
				Register(router, NewClient(Config{
					Enabled: true, InternalURL: billing.URL, ServiceToken: "test", Region: "cn", Currency: "CNY",
					ExecutorID: "smoke", UpstreamBaseURL: native.URL, UpstreamAPIKey: "native-test-token",
					OCRUpstreamBaseURL: native.URL, OCRUpstreamAPIKey: "ocr-test-token",
				}))
				newRequest := func() *http.Request {
					req := httptest.NewRequest(http.MethodPost, fixture.path+"?test=1", bytes.NewBufferString(fixture.request))
					req.Header.Set("Authorization", "Bearer uh_live_test")
					req.Header.Set("X-Request-Id", requestID)
					return req
				}
				response := httptest.NewRecorder()
				router.ServeHTTP(response, newRequest())

				require.Zero(t, releases, "a dispatched request must never release its hold")
				require.Equal(t, 1, nativePosts)
				imageDeliveryEvidence := fixture.name == "image_generation" && mode == "missing_usage"
				if mode != "success" && mode != "retry" && !imageDeliveryEvidence {
					if mode == "http_500" {
						require.Equal(t, http.StatusServiceUnavailable, response.Code)
					} else {
						require.Equal(t, http.StatusBadGateway, response.Code)
					}
					require.Equal(t, "reconciliation_required", response.Header().Get("X-UniHub-Billing-State"))
					require.Empty(t, settlements)
					return
				}

				require.Equal(t, http.StatusOK, response.Code)
				expectedBody := fixture.successBody
				if imageDeliveryEvidence {
					expectedBody = fixture.missingUsageBody
				}
				require.JSONEq(t, expectedBody, response.Body.String())
				require.Equal(t, nativeID, response.Header().Get(common.RequestIdKey))
				require.Equal(t, holdID, response.Header().Get("X-UniHub-Hold-Id"))
				require.Equal(t, fixture.routeID, response.Header().Get("X-UniHub-Route-Id"))
				require.Equal(t, "123", response.Header().Get("X-UniHub-Settled-Units"))
				require.Len(t, holds, 1)
				require.Equal(t, requestID, holds[0].RequestID)
				require.Equal(t, fixture.routeID, holds[0].RouteID)
				require.Equal(t, fixture.meterVersion, holds[0].MeterVersion)
				require.Equal(t, fixture.routerRateVersion, holds[0].RouterRateVersion)
				holdOfficial := holds[0].OfficialAmount.(map[string]any)
				require.GreaterOrEqual(t, holdOfficial["estimatedQty"], float64(fixture.actualQty))
				require.Len(t, settlements, 1)
				settlement := settlements[0]
				require.Equal(t, fixture.settledAmount, settlement.BaseAmount)
				require.Equal(t, "CNY", settlement.ProviderCurrency)
				require.Equal(t, nativeID, settlement.UpstreamRef)
				usage := settlement.ActualUsage.(map[string]any)
				require.Equal(t, float64(fixture.actualQty), usage["qty"])
				require.Equal(t, fixture.model, usage["modelId"])
				require.Equal(t, fixture.routeID, usage["routeId"])
				require.Equal(t, fixture.meterVersion, usage["meterVersion"])
				require.Equal(t, fixture.routerRateVersion, usage["routerRateVersion"])
				require.Equal(t, nativeID, usage["nativeRequestId"])
				require.NotEmpty(t, usage["dispatchRef"])
				require.NotNil(t, usage["nativeUsage"])
				official := settlement.OfficialAmount.(map[string]any)
				require.Equal(t, fixture.routerRateVersion, official["routerRateVersion"])
				require.Equal(t, nativeID, official["nativeRequestId"])

				if mode == "retry" {
					replayed := httptest.NewRecorder()
					router.ServeHTTP(replayed, newRequest())
					require.Equal(t, http.StatusConflict, replayed.Code)
					require.Equal(t, 1, nativePosts)
					require.Len(t, holds, 2)
					require.Len(t, settlements, 1)
					require.Zero(t, releases)
				}
			})
		}
	}
}

func TestProductionUsageRejectsEstimatedAndMixedFormatConflicts(t *testing.T) {
	normalized := `{"model":"qwen3-vl-embedding","data":[{"embedding":[0.2]}],"usage":{"prompt_tokens":80,"completion_tokens":0,"total_tokens":80,"input_tokens":0,"output_tokens":0,"prompt_tokens_details":{"text_tokens":50,"image_tokens":30}}}`
	evidence, err := parseNativeUsage("multimodal_embedding", "qwen3-vl-embedding", "native-multimodal", []byte(normalized))
	require.NoError(t, err)
	require.Equal(t, int64(80), evidence.qty)

	for _, tc := range []struct{ operation, model, nativeID, payload string }{
		{"embedding", "text-embedding-v4", "native-embedding", `{"model":"text-embedding-v4","usage":{"prompt_tokens":120,"total_tokens":120,"billing_usage":{"estimated":true}}}`},
		{"rerank", "gte-rerank-v2", "native-rerank", `{"request_id":"different-native-id","usage":{"total_tokens":80}}`},
		{"multimodal_embedding", "qwen3-vl-embedding", "native-multimodal", `{"model":"qwen3-vl-embedding","usage":{"prompt_tokens":80,"input_tokens":50,"image_tokens":20,"output_tokens":0,"total_tokens":80}}`},
		{"multimodal_embedding", "qwen3-vl-embedding", "native-multimodal", `{"model":"qwen3-vl-embedding","usage":{"prompt_tokens":80,"total_tokens":80,"prompt_tokens_details":{"text_tokens":50,"image_tokens":20}}}`},
	} {
		_, err = parseNativeUsage(tc.operation, tc.model, tc.nativeID, []byte(tc.payload))
		require.Error(t, err, tc.payload)
	}
}

func TestProductionRejectsUnboundedRequestsBeforeHoldAndUpstream(t *testing.T) {
	gin.SetMode(gin.TestMode)
	invalidBodies := map[string]string{
		"embedding":            `{"model":"text-embedding-v4","input":[1,2,3]}`,
		"rerank":               `{"model":"gte-rerank-v2","query":"hello","documents":[{"text":"world"}]}`,
		"image_generation":     `{"model":"doubao-seedream-5-5-261028","prompt":"flowers","n":9}`,
		"multimodal_embedding": `{"model":"qwen3-vl-embedding","input":["hello",{"type":"image_url","image_url":{"url":"https://example.invalid/image.png"}}]}`,
		"ocr_parse":            `{"model":"PaddleOCR-VL-1.6","document":"https://example.invalid/document.pdf"}`,
	}
	for _, fixture := range productionRouteFixtures() {
		t.Run(fixture.name, func(t *testing.T) {
			const holdID = "55555555-5555-5555-5555-555555555555"
			var nativePosts, holds int
			native := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if r.Method == http.MethodGet && r.URL.Path == "/v1/models" {
					fmt.Fprintf(w, `{"data":[{"id":%q}]}`, fixture.model)
					return
				}
				nativePosts++
				w.Header().Set(common.RequestIdKey, "native-"+fixture.name)
				fmt.Fprint(w, fixture.successBody)
			}))
			defer native.Close()
			billing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch {
				case r.URL.Path == "/internal/billing/v1/catalog":
					fmt.Fprintf(w, `{"hasAppSeat":true,"region":"cn","currency":"CNY","models":[{"modelId":%q,"operations":[%q],"routes":[{"routeId":%q,"operation":%q,"unit":%q,"meterVersion":%q,"routerRateVersion":%q}]}]}`,
						fixture.model, fixture.operation, fixture.routeID, fixture.operation, fixture.unit, fixture.meterVersion, fixture.routerRateVersion)
				case r.URL.Path == "/internal/billing/v1/holds":
					holds++
					fmt.Fprintf(w, `{"hold":{"id":%q,"status":"reserved","authorizedUnits":"999999999999"}}`, holdID)
				case strings.HasSuffix(r.URL.Path, "/commit"):
					var input map[string]any
					require.NoError(t, json.NewDecoder(r.Body).Decode(&input))
					fmt.Fprintf(w, `{"hold":{"id":%q,"status":"in_flight","upstreamRef":%q,"committedBy":"smoke","commitAttempt":1}}`, holdID, input["upstreamRef"])
				case strings.HasSuffix(r.URL.Path, "/settle"):
					fmt.Fprintf(w, `{"hold":{"id":%q,"status":"settled","settledUnits":"123"}}`, holdID)
				default:
					t.Errorf("unexpected billing request %s", r.URL.Path)
				}
			}))
			defer billing.Close()
			router := gin.New()
			Register(router, NewClient(Config{
				Enabled: true, InternalURL: billing.URL, ServiceToken: "test", Region: "cn", Currency: "CNY",
				ExecutorID: "smoke", UpstreamBaseURL: native.URL, UpstreamAPIKey: "native-test-token",
				OCRUpstreamBaseURL: native.URL, OCRUpstreamAPIKey: "ocr-test-token",
			}))
			req := httptest.NewRequest(http.MethodPost, fixture.path, bytes.NewBufferString(invalidBodies[fixture.name]))
			req.Header.Set("Authorization", "Bearer uh_live_test")
			req.Header.Set("X-Request-Id", "unbounded-"+fixture.name)
			response := httptest.NewRecorder()
			router.ServeHTTP(response, req)
			require.Equal(t, http.StatusBadRequest, response.Code)
			require.Zero(t, nativePosts, "unbounded request reached the paid upstream")
			require.Zero(t, holds, "unbounded request created a hold")
		})
	}
}

func TestAliMultimodalImageBoundsPreserveType(t *testing.T) {
	const path = "/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding"
	body := func(contents []map[string]string) []byte {
		raw, err := common.Marshal(map[string]any{
			"model": "qwen3-vl-embedding",
			"input": map[string]any{"contents": contents},
		})
		require.NoError(t, err)
		return raw
	}

	_, err := prepareProductionRequest(path, "multimodal_embedding", "qwen3-vl-embedding",
		body([]map[string]string{{"image": "https://example.invalid/image.png"}}), Config{})
	require.Error(t, err, "remote images must not be treated as a short text reservation")

	fiveImages := []map[string]string{
		{"image": productionTestImageDataURI}, {"image": productionTestImageDataURI},
		{"image": productionTestImageDataURI}, {"image": productionTestImageDataURI},
		{"image": productionTestImageDataURI},
	}
	_, err = prepareProductionRequest(path, "multimodal_embedding", "qwen3-vl-embedding", body(fiveImages), Config{})
	require.Error(t, err, "the image count limit must apply to the Ali request shape")

	prepared, err := prepareProductionRequest(path, "multimodal_embedding", "qwen3-vl-embedding",
		body([]map[string]string{{"image": productionTestImageDataURI}}), Config{})
	require.NoError(t, err)
	require.Equal(t, int64(64*64+64), prepared.reservationQty)
}

func TestProductionRouteVersionsAndEmbeddingDimensions(t *testing.T) {
	client := NewClient(Config{Region: "cn", Currency: "CNY"})
	model := CatalogModel{ModelID: "text-embedding-v4", Routes: []CatalogRoute{{
		RouteID: "ali:text-embedding-v4", Operation: "embedding", Unit: "1K tokens",
		MeterVersion: "m_ali_emb_v4", RouterRateVersion: "r_ali_v1",
	}}}
	require.Len(t, client.supportedProductionRoutes(model, CatalogResponse{}), 1)
	model.Routes[0].RouterRateVersion = "r_ali_future"
	require.Empty(t, client.supportedProductionRoutes(model, CatalogResponse{}),
		"an unknown rate version must not use the hardcoded legacy rate")

	_, err := prepareProductionRequest("/v1/embeddings", "embedding", "text-embedding-v4",
		[]byte(`{"model":"text-embedding-v4","input":"hello","dimensions":8192}`), Config{})
	require.Error(t, err, "dimensions must have a response-size and billing bound")
}

func TestProductionResponseBodyLimits(t *testing.T) {
	for _, operation := range []string{"image_generation", "embedding", "multimodal_embedding", "ocr_parse"} {
		if productionResponseBodyLimit(operation) <= maxNativeBody {
			t.Fatalf("%s uses the chat response limit and can discard paid output", operation)
		}
	}
	if productionResponseBodyLimit("rerank") != 16<<20 {
		t.Fatal("rerank responses should remain independently bounded")
	}
}

func TestNativeRelayKeyDoesNotEnterUniHubOnlyOCRHandler(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	Register(router, NewClient(Config{Enabled: true, InternalURL: "http://127.0.0.1:1"}))
	req := httptest.NewRequest(http.MethodPost, "/v1/ocr/parse", bytes.NewBufferString(`{"model":"PaddleOCR-VL-1.6","pages":1}`))
	req.Header.Set("Authorization", "Bearer sk-native-relay")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, req)
	require.Equal(t, http.StatusNotFound, response.Code)
	require.NotContains(t, response.Body.String(), "invalid_api_key")
}

func TestProductionImageDeliveredDataEvidenceIsStrict(t *testing.T) {
	valid := `{"model":"doubao-seedream-5-5-261028","data":[{"url":"https://example.invalid/1.png"},{"b64_json":"aGVsbG8="}]}`
	evidence, err := parseNativeUsage("image_generation", "doubao-seedream-5-5-261028", "native-image", []byte(valid))
	require.NoError(t, err)
	require.Equal(t, int64(2), evidence.qty)
	for _, body := range []string{
		`{"data":[]}`,
		`{"data":[{}]}`,
		`{"data":[{"url":"not-a-url"}]}`,
		`{"data":[{"b64_json":"not-base64!"}]}`,
		`{"data":[{"url":"https://example.invalid/1.png"},{"url":"https://example.invalid/1.png"}]}`,
	} {
		_, err = parseNativeUsage("image_generation", "doubao-seedream-5-5-261028", "native-image", []byte(body))
		require.Error(t, err, body)
	}
	_, err = parseNativeUsage("image_generation", "doubao-seedream-5-5-261028", "native-image", []byte(`{"model":"unapproved-model","data":[{"url":"https://example.invalid/1.png"}]}`))
	require.Error(t, err)
}
