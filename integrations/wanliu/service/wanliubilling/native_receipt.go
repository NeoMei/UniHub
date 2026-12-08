package unihub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/gin-gonic/gin"
	"github.com/shopspring/decimal"
	"io"
	"net/http"
	"net/url"
	"time"
)

var (
	errNativeReceiptAbsent       = fmt.Errorf("%w: consume receipt not found", errProEvidence)
	errNativeReceiptUnverifiable = fmt.Errorf("%w: conflicting or incomplete final receipt", errProEvidence)
)

const nativeQuotaMeter = "m_native_quota_v1"

type nativeReceipt struct {
	RequestID string `json:"request_id"`
	Model     string `json:"model_name"`
	Type      int    `json:"type"`
	Quota     *int64 `json:"quota"`
	Other     string `json:"other"`
}

func (c *Client) usageRecords(ctx context.Context, requestID string) ([]nativeReceipt, error) {
	if c.cfg.NativeUsageToken == "" {
		rows, err := c.relayUsageHistory(ctx, requestID, requestID == "unihub-receipt-readiness")
		if err != nil {
			return nil, err
		}
		var matched []nativeReceipt
		for _, r := range rows {
			if r.RequestID == requestID && r.Type == 2 {
				matched = append(matched, r)
			}
		}
		return matched, nil
	}
	path := "/api/log/self?type=2&page_size=2&request_id=" + url.QueryEscape(requestID)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.cfg.UpstreamBaseURL+path, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.cfg.NativeUsageToken)
	res, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var reply struct {
		Success bool
		Data    struct {
			Total *int
			Items []nativeReceipt
		}
	}
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&reply) != nil || !reply.Success || reply.Data.Total == nil || reply.Data.Items == nil || *reply.Data.Total != len(reply.Data.Items) {
		return nil, errors.New("native usage read unavailable")
	}
	return reply.Data.Items, nil
}

func (c *Client) availableNativeRates(ctx context.Context) (map[string]nativeTariff, string) {
	if c.cfg.UpstreamBaseURL == "" {
		return nil, ""
	}
	status := "ready"
	if c.cfg.NativeUsageToken == "" && c.reconciler == nil {
		status = "receipt_store_unconfigured"
	} else if _, err := c.usageRecords(ctx, "unihub-receipt-readiness"); err != nil {
		status = "receipt_unavailable"
	}
	videoAvailable := c.videoAvailable()
	if status != "ready" && !videoAvailable {
		return nil, status
	}
	rates, err := c.nativeTariffs(ctx)
	if err != nil {
		return nil, "pricing_unavailable"
	}
	for model, rate := range rates {
		isVideo := rate.Meter.Operation == "video_generation"
		if (isVideo && !videoAvailable) || (!isVideo && status != "ready") {
			delete(rates, model)
		}
	}
	c.mu.Lock()
	c.lastNativeRates, c.nativeRatesReadAt = rates, time.Now()
	c.mu.Unlock()
	return rates, status
}

const (
	publishedNativeRatesTTL      = 60 * time.Second
	publishedNativeRatesGraceTTL = 5 * time.Minute
)

func nativeRatesMatchCatalog(rates map[string]nativeTariff, models []CatalogModel) bool {
	if len(rates) == 0 {
		return false
	}
	for _, model := range models {
		for _, route := range model.Routes {
			if route.MeterVersion == nativeQuotaMeter && rates[model.ModelID].Meter.RouterRateVersion != route.RouterRateVersion {
				return false
			}
		}
	}
	return true
}

// UniHub has just intersected the published app snapshot with the wholesale
// catalog. Reuse the exact immutable tariffs from that read when this instance
// served it. Another instance or a different version causes a fresh read.
// Serialize refreshes so concurrent bursts do not stampede /api/log/self and
// trigger transient rate-limit failures that would masquerade as 403
// model_not_allowed.
func (c *Client) ratesForPublishedCatalog(ctx context.Context, models []CatalogModel) map[string]nativeTariff {
	c.mu.RLock()
	rates, at := c.lastNativeRates, c.nativeRatesReadAt
	c.mu.RUnlock()
	if time.Since(at) < publishedNativeRatesTTL && nativeRatesMatchCatalog(rates, models) {
		return rates
	}
	c.nativeRefreshMu.Lock()
	defer c.nativeRefreshMu.Unlock()
	c.mu.RLock()
	rates, at = c.lastNativeRates, c.nativeRatesReadAt
	c.mu.RUnlock()
	if time.Since(at) < publishedNativeRatesTTL && nativeRatesMatchCatalog(rates, models) {
		return rates
	}
	fresh, _ := c.availableNativeRates(ctx)
	if len(fresh) > 0 {
		return fresh
	}
	// If the readiness/pricing probe transiently failed (e.g. upstream 429 or
	// timeout), keep serving the already-verified, RouterRateVersion-pinned
	// tariffs within a bounded grace window rather than dropping all native
	// models into spurious 403 model_not_allowed responses.
	if time.Since(at) < publishedNativeRatesGraceTTL && nativeRatesMatchCatalog(rates, models) {
		return rates
	}
	return fresh
}

