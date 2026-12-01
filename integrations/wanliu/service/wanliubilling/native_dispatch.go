package unihub

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
)

// Native billing receipts already account for cache tiers, group ratios and
// provider adjustments. Only the reservation uses a calculated upper bound.
func handleNativeMetered(c *gin.Context, client *Client, apiKey string, rate nativeTariff, raw []byte) {
	meter := rate.Meter
	var prepared nativeRequest
	var err error
	switch meter.Operation {
	case "chat":
		prepared, err = prepareNativeChat(raw)
	case "image_generation":
		prepared, err = prepareNativeImage(raw)
	default:
		c.AbortWithStatusJSON(403, gin.H{"error": "unsupported_billable_route"})
		return
	}
	if err != nil {
		c.AbortWithStatusJSON(400, gin.H{"error": "unbounded_billable_request"})
		return
	}
	limit, err := rate.reserve(prepared.facts)
	if err != nil || limit <= 0 {
		c.AbortWithStatusJSON(400, gin.H{"error": "invalid_native_reservation"})
		return
	}
	if wait := client.receiptDelay(); client.cfg.NativeUsageToken == "" && wait > 0 {
		c.Header("Retry-After", fmt.Sprint(int(wait/time.Second)+1))
		c.AbortWithStatusJSON(429, gin.H{"error": "gateway_receipt_rate_limited"})
		return
	}
	ref := randomHexID("up")
	req, err := http.NewRequest(http.MethodPost, client.cfg.UpstreamBaseURL+c.Request.URL.Path, bytes.NewReader(prepared.body))
	if err != nil {
		c.AbortWithStatusJSON(503, gin.H{"error": "invalid_native_endpoint"})
		return
	}
	req.Header.Set("Authorization", "Bearer "+client.cfg.UpstreamAPIKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Request-Id", ref)
	requestID := strings.TrimSpace(c.GetHeader("X-Request-Id"))
	if requestID == "" {
		requestID = randomHexID("req")
	}
	c.Header("X-Request-Id", requestID)
	hold, err := client.CreateHold(c.Request.Context(), HoldRequest{
		APIKey: apiKey, RequestID: requestID, RouteID: meter.RouteID, MeterVersion: meter.MeterVersion, RouterRateVersion: meter.RouterRateVersion,
		ProviderCurrency: client.cfg.Currency, BaseAmount: rate.amount(limit), OfficialAmount: gin.H{"maxNativeQuota": limit, "unit": meter.Unit},
		TTLSeconds: 300, ReconcileTTLSeconds: 3600, NativeReceiptRecovery: client.reconciler != nil,
	})
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	if !newReservation(c, hold) {
		return
	}
	id := hold.Hold.ID
	c.Header("X-UniHub-Hold-Id", id)
	c.Header("X-UniHub-Route-Id", meter.RouteID)
	dispatch := nativeDispatchRecord{DispatchRef: ref, Meter: meter, Currency: client.cfg.Currency}
	if client.reconciler != nil {
		// The reservation still expires normally until commit. Persist the
		// intent first so even a crash before headers has a recovery owner.
		if !hold.Hold.PricingSnapshot.NativeReceiptRecovery || client.reconciler.insertDispatch(c.Request.Context(), id, dispatch, time.Hour) != nil {
			pendingMeter(c, id, ref, "receipt_store_unavailable")
			return
		}
	}
	if !positiveUnits.MatchString(hold.Hold.AuthorizedUnits) || !confirmProDispatch(c.Request.Context(), client, id, ref) {
		pendingMeter(c, id, ref, "commit_unconfirmed")
		return
	}
	// Finish metering after the caller disconnects. A committed request is
	// dispatched exactly once; a retry must not incur a second native charge.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 4*time.Minute)
	defer cancel()
	resp, err := client.upstreamClient.Do(req.WithContext(ctx))
	if err != nil {
		pendingMeter(c, id, ref, "native_transport_unconfirmed")
		return
	}
	defer resp.Body.Close()
	nativeID := resp.Header.Get(common.RequestIdKey)
	if len(resp.Header.Values(common.RequestIdKey)) != 1 || !nativeIDPattern.MatchString(nativeID) {
		pendingMeter(c, id, ref, "native_request_id_missing")
		return
	}
	log.Printf("UniHub native dispatch hold=%s upstreamRef=%s nativeRequestId=%s routeId=%s", id, ref, nativeID, meter.RouteID)
	c.Header(common.RequestIdKey, nativeID)
	tracked := false
	if client.reconciler != nil {
		dispatch.NativeID = nativeID
		dispatch.Rejected = resp.StatusCode < 200 || resp.StatusCode >= 300
		if err := client.reconciler.track(ctx, id, dispatch); err != nil {
			pendingMeter(c, id, nativeID, "receipt_store_unavailable")
			return
		}
		tracked = true
	}
	mediaType, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	var body []byte
	success := resp.StatusCode >= 200 && resp.StatusCode < 300
	stream := success && prepared.stream && mediaType == "text/event-stream"
	switch {
	case stream:
		err = forwardNativeEvents(c, resp.Body)
	case mediaType == "application/json":
		body, err = boundedProductionResponseBody(resp.Body, meter.Operation)
		if !json.Valid(body) {
			err = errProEvidence
		}
	default:
		err = errProEvidence
	}
	// A malformed or truncated client response can still incur a real charge.
	// Reconcile the native debit independently from delivery of the response.
	settled, settleErr := client.settleNativeDebit(ctx, id, ref, nativeID, meter, client.cfg.Currency)
	if settleErr != nil {
		if !tracked && success {
			pendingMeter(c, id, nativeID, "native_receipt_unconfirmed")
			return
		}
		c.Header("X-UniHub-Billing-State", "pending_receipt")
	} else {
		if tracked {
			if err := client.reconciler.Done(ctx, id); err != nil {
				log.Printf("UniHub settled hold awaiting journal cleanup hold=%s", id)
			}
		}
		c.Header("X-UniHub-Settled-Units", settled.Hold.SettledUnits)
	}
	if err != nil {
		if c.Writer.Written() {
			_, _ = io.WriteString(c.Writer, "data: {\"error\":\"native_response_incomplete\"}\n\n")
			c.Writer.Flush()
			c.Abort()
			return
		}
		c.AbortWithStatusJSON(502, gin.H{"error": "native_response_incomplete", "holdId": id})
		return
	}
	if stream {
		_, _ = io.WriteString(c.Writer, "data: [DONE]\n\n")
		c.Writer.Flush()
	} else {
		c.Data(resp.StatusCode, "application/json", body)
	}
	c.Abort()
}

// Preserve SSE frames and delay the terminal success marker until settlement.
func forwardNativeEvents(c *gin.Context, r io.Reader) error {
	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache")
	c.Header("X-Accel-Buffering", "no")
	c.Writer.Header().Add("Trailer", "X-UniHub-Settled-Units")
	c.Writer.Header().Add("Trailer", "X-UniHub-Billing-State")
	c.Status(http.StatusOK)
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 32<<10), maxNativeBody)
	var event bytes.Buffer
	connected := true
	for scanner.Scan() {
		line := scanner.Text()
		if event.Len()+len(line) > maxNativeBody {
			return errProEvidence
		}
		if line != "" {
			event.WriteString(line)
			event.WriteByte('\n')
			continue
		}
		if strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(event.String()), "data:")) == "[DONE]" {
			return nil
		}
		if connected && event.Len() > 0 {
			_, err := fmt.Fprintf(c.Writer, "%s\n", event.Bytes())
			connected = err == nil
			if connected {
				c.Writer.Flush()
			}
		}
		event.Reset()
	}
	return errProEvidence
}
