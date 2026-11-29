package unihub

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
)

func productionResponseBodyLimit(operation string) int64 {
	switch operation {
	case "image_generation":
		return 256 << 20
	case "embedding", "multimodal_embedding", "ocr_parse":
		return 64 << 20
	default:
		return 16 << 20
	}
}

func boundedProductionResponseBody(reader io.Reader, operation string) ([]byte, error) {
	limit := productionResponseBodyLimit(operation)
	body, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if int64(len(body)) > limit {
		return nil, errProEvidence
	}
	return body, err
}

func handleProductionRoute(c *gin.Context, client *Client, apiKey string, catalog *CatalogResponse, model *CatalogModel, route *CatalogRoute, rawBody []byte) {
	upstreamBaseURL, upstreamAPIKey := client.cfg.UpstreamBaseURL, client.cfg.UpstreamAPIKey
	if route.Operation == "ocr_parse" {
		upstreamBaseURL, upstreamAPIKey = client.cfg.OCRUpstreamBaseURL, client.cfg.OCRUpstreamAPIKey
	}
	if upstreamBaseURL == "" || upstreamAPIKey == "" || strings.HasPrefix(upstreamAPIKey, "uh_live_") {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "native_endpoint_not_configured"})
		return
	}
	prepared, err := prepareProductionRequest(c.Request.URL.Path, route.Operation, model.ModelID, rawBody, client.cfg)
	if err != nil {
		c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "unbounded_billable_request"})
		return
	}
	paddle := route.Operation == "ocr_parse" && client.cfg.usesPaddleJobs()
	contentType := "application/json"
	if paddle {
		prepared.body, contentType, err = preparePaddleUpload(rawBody, prepared.reservationQty)
		if err != nil || model.ModelID != paddleModel {
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_ocr_document", "detail": "Provide a PDF, PNG or JPEG data URL and its page count."})
			return
		}
	}
	spec, ok := ResolveRouteSpec(client, catalog, model.ModelID, route)
	if !ok {
		c.AbortWithStatusJSON(http.StatusBadGateway, gin.H{"error": "router_rate_missing", "routeId": route.RouteID})
		return
	}
	estimatedAmount, err := ComputeBaseAmount(spec, prepared.reservationQty)
	if err != nil {
		c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": "rate_compute_failed"})
		return
	}
	requestID := strings.TrimSpace(c.GetHeader("X-Request-Id"))
	if requestID == "" {
		requestID = randomHexID("req")
	}
	c.Header("X-Request-Id", requestID)
	dispatchRef := randomHexID("up")
	nativeURL := upstreamBaseURL + prepared.path
	if !paddle && c.Request.URL.RawQuery != "" {
		nativeURL += "?" + c.Request.URL.RawQuery
	}
	req, err := http.NewRequestWithContext(c.Request.Context(), http.MethodPost, nativeURL, bytes.NewReader(prepared.body))
	if err != nil {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "invalid_native_endpoint"})
		return
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Authorization", "Bearer "+upstreamAPIKey)
	req.Header.Set("X-Request-Id", dispatchRef)

	hold, err := client.CreateHold(c.Request.Context(), HoldRequest{
		APIKey: apiKey, RequestID: requestID, RouteID: route.RouteID, MeterVersion: route.MeterVersion,
		RouterRateVersion: route.RouterRateVersion, ProviderCurrency: spec.ProviderCurrency, BaseAmount: estimatedAmount,
		OfficialAmount: gin.H{
			"estimatedQty": prepared.reservationQty, "unit": route.Unit, "rateDecimal": spec.RateDecimal,
			"currency": spec.ProviderCurrency, "meterVersion": route.MeterVersion, "routerRateVersion": route.RouterRateVersion,
		},
		TTLSeconds: 300, ReconcileTTLSeconds: 3600,
	})
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	if !newReservation(c, hold) {
		return
	}
	holdID := hold.Hold.ID
	c.Header("X-UniHub-Hold-Id", holdID)
	c.Header("X-UniHub-Route-Id", route.RouteID)
	if !positiveUnits.MatchString(hold.Hold.AuthorizedUnits) {
		pendingMeter(c, holdID, dispatchRef, "reservation_unconfirmed")
		return
	}
	if !confirmProDispatch(c.Request.Context(), client, holdID, dispatchRef) {
		pendingMeter(c, holdID, dispatchRef, "commit_unconfirmed")
		return
	}

	start := time.Now()
	var resp *http.Response
	if paddle {
		resp, err = client.runPaddleJob(req, prepared.reservationQty, holdID, dispatchRef)
	} else {
		resp, err = client.upstreamClient.Do(req)
	}
	if err != nil {
		pendingMeter(c, holdID, dispatchRef, "native_transport_unconfirmed")
		return
	}
	defer resp.Body.Close()
	nativeID := resp.Header.Get(common.RequestIdKey)
	if len(resp.Header.Values(common.RequestIdKey)) != 1 || !nativeIDPattern.MatchString(nativeID) {
		pendingMeter(c, holdID, dispatchRef, "native_request_id_missing")
		return
	}
	c.Header(common.RequestIdKey, nativeID)
	log.Printf("UniHub native dispatch hold=%s upstreamRef=%s nativeRequestId=%s routeId=%s", holdID, dispatchRef, nativeID, route.RouteID)
	body, readErr := boundedProductionResponseBody(resp.Body, route.Operation)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if readErr == nil && json.Valid(body) {
			c.Header("X-UniHub-Billing-State", "reconciliation_required")
			c.Data(resp.StatusCode, "application/json", body)
			c.Abort()
			return
		}
		pendingMeter(c, holdID, nativeID, "native_http_failure")
		return
	}
	mediaType, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if readErr != nil || mediaType != "application/json" {
		pendingMeter(c, holdID, nativeID, "native_usage_unconfirmed")
		return
	}
	evidence, err := parseNativeUsage(route.Operation, model.ModelID, nativeID, body)
	if err != nil || evidence.qty > prepared.reservationQty {
		pendingMeter(c, holdID, nativeID, "native_usage_unconfirmed")
		return
	}
	clientBody, err := formatNativeResponse(prepared.responseProtocol, nativeID, evidence, body)
	if err != nil {
		pendingMeter(c, holdID, nativeID, "native_usage_unconfirmed")
		return
	}
	actualAmount, err := ComputeBaseAmount(spec, evidence.qty)
	if err != nil {
		pendingMeter(c, holdID, nativeID, "native_usage_unconfirmed")
		return
	}
	completed := time.Now()
	settlement, err := client.SettleHold(context.WithoutCancel(c.Request.Context()), holdID, SettleRequest{
		BaseAmount: actualAmount, ProviderCurrency: spec.ProviderCurrency, UpstreamRef: nativeID,
		OfficialAmount: gin.H{
			"actualQty": evidence.qty, "unit": route.Unit, "rateDecimal": spec.RateDecimal,
			"currency": spec.ProviderCurrency, "nativeRequestId": nativeID,
			"meterVersion": route.MeterVersion, "routerRateVersion": route.RouterRateVersion,
		},
		ActualUsage: gin.H{
			"qty": evidence.qty, "unit": route.Unit, "modelId": model.ModelID,
			"routeId": route.RouteID, "meterVersion": route.MeterVersion, "routerRateVersion": route.RouterRateVersion,
			"nativeRequestId": nativeID, "dispatchRef": dispatchRef, "nativeUsage": evidence.raw,
			"dispatchAt": start.UTC(), "completedAt": completed.UTC(),
		},
	})
	if err != nil || settlement == nil || settlement.Duplicate || settlement.Hold.ID != holdID ||
		settlement.Hold.Status != "settled" || !positiveUnits.MatchString(settlement.Hold.SettledUnits) ||
		(settlement.PlatformDifferenceUnits != "" && settlement.PlatformDifferenceUnits != "0") {
		pendingMeter(c, holdID, nativeID, "settlement_unconfirmed")
		return
	}
	c.Header("X-UniHub-Settled-Units", settlement.Hold.SettledUnits)
	c.Data(resp.StatusCode, "application/json", clientBody)
	c.Abort()
}