func (c *Client) nativeReceipt(ctx context.Context, model, id string) (nativeReceipt, error) {
	for _, delay := range []time.Duration{0, 100 * time.Millisecond, 300 * time.Millisecond, time.Second, 2 * time.Second} {
		if delay > 0 {
			select {
			case <-ctx.Done():
				return nativeReceipt{}, ctx.Err()
			case <-time.After(delay):
			}
		}
		logs, err := c.usageRecords(ctx, id)
		if err != nil {
			return nativeReceipt{}, err
		}
		if len(logs) == 0 {
			continue
		}
		if len(logs) == 1 && logs[0].RequestID == id && logs[0].Type == 2 && logs[0].Model == model && logs[0].Quota != nil && *logs[0].Quota >= 0 {
			return logs[0], nil
		}
		return nativeReceipt{}, errNativeReceiptUnverifiable
	}
	return nativeReceipt{}, errNativeReceiptAbsent
}

// Images served inline by a task plugin can have a later quota adjustment.
// The completed task, linked from the native consume record, owns that total.
func (c *Client) inlineTaskQuota(ctx context.Context, id, model string) (int64, error) {
	if !nativeIDPattern.MatchString(id) {
		return 0, errNativeReceiptUnverifiable
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.cfg.UpstreamBaseURL+"/v1/video/generations/"+url.PathEscape(id), nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.cfg.UpstreamAPIKey)
	res, err := c.httpClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	var record struct {
		Code string
		Data struct {
			ID         string `json:"task_id"`
			Status     string
			Quota      *int64
			Properties struct {
				OriginModel string `json:"origin_model_name"`
			}
		}
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&record) != nil || record.Code != "success" || record.Data.ID != id {
		return 0, errProEvidence
	}
	if record.Data.Status == "FAILURE" || record.Data.Properties.OriginModel != "" && record.Data.Properties.OriginModel != model {
		return 0, errNativeReceiptUnverifiable
	}
	if record.Data.Status != "SUCCESS" {
		return 0, errProEvidence
	}
	if record.Data.Quota == nil || *record.Data.Quota < 0 {
		return 0, errNativeReceiptUnverifiable
	}
	return *record.Data.Quota, nil
}

func (client *Client) settleNativeDebit(ctx context.Context, id, ref, nativeID string, meter routeMeter, currency string) (*SettleResponse, error) {
	lookup := func() (int64, error) { return client.finalNativeQuota(ctx, meter, nativeID) }
	var quota int64
	var err error
	if client.reconciler != nil {
		quota, err = client.reconciler.verifiedQuota(ctx, id, ref, nativeID, lookup)
	} else {
		quota, err = lookup()
	}
	if err != nil {
		return nil, err
	}
	price, err := decimal.NewFromString(meter.BaseAmountDecimal)
	if err != nil || !price.IsPositive() {
		return nil, errProEvidence
	}
	s, err := client.SettleHold(ctx, id, SettleRequest{
		BaseAmount: price.Mul(decimal.NewFromInt(quota)).String(), ProviderCurrency: currency, UpstreamRef: nativeID,
		OfficialAmount: gin.H{"nativeQuota": quota, "baseAmountDecimal": meter.BaseAmountDecimal, "currency": currency, "routerRateVersion": meter.RouterRateVersion},
		ActualUsage:    gin.H{"modelId": meter.ModelID, "qty": quota, "unit": meter.Unit, "nativeRequestId": nativeID, "dispatchRef": ref},
	})
	if err != nil {
		return nil, err
	}
	if s.Hold.ID != id || quota > 0 && (s.Hold.Status != "settled" || !positiveUnits.MatchString(s.Hold.SettledUnits)) || quota == 0 && (s.Hold.Status != "released" || s.Hold.SettledUnits != "0") {
		return nil, errProEvidence
	}
	if s.Duplicate && (s.Hold.UpstreamRef != nativeID || s.Hold.ActualUsage.NativeRequestID != nativeID || s.Hold.ActualUsage.DispatchRef != ref || s.Hold.ActualUsage.Qty == nil || *s.Hold.ActualUsage.Qty != quota) {
		return nil, fmt.Errorf("conflicting settlement for hold %s", id)
	}
	return s, nil
}

func (client *Client) finalNativeQuota(ctx context.Context, meter routeMeter, nativeID string) (int64, error) {
	receipt, err := client.nativeReceipt(ctx, meter.ModelID, nativeID)
	if err != nil {
		return 0, err
	}
	if meter.Operation == "image_generation" {
		return client.imageReceiptQuota(ctx, receipt)
	}
	return *receipt.Quota, nil
}
