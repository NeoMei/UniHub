package unihub

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
)

const (
	maxAudioRequestBytes  = 25 << 20
	maxAudioResponseBytes = 32 << 20
	maxAudioSeconds       = 3600
)

func extractMultipartAudioRequest(contentType string, raw []byte) (model string, seconds int64, err error) {
	mediaType, params, err := mime.ParseMediaType(contentType)
	if err != nil || mediaType != "multipart/form-data" || params["boundary"] == "" {
		return "", 0, errors.New("invalid multipart content type")
	}
	reader := multipart.NewReader(bytes.NewReader(raw), params["boundary"])
	var fileBytes []byte
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", 0, err
		}
		name := part.FormName()
		data, readErr := io.ReadAll(io.LimitReader(part, maxAudioRequestBytes+1))
		_ = part.Close()
		if readErr != nil || len(data) > maxAudioRequestBytes {
			return "", 0, errors.New("audio part too large")
		}
		switch name {
		case "model":
			model = strings.TrimSpace(string(data))
		case "file":
			fileBytes = data
		}
	}
	if len(fileBytes) == 0 {
		return "", 0, errors.New("missing audio file")
	}
	seconds = estimateAudioDurationSeconds(fileBytes)
	return model, seconds, nil
}

func estimateAudioDurationSeconds(data []byte) int64 {
	// Parse standard PCM WAV header for accurate duration when available.
	if len(data) >= 44 && string(data[0:4]) == "RIFF" && string(data[8:12]) == "WAVE" {
		byteRate := binary.LittleEndian.Uint32(data[28:32])
		dataSize := binary.LittleEndian.Uint32(data[40:44])
		if byteRate > 0 && dataSize > 0 {
			secs := int64((uint64(dataSize) + uint64(byteRate) - 1) / uint64(byteRate))
			if secs < 1 {
				secs = 1
			}
			if secs > maxAudioSeconds {
				secs = maxAudioSeconds
			}
			return secs
		}
	}
	// Fallback conservative estimate (~16 KB/s) bounded to [1, maxAudioSeconds].
	secs := int64((len(data) + 15999) / 16000)
	if secs < 1 {
		secs = 1
	}
	if secs > maxAudioSeconds {
		secs = maxAudioSeconds
	}
	return secs
}

