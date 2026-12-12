package unihub

import (
	"net/http"
	"sort"

	"github.com/gin-gonic/gin"
)

// Metering contracts for the versioned non-chat production routes.
type productionContract struct {
	meter, rate, unit, minQty string
}

var productionContracts = map[string]productionContract{
	"ali:text-embedding-v4":           {"m_ali_emb_v4", "r_ali_v1", "1K tokens", "0.04"},
	"ali:gte-rerank-v2":               {"m_ali_rerank_v2", "r_ali_v1", "1K tokens", "0.1"},
	"volc:seedream-4.0":               {"m_volc_seedream_v1", "r_volc_v1", "张", "1"},
	"volc:doubao-seedream-5-5-261028": {"m_volc_seedream_55_v1", "r_volc_v1", "张", "1"},
	"ali:qwen3-vl-embedding":          {"m_ali_vl_emb_v1", "r_ali_v1", "1K tokens", "0.1"},
	"baidu:paddleocr-vl":              {"m_baidu_ocr_vl_v1", "r_baidu_v1", "页", "1"},
	"baidu:PaddleOCR-VL-1.6":          {"m_baidu_ocr_16_v1", "r_baidu_v1", "页", "1"},
	"baidu:PaddleOCR-VL-1.8":          {"m_baidu_ocr_18_v1", "r_baidu_v1", "页", "1"},
	"ali:qwen3-tts-flash":             {"m_ali_tts_flash_v1", "r_ali_v1", "1K 字符", "0.01"},
	"ali:qwen3-asr-flash":             {"m_ali_asr_flash_v1", "r_ali_v1", "秒", "1"},
	"volc:doubao-tts":                 {"m_volc_tts_v1", "r_volc_v1", "1K 字符", "0.01"},
	"volc:doubao-asr":                 {"m_volc_asr_v1", "r_volc_v1", "秒", "1"},
}

type routeMeter struct {
	RouteID           string `json:"routeId"`
	ModelID           string `json:"modelId"`
	Operation         string `json:"operation"`
	Unit              string `json:"unit"`
	MeterVersion      string `json:"meterVersion"`
	RouterRateVersion string `json:"routerRateVersion"`
	BaseAmountDecimal string `json:"baseAmountDecimal"`
	MinBillableQty    string `json:"minBillableQty"`
}

func (c *Client) productionMeter(routeID, region, currency string) (routeMeter, bool) {
	spec, ok := c.routes[routeID]
	if !ok {
		return routeMeter{}, false
	}
	contract, ok := productionContracts[routeID]
	price := spec.RateDecimal
	if tariff, chat := chatTariffs[spec.ModelID]; chat && region == "cn" && currency == "CNY" && tariff.route == routeID {
		contract = productionContract{tariff.meter, tariff.rate, "1K tokens", "0.001"}
		price = tariff.amount(0, 0, 1000, "peak")
		ok = true
	}
	if !ok {
		return routeMeter{}, false
	}
	return routeMeter{
		RouteID: routeID, ModelID: spec.ModelID, Operation: spec.Operation, Unit: contract.unit,
		MeterVersion: contract.meter, RouterRateVersion: contract.rate, MinBillableQty: contract.minQty, BaseAmountDecimal: price,
	}, true
}

// The gateway owns a region-wide wholesale catalog. UniHub applies app and
// account-kind permissions and retail prices separately.
func (c *Client) routeCatalog(ctx *gin.Context) {
	ctx.Header("Cache-Control", "no-store")
	if !c.ValidServiceToken(ctx.GetHeader("X-UniHub-Service-Token")) {
		ctx.JSON(http.StatusUnauthorized, gin.H{"error": "invalid_service_token"})
		return
	}
	if c.cfg.UpstreamSimulator {
		ctx.JSON(http.StatusServiceUnavailable, gin.H{"error": "production_catalog_unavailable"})
		return
	}
	if ctx.Query("region") != c.cfg.Region || ctx.Query("currency") != c.cfg.Currency {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "invalid_catalog_region"})
		return
	}
	managed := ctx.Query("view") == "model_catalog"
	enabled, models, err := c.enabledModels(ctx.Request.Context(), managed)
	if err != nil {
		ctx.JSON(http.StatusBadGateway, gin.H{"error": "relay_catalog_unavailable"})
		return
	}
	routes := make([]routeMeter, 0)
	for id, spec := range c.routes {
		if enabled[spec.ModelID] {
			if meter, ok := c.productionMeter(id, c.cfg.Region, c.cfg.Currency); ok {
				routes = append(routes, meter)
			}
		}
	}
	metered := make(map[string]bool, len(routes))
	for _, route := range routes {
		metered[route.ModelID] = true
	}
	var receiptStatus string
	nativeRates, receiptStatus := c.availableNativeRates(ctx.Request.Context())
	for model, rate := range nativeRates {
		if enabled[model] && !metered[model] {
			routes = append(routes, rate.Meter)
			metered[model] = true
		}
	}
	unmetered := make([]string, 0)
	for id, available := range enabled {
		if available && !metered[id] {
			unmetered = append(unmetered, id)
		}
	}
	sort.Strings(unmetered)
	sort.Slice(routes, func(i, j int) bool { return routes[i].RouteID < routes[j].RouteID })
	payload := gin.H{"region": c.cfg.Region, "currency": c.cfg.Currency, "routes": routes, "unmeteredModelIds": unmetered, "nativeMeteringStatus": receiptStatus}
	if managed {
		payload["gatewayModels"] = models
	}
	ctx.JSON(http.StatusOK, payload)
}
