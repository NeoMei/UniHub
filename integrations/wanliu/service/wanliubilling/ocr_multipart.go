package unihub

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"log"
	"mime"
	"mime/multipart"
	"net/http"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"github.com/ledongthuc/pdf"
)

const (
	maxOcrMultipartBytes = 32 << 20
	maxOcrOptionalBytes  = 64 << 10
	ocrJobCacheTTL       = 15 * time.Minute
	maxOcrJobCacheItems  = 256
)

type ocrLayoutBlock struct {
	Label   string    `json:"label"`
	Content string    `json:"content"`
	BBox    []float64 `json:"bbox,omitempty"`
}

type ocrDocumentPage struct {
	Index  *int             `json:"index,omitempty"`
	Width  *float64         `json:"width,omitempty"`
	Height *float64         `json:"height,omitempty"`
	Text   string           `json:"text"`
	Layout []ocrLayoutBlock `json:"layout"`
}

type ocrDocumentPayload struct {
	ID    string            `json:"id"`
	Pages []ocrDocumentPage `json:"pages"`
}

type ocrJobCacheEntry struct {
	ID         string
	JobID      string
	TotalPages int64
	Document   ocrDocumentPayload
	ExpiresAt  time.Time
}

func ocrJobCacheKey(apiKey, taskID string) string {
	sum := sha256.Sum256([]byte(apiKey))
	return hex.EncodeToString(sum[:]) + ":" + taskID
}

func (c *Client) storeOcrJob(apiKey string, entry ocrJobCacheEntry) {
	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.ocrJobs == nil {
		c.ocrJobs = make(map[string]ocrJobCacheEntry)
	}
	for k, existing := range c.ocrJobs {
		if now.After(existing.ExpiresAt) {
			delete(c.ocrJobs, k)
		}
	}
	if len(c.ocrJobs) >= maxOcrJobCacheItems {
		var oldestKey string
		var oldestTime time.Time
		for k, existing := range c.ocrJobs {
			if oldestKey == "" || existing.ExpiresAt.Before(oldestTime) {
				oldestKey = k
				oldestTime = existing.ExpiresAt
			}
		}
		if oldestKey != "" {
			delete(c.ocrJobs, oldestKey)
		}
	}
	c.ocrJobs[ocrJobCacheKey(apiKey, entry.ID)] = entry
}

func (c *Client) loadOcrJob(apiKey, taskID string) (ocrJobCacheEntry, bool) {
	now := time.Now()
	key := ocrJobCacheKey(apiKey, taskID)
	c.mu.RLock()
	entry, ok := c.ocrJobs[key]
	c.mu.RUnlock()
	if !ok || now.After(entry.ExpiresAt) {
		return ocrJobCacheEntry{}, false
	}
	return entry, true
}

func inspectOcrUploadFile(fileBytes []byte, maxPages int) (fileName string, pages int64, err error) {
	if len(fileBytes) == 0 {
		return "", 0, errUnboundedRequest
	}
	if bytes.HasPrefix(fileBytes, []byte("%PDF-")) {
		defer func() {
			if recover() != nil {
				fileName, pages, err = "", 0, errUnboundedRequest
			}
		}()
		reader, pdfErr := pdf.NewReader(bytes.NewReader(fileBytes), int64(len(fileBytes)))
		if pdfErr != nil {
			return "", 0, errUnboundedRequest
		}
		count := int64(reader.NumPage())
		if count < 1 || count > int64(maxPages) || !paddlePDFPagesMatch(reader, count) {
			return "", 0, errUnboundedRequest
		}
		return "document.pdf", count, nil
	}
	cfg, format, imgErr := image.DecodeConfig(bytes.NewReader(fileBytes))
	if imgErr != nil || (format != "png" && format != "jpeg") || cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > 32_000_000 {
		return "", 0, errUnboundedRequest
	}
	return "document." + format, 1, nil
}

func buildPaddleMultipartBody(model, optionalPayload, fileName string, fileBytes []byte) ([]byte, string, error) {
	var out bytes.Buffer
	writer := multipart.NewWriter(&out)
	if err := writer.WriteField("model", model); err != nil {
		return nil, "", err
	}
	if err := writer.WriteField("optionalPayload", optionalPayload); err != nil {
		return nil, "", err
	}
	part, err := writer.CreateFormFile("file", fileName)
	if err != nil {
		return nil, "", err
	}
	if _, err = part.Write(fileBytes); err != nil {
		return nil, "", err
	}
	if err := writer.Close(); err != nil {
		return nil, "", err
	}
	return out.Bytes(), writer.FormDataContentType(), nil
}