func handleAudioModelCall(c *gin.Context, client *Client, apiKey string, mapping routeMapping) {
	rawBody, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, maxAudioRequestBytes))
	if err != nil {
		c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_request_body"})
		return
	}
	contentType := c.GetHeader("Content-Type")
	var requestedModel string
	var billableQty int64
	if mapping.Operation == "transcription" {
		requestedModel, billableQty, err = extractMultipartAudioRequest(contentType, rawBody)
		if err != nil {
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_audio_request"})
			return
		}
		if requestedModel == "" {
			requestedModel = mapping.DefaultModel
		}
	} else {
		var body struct {
			Model string `json:"model"`
			Input string `json:"input"`
		}
		if common.Unmarshal(rawBody, &body) != nil || strings.TrimSpace(body.Input) == "" {
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_speech_request"})
			return
		}
		requestedModel = strings.TrimSpace(body.Model)
		if requestedModel == "" {
			requestedModel = mapping.DefaultModel
		}
		billableQty = int64(len([]rune(strings.TrimSpace(body.Input))))
		if billableQty < 10 {
			billableQty = 10
		}
		contentType = "application/json"
	}

	bypass := client.cfg.CatalogCacheTTL <= 0
	catalog, err := client.Catalog(c.Request.Context(), apiKey, bypass)
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	if !catalog.HasAppSeat {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "app_seat_required"})
		return
	}
	modelEntry, route := resolveModelRoute(catalog, requestedModel, mapping)
	if modelEntry == nil || route == nil {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "model_not_allowed", "model": requestedModel})
		return
	}
	spec, ok := ResolveRouteSpec(client, catalog, modelEntry.ModelID, route)
	if !ok {
		c.AbortWithStatusJSON(http.StatusBadGateway, gin.H{"error": "router_rate_missing", "routeId": route.RouteID})
		return
	}
	baseAmount, err := ComputeBaseAmount(spec, billableQty)
	if err != nil {
		c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": "rate_compute_failed"})
		return
	}

	requestID := strings.TrimSpace(c.GetHeader("Idempotency-Key"))
	if requestID == "" {
		requestID = strings.TrimSpace(c.GetHeader("X-Request-Id"))
	}
	if requestID == "" {
		requestID = randomHexID("req")
	}
	c.Header("X-Request-Id", requestID)
	holdResp, err := client.CreateHold(c.Request.Context(), HoldRequest{
		APIKey:            apiKey,
		RequestID:         requestID,
		RouteID:           route.RouteID,
		MeterVersion:      route.MeterVersion,
		RouterRateVersion: route.RouterRateVersion,
		BaseAmount:        baseAmount,
		ProviderCurrency:  spec.ProviderCurrency,
		OfficialAmount: map[string]any{
			"estimatedQty": billableQty,
			"unit":         route.Unit,
			"rateDecimal":  spec.RateDecimal,
			"currency":     spec.ProviderCurrency,
		},
		TTLSeconds:          300,
		ReconcileTTLSeconds: 3600,
	})
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	if !newReservation(c, holdResp) {
		return
	}
	holdID := holdResp.Hold.ID
	dispatchRef := randomHexID("up")
	c.Header("X-UniHub-Hold-Id", holdID)
	c.Header("X-UniHub-Route-Id", route.RouteID)

	if err := client.CommitHold(c.Request.Context(), holdID, dispatchRef, "dispatching"); err != nil {
		pendingMeter(c, holdID, dispatchRef, "commit_unconfirmed")
		return
	}
	if client.cfg.UpstreamBaseURL == "" || client.cfg.UpstreamAPIKey == "" {
		_ = client.ReleaseHold(context.Background(), holdID)
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "upstream_not_configured"})
		return
	}

	start := time.Now()
	req, err := http.NewRequestWithContext(context.WithoutCancel(c.Request.Context()), http.MethodPost, client.cfg.UpstreamBaseURL+c.Request.URL.Path, bytes.NewReader(rawBody))
	if err != nil {
		_ = client.ReleaseHold(context.Background(), holdID)
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "invalid_upstream_request"})
		return
	}
	req.Header.Set("Authorization", "Bearer "+client.cfg.UpstreamAPIKey)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("X-Request-Id", dispatchRef)

	resp, err := client.upstreamClient.Do(req)
	if err != nil {
		pendingMeter(c, holdID, dispatchRef, "native_transport_unconfirmed")
		return
	}
	defer resp.Body.Close()

	respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, maxAudioResponseBytes+1))
	if readErr != nil || len(respBody) > maxAudioResponseBytes {
		pendingMeter(c, holdID, dispatchRef, "native_response_incomplete")
		return
	}
	nativeID := resp.Header.Get(common.RequestIdKey)
	settledRef := dispatchRef
	if nativeID != "" {
		settledRef = nativeID
		c.Header(common.RequestIdKey, nativeID)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if resp.StatusCode >= 500 || resp.StatusCode == http.StatusTooManyRequests {
			pendingMeter(c, holdID, settledRef, "native_transport_unconfirmed")
			return
		}
		_ = client.ReleaseHold(context.Background(), holdID)
		if len(respBody) > 0 && json.Valid(respBody) {
			c.Data(resp.StatusCode, "application/json", respBody)
		} else {
			c.JSON(resp.StatusCode, gin.H{"error": "upstream_failed", "holdId": holdID})
		}
		c.Abort()
		return
	}

	if mapping.Operation == "transcription" {
		var parsed struct {
			Text *string `json:"text"`
		}
		if common.Unmarshal(respBody, &parsed) != nil || parsed.Text == nil {
			pendingMeter(c, holdID, settledRef, "native_usage_unconfirmed")
			return
		}
	} else if len(respBody) == 0 {
		pendingMeter(c, holdID, settledRef, "native_usage_unconfirmed")
		return
	}

	completed := time.Now()
	settlement, err := client.SettleHold(context.WithoutCancel(c.Request.Context()), holdID, SettleRequest{
		BaseAmount:       baseAmount,
		ProviderCurrency: spec.ProviderCurrency,
		UpstreamRef:      settledRef,
		OfficialAmount: map[string]any{
			"actualQty":   billableQty,
			"unit":        route.Unit,
			"rateDecimal": spec.RateDecimal,
			"currency":    spec.ProviderCurrency,
		},
		ActualUsage: map[string]any{
			"qty":               billableQty,
			"unit":              route.Unit,
			"modelId":           modelEntry.ModelID,
			"routeId":           route.RouteID,
			"meterVersion":      route.MeterVersion,
			"routerRateVersion": route.RouterRateVersion,
			"nativeRequestId":   settledRef,
			"dispatchRef":       dispatchRef,
			"dispatchAt":        start.UTC(),
			"completedAt":       completed.UTC(),
		},
	})
	if err != nil || settlement == nil || settlement.Hold.ID != holdID || settlement.Hold.Status != "settled" {
		pendingMeter(c, holdID, settledRef, "settlement_unconfirmed")
		return
	}
	c.Header("X-UniHub-Settled-Units", settlement.Hold.SettledUnits)
	respContentType := resp.Header.Get("Content-Type")
	if respContentType == "" {
		if mapping.Operation == "transcription" {
			respContentType = "application/json"
		} else {
			respContentType = "audio/mpeg"
		}
	}
	c.Data(resp.StatusCode, respContentType, respBody)
	c.Abort()
}
