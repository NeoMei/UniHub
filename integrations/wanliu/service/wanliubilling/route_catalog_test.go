package unihub

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestWholesaleRouteCatalog(t *testing.T) {
	gin.SetMode(gin.TestMode)
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/v1/models", r.URL.Path)
		require.Equal(t, "Bearer native", r.Header.Get("Authorization"))
		_, _ = w.Write([]byte(`{"data":[{"id":"deepseek-flash"},{"id":"deepseek-v4-pro"},{"id":"doubao-seedream-5-5-261028"},{"id":"PaddleOCR-VL-1.8"},{"id":"PaddleOCR-VL-1.6"},{"id":"unknown"}]}`))
	}))
	t.Cleanup(relay.Close)
	cfg := Config{Enabled: true, ServiceToken: "service", Region: "cn", Currency: "CNY", UpstreamBaseURL: relay.URL, UpstreamAPIKey: "native"}
	read := func(cfg Config, currency, token string, status int) []routeMeter {
		r := gin.New()
		Register(r, NewClient(cfg))
		w := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/api/internal/unihub/route-catalog?region="+cfg.Region+"&currency="+currency, nil)
		req.Header.Set("X-UniHub-Service-Token", token)
		r.ServeHTTP(w, req)
		require.Equal(t, status, w.Code, w.Body.String())
		if status != http.StatusOK {
			return nil
		}
		var result struct {
			Region, Currency  string
			Routes            []routeMeter
			UnmeteredModelIDs []string `json:"unmeteredModelIds"`
		}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &result))
		require.Equal(t, cfg.Region, result.Region)
		require.Equal(t, cfg.Currency, result.Currency)
		require.NotNil(t, result.Routes)
		if cfg.UpstreamBaseURL == "" {
			require.Empty(t, result.UnmeteredModelIDs)
		} else {
			require.Contains(t, result.UnmeteredModelIDs, "unknown")
			require.NotContains(t, result.UnmeteredModelIDs, paddleModel)
			require.NotContains(t, result.UnmeteredModelIDs, "doubao-seedream-5-5-261028")
		}
		return result.Routes
	}
	read(cfg, "CNY", "", 401)
	read(cfg, "USD", "service", 400)
	routes := read(cfg, "CNY", "service", 200)
	require.Equal(t, []routeMeter{
		{flashRoute, deepSeekFlash, "chat", "1K tokens", flashMeter, flashRate, "0.008", "0.001"},
		{proRoute, deepSeekPro, "chat", "1K tokens", proMeter, proRate, "0.027", "0.001"},
		{"volc:doubao-seedream-5-5-261028", "doubao-seedream-5-5-261028", "image_generation", "张", "m_volc_seedream_55_v1", "r_volc_v1", "0.20", "1"},
	}, routes)
	cfg.Currency, cfg.Region = "USD", "us"
	routes = read(cfg, "USD", "service", 200)
	require.Len(t, routes, 1)
	require.Equal(t, "0.03", routes[0].BaseAmountDecimal)

	relay.Close()
	read(cfg, "USD", "service", 502)
	cfg.UpstreamBaseURL, cfg.UpstreamAPIKey = "", ""
	require.Empty(t, read(cfg, "USD", "service", 200))
	cfg.OCRUpstreamBaseURL, cfg.OCRUpstreamPath, cfg.OCRUpstreamAPIKey = paddleOrigin, paddleJobsPath, "ocr"
	routes = read(cfg, "USD", "service", 200)
	require.Equal(t, []routeMeter{
		{"baidu:PaddleOCR-VL-1.8", paddleModel, "ocr_parse", "页", "m_baidu_ocr_18_v1", "r_baidu_v1", "0.005", "1"},
	}, routes)
	cfg.UpstreamSimulator = true
	read(cfg, "USD", "service", 503)
}

func TestManagedWholesaleCatalogUsesScopedGatewayIdentities(t *testing.T) {
	valid := true
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "model_catalog", r.URL.Query().Get("view"))
		require.Equal(t, "Bearer native", r.Header.Get("Authorization"))
		if valid {
			_, _ = w.Write([]byte(`{"object":"model_catalog","data":[{"id":"deepseek-flash","displayName":"DeepSeek V4.1 Flash","compatibilityIds":["old-id"]}]}`))
		} else {
			_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"old-id"}]}`))
		}
	}))
	defer upstream.Close()
	cfg := Config{Enabled: true, Region: "cn", Currency: "CNY", ServiceToken: "service", UpstreamBaseURL: upstream.URL, UpstreamAPIKey: "native"}
	client := NewClient(cfg)
	router := gin.New()
	Register(router, client)
	read := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/api/internal/unihub/route-catalog?region=cn&currency=CNY&view=model_catalog", nil)
		req.Header.Set("X-UniHub-Service-Token", "service")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	w := read()
	require.Equal(t, 200, w.Code)
	var result struct {
		GatewayModels     []gatewayModel
		UnmeteredModelIDs []string
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &result))
	require.Equal(t, []gatewayModel{{ID: "deepseek-flash", DisplayName: "DeepSeek V4.1 Flash", CompatibilityIDs: []string{"old-id"}}}, result.GatewayModels)
	aliases := client.chatModelAliases(t.Context(), deepSeekFlash)
	require.True(t, aliases["old-id"])
	require.True(t, chatModelMatches(deepSeekFlash, "OLD-ID", aliases))
	require.False(t, chatModelMatches(deepSeekFlash, "unrelated-model", aliases))
	require.Contains(t, result.UnmeteredModelIDs, "old-id")
	valid = false
	require.Equal(t, 502, read().Code)
}