func extractOcrDocument(taskID string, raw []byte) (ocrDocumentPayload, int64, error) {
	var parsed struct {
		Pages []json.RawMessage `json:"pages"`
		Usage struct {
			Pages int64 `json:"pages"`
		} `json:"usage"`
	}
	if json.Unmarshal(raw, &parsed) != nil || len(parsed.Pages) == 0 {
		return ocrDocumentPayload{}, 0, errNativeUsage
	}
	pages := make([]ocrDocumentPage, 0, len(parsed.Pages))
	for idx, rawPage := range parsed.Pages {
		var page struct {
			Markdown struct {
				Text string `json:"text"`
			} `json:"markdown"`
			PrunedResult struct {
				PageIndex *int     `json:"page_index"`
				Width     *float64 `json:"width"`
				Height    *float64 `json:"height"`
				Blocks    []struct {
					Label   string    `json:"block_label"`
					Content string    `json:"block_content"`
					BBox    []float64 `json:"block_bbox"`
				} `json:"parsing_res_list"`
			} `json:"prunedResult"`
		}
		if json.Unmarshal(rawPage, &page) != nil {
			return ocrDocumentPayload{}, 0, errNativeUsage
		}
		layout := make([]ocrLayoutBlock, 0, len(page.PrunedResult.Blocks))
		fallbackParts := make([]string, 0, len(page.PrunedResult.Blocks))
		for _, block := range page.PrunedResult.Blocks {
			item := ocrLayoutBlock{
				Label:   block.Label,
				Content: block.Content,
			}
			if len(block.BBox) == 4 {
				item.BBox = block.BBox
			}
			layout = append(layout, item)
			if strings.TrimSpace(block.Content) != "" {
				fallbackParts = append(fallbackParts, block.Content)
			}
		}
		text := page.Markdown.Text
		if strings.TrimSpace(text) == "" && len(fallbackParts) > 0 {
			text = strings.Join(fallbackParts, "\n\n")
		}
		pageIndex := idx
		if page.PrunedResult.PageIndex != nil && *page.PrunedResult.PageIndex >= 0 {
			pageIndex = *page.PrunedResult.PageIndex
		}
		docPage := ocrDocumentPage{
			Index:  &pageIndex,
			Text:   text,
			Layout: layout,
		}
		if page.PrunedResult.Width != nil && *page.PrunedResult.Width > 0 {
			docPage.Width = page.PrunedResult.Width
		}
		if page.PrunedResult.Height != nil && *page.PrunedResult.Height > 0 {
			docPage.Height = page.PrunedResult.Height
		}
		pages = append(pages, docPage)
	}
	totalPages := parsed.Usage.Pages
	if totalPages <= 0 {
		totalPages = int64(len(pages))
	}
	return ocrDocumentPayload{ID: taskID, Pages: pages}, totalPages, nil
}

func handleOcrJobGet(c *gin.Context, client *Client, apiKey string) {
	suffix := strings.TrimPrefix(c.Request.URL.Path, "/v1/ocr/")
	if suffix == "" {
		c.AbortWithStatusJSON(http.StatusNotFound, gin.H{"error": "ocr_job_not_found"})
		return
	}
	wantsDocument := false
	taskID := suffix
	if strings.HasSuffix(suffix, "/document") {
		wantsDocument = true
		taskID = strings.TrimSuffix(suffix, "/document")
	}
	if !nativeIDPattern.MatchString(taskID) || strings.Contains(taskID, "/") {
		c.AbortWithStatusJSON(http.StatusNotFound, gin.H{"error": "ocr_job_not_found"})
		return
	}
	entry, ok := client.loadOcrJob(apiKey, taskID)
	if !ok {
		c.AbortWithStatusJSON(http.StatusNotFound, gin.H{"error": "ocr_job_not_found"})
		return
	}
	if wantsDocument {
		c.AbortWithStatusJSON(http.StatusOK, entry.Document)
		return
	}
	c.AbortWithStatusJSON(http.StatusOK, gin.H{
		"id":     entry.ID,
		"job_id": entry.JobID,
		"state":  "done",
		"progress": gin.H{
			"totalPages":     entry.TotalPages,
			"extractedPages": entry.TotalPages,
		},
	})
}

func handleMultipartOcrPost(c *gin.Context, client *Client, apiKey string, mapping routeMapping) {
	mediaType, params, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || mediaType != "multipart/form-data" || params["boundary"] == "" {
		c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_ocr_document"})
		return
	}
	rawBody, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, maxOcrMultipartBytes))
	if err != nil {
		c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_ocr_document"})
		return
	}
	reader := multipart.NewReader(bytes.NewReader(rawBody), params["boundary"])
	var requestedModel string
	optionalPayload := "{}"
	var fileBytes []byte
	for {
		part, partErr := reader.NextPart()
		if errors.Is(partErr, io.EOF) {
			break
		}
		if partErr != nil {
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_ocr_document"})
			return
		}
		name := part.FormName()
		data, readErr := io.ReadAll(io.LimitReader(part, maxOcrMultipartBytes+1))
		_ = part.Close()
		if readErr != nil || len(data) > maxOcrMultipartBytes {
			c.AbortWithStatusJSON(http.StatusRequestEntityTooLarge, gin.H{"error": "ocr_file_too_large"})
			return
		}
		switch name {
		case "model":
			requestedModel = strings.TrimSpace(string(data))
		case "optionalPayload":
			trimmed := strings.TrimSpace(string(data))
			if len(trimmed) > maxOcrOptionalBytes || (trimmed != "" && !json.Valid([]byte(trimmed))) {
				c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_ocr_document"})
				return
			}
			if trimmed != "" {
				optionalPayload = trimmed
			}
		case "file":
			fileBytes = data
		}
	}
	if requestedModel == "" {
		requestedModel = mapping.DefaultModel
	}
	fileName, reservedPages, err := inspectOcrUploadFile(fileBytes, client.cfg.OCRMaxPages)
	if err != nil {
		c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_ocr_document", "detail": "Provide a valid PDF, PNG or JPEG file within the page limit."})
		return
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
	if !client.cfg.usesPaddleJobs() || client.cfg.OCRUpstreamBaseURL == "" || client.cfg.OCRUpstreamAPIKey == "" || modelEntry.ModelID != paddleModel {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "native_endpoint_not_configured"})
		return
	}
	uploadBody, uploadContentType, err := buildPaddleMultipartBody(paddleModel, optionalPayload, fileName, fileBytes)
	if err != nil {
		c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_ocr_document"})
		return
	}
	spec, ok := ResolveRouteSpec(client, catalog, modelEntry.ModelID, route)
	if !ok {
		c.AbortWithStatusJSON(http.StatusBadGateway, gin.H{"error": "router_rate_missing", "routeId": route.RouteID})
		return
	}
	estimatedAmount, err := ComputeBaseAmount(spec, reservedPages)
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
	dispatchRef := randomHexID("up")

	req, err := http.NewRequestWithContext(c.Request.Context(), http.MethodPost, client.cfg.OCRUpstreamBaseURL+client.cfg.OCRUpstreamPath, bytes.NewReader(uploadBody))
	if err != nil {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "invalid_native_endpoint"})
		return
	}
	req.Header.Set("Content-Type", uploadContentType)
	req.Header.Set("Authorization", "Bearer "+client.cfg.OCRUpstreamAPIKey)
	req.Header.Set("X-Request-Id", dispatchRef)

	hold, err := client.CreateHold(c.Request.Context(), HoldRequest{
		APIKey: apiKey, RequestID: requestID, RouteID: route.RouteID, MeterVersion: route.MeterVersion,
		RouterRateVersion: route.RouterRateVersion, ProviderCurrency: spec.ProviderCurrency, BaseAmount: estimatedAmount,
		OfficialAmount: gin.H{
			"estimatedQty": reservedPages, "unit": route.Unit, "rateDecimal": spec.RateDecimal,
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
	resp, err := client.runPaddleJob(req, reservedPages, holdID, dispatchRef)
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
	body, readErr := boundedProductionResponseBody(resp.Body, route.Operation)
	if readErr != nil || resp.StatusCode < 200 || resp.StatusCode >= 300 {
		pendingMeter(c, holdID, nativeID, "native_http_failure")
		return
	}
	taskID := randomHexID("ocr")
	doc, actualPages, err := extractOcrDocument(taskID, body)
	if err != nil || actualPages < 1 || actualPages > reservedPages {
		pendingMeter(c, holdID, nativeID, "native_usage_unconfirmed")
		return
	}
	actualAmount, err := ComputeBaseAmount(spec, actualPages)
	if err != nil {
		pendingMeter(c, holdID, nativeID, "settlement_compute_failed")
		return
	}
	completed := time.Now()
	settle, err := client.SettleHold(context.WithoutCancel(c.Request.Context()), holdID, SettleRequest{
		BaseAmount: actualAmount, ProviderCurrency: spec.ProviderCurrency, UpstreamRef: nativeID,
		OfficialAmount: gin.H{
			"actualQty": actualPages, "unit": route.Unit, "rateDecimal": spec.RateDecimal,
			"currency": spec.ProviderCurrency, "meterVersion": route.MeterVersion, "routerRateVersion": route.RouterRateVersion,
		},
		ActualUsage: gin.H{
			"qty": actualPages, "unit": route.Unit, "modelId": modelEntry.ModelID, "routeId": route.RouteID,
			"meterVersion": route.MeterVersion, "routerRateVersion": route.RouterRateVersion,
			"nativeRequestId": nativeID, "dispatchRef": dispatchRef,
			"dispatchAt": start.UTC(), "completedAt": completed.UTC(),
		},
	})
	if err != nil || settle == nil || settle.Hold.ID != holdID || settle.Hold.Status != "settled" {
		pendingMeter(c, holdID, nativeID, "settlement_unconfirmed")
		return
	}
	log.Printf("UniHub multipart OCR settled hold=%s task=%s job=%s pages=%d", holdID, taskID, nativeID, actualPages)
	c.Header("X-UniHub-Settled-Units", settle.Hold.SettledUnits)
	client.storeOcrJob(apiKey, ocrJobCacheEntry{
		ID:         taskID,
		JobID:      nativeID,
		TotalPages: actualPages,
		Document:   doc,
		ExpiresAt:  time.Now().Add(ocrJobCacheTTL),
	})
	c.AbortWithStatusJSON(http.StatusOK, gin.H{
		"id":     taskID,
		"job_id": nativeID,
		"state":  "done",
		"progress": gin.H{
			"totalPages":     actualPages,
			"extractedPages": actualPages,
		},
	})
}
