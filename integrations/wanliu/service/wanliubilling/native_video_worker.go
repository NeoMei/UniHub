package unihub

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"github.com/shopspring/decimal"
)

const (
	videoPollInterval = 10 * time.Second
	videoReserveTTL   = 5 * time.Minute
)

func (j *videoJob) amount(quota int64) (string, error) {
	unit, err := decimal.NewFromString(j.UnitPrice)
	if err != nil || !unit.IsPositive() || quota < 0 {
		return "", errors.New("invalid video price snapshot")
	}
	return unit.Mul(decimal.NewFromInt(quota)).String(), nil
}

func (c *Client) videoAvailable() bool {
	return c.videoReady.Load() && c.receiptDelay() <= 0
}

func (v *NativeVideo) verifyCapability(ctx context.Context) error {
	_, err := v.client.relayUsageHistory(ctx, "", true)
	if err == nil && v.client.receiptDelay() > 0 {
		err = errors.New("native video receipts throttled")
	}
	if ctx.Err() == nil {
		v.client.videoReady.Store(err == nil)
	}
	return err
}

func (v *NativeVideo) nativeRequest(ctx context.Context, method, path string, body []byte) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, v.client.cfg.UpstreamBaseURL+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+v.client.cfg.UpstreamAPIKey)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return req, nil
}

func videoJSON(resp *http.Response, limit int64, dst any) error {
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return errProEvidence
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || int64(len(raw)) > limit || json.Unmarshal(raw, dst) != nil {
		return errProEvidence
	}
	return nil
}

func (v *NativeVideo) advance(ctx context.Context, j *videoJob) error {
	switch j.Phase {
	case "creating":
		// A lost CreateHold reply may leave a reservation, but this phase has
		// never committed it. The ordinary reservation sweep releases it.
		if delay := time.Until(time.Unix(j.Created, 0).Add(videoReserveTTL)); delay > 0 {
			return v.save(ctx, j, delay)
		}
		j.Phase, j.Status, j.SettledUnits, j.Finished = "done", "failed", "0", time.Now().Unix()
		return v.save(ctx, j, -1)
	case "reserved":
		// No native POST is possible before the polling barrier. Do not send
		// an expired intent after a long outage or start an unprotected job.
		if j.Deadline.IsZero() || !time.Now().Before(j.Deadline) {
			j.Body = nil
			return v.unconfirmed(ctx, j, "missing_native_id")
		}
		return v.dispatch(ctx, j)
	case "timing_out":
		return v.closeUnconfirmed(ctx, j)
	case "unconfirmed", "polling":
		return v.poll(ctx, j)
	case "settling":
		return v.settle(ctx, j)
	default:
		return nil
	}
}

func (v *NativeVideo) dispatch(ctx context.Context, j *videoJob) error {
	req, err := v.nativeRequest(ctx, "POST", "/v1/videos", j.Body)
	if err != nil {
		return err
	}
	if !confirmProDispatch(ctx, v.client, j.Hold, j.ID) {
		return errProEvidence
	}
	// From this write onward recovery only polls. Even a timeout or a crash
	// between the native insert and its HTTP response cannot cause a second POST.
	j.Phase, j.Status, j.Body = "polling", "in_progress", nil
	if err = v.save(ctx, j, videoPollInterval); err != nil {
		return err
	}
	// Finish storing the native acknowledgement during an orderly shutdown.
	ackCtx := context.WithoutCancel(ctx)
	resp, err := v.client.upstreamClient.Do(req.WithContext(ackCtx))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	// Store the HTTP outcome and server-issued correlation before reading the body. If
	// the body is lost, the exact token-scoped submit log can recover task_id.
	requestID := resp.Header.Get(common.RequestIdKey)
	if len(resp.Header.Values(common.RequestIdKey)) == 1 && nativeIDPattern.MatchString(requestID) {
		j.NativeRequestID = requestID
	}
	j.SubmitHTTPStatus = resp.StatusCode
	if err = v.save(ackCtx, j, 0); err != nil {
		return err
	}
	if j.submitRejected() {
		return nil // A correlated debit, if present, still takes precedence.
	}
	var ack struct {
		ID, Object, Model string
		TaskID            string `json:"task_id"`
	}
	if err = videoJSON(resp, 128<<10, &ack); err != nil {
		return err
	}
	if ack.Object != "video" || !videoTaskID.MatchString(ack.ID) || (ack.Model != "" && ack.Model != j.Meter.ModelID) ||
		(ack.TaskID != "" && ack.TaskID != ack.ID) {
		return errProEvidence
	}
	j.NativeID = ack.ID
	return v.save(ackCtx, j, 0)
}

type videoReceipt struct {
	Data           json.RawMessage
	ID             int64
	TaskID         string `json:"task_id"`
	UserID         int64  `json:"user_id"`
	Status, Action string
	Quota          *int64
	Finished       int64 `json:"finish_time"`
	Properties     struct {
		Model string `json:"origin_model_name"`
	}
}

func (j *videoJob) submitRejected() bool {
	return j.SubmitHTTPStatus != 0 && (j.SubmitHTTPStatus < 200 || j.SubmitHTTPStatus >= 300)
}

func (v *NativeVideo) poll(ctx context.Context, j *videoJob) error {
	if j.Submit == nil {
		if j.NativeRequestID == "" && j.NativeID == "" {
			return v.unconfirmed(ctx, j, "missing_native_id")
		}
		lookupID := j.NativeRequestID
		if !time.Now().Before(j.Deadline) {
			lookupID = "" // refresh even a previously cached, conflicting consume record
		}
		records, err := v.client.relayUsageHistory(ctx, lookupID, false)
		if err != nil {
			return err
		}
		submit, err := videoSubmitReceipt(j, records)
		if err != nil {
			reason := "receipt_not_found"
			switch {
			case j.NativeRequestID == "":
				reason = "missing_native_id"
			case errors.Is(err, errNativeReceiptUnverifiable):
				reason = "receipt_unverifiable"
			case j.submitRejected():
				reason = "rejected_without_receipt"
			}
			return v.unconfirmed(ctx, j, reason)
		}
		j.Phase, j.Status = "polling", "in_progress"
		j.NativeID, j.NativeRequestID, j.Submit = submit.TaskID, submit.RequestID, submit
		// The bounded native log window can roll over before the task ends.
		return v.save(ctx, j, 0)
	}
	r, err := v.readTask(ctx, j)
	if errors.Is(err, errNativeReceiptAbsent) {
		return v.unconfirmed(ctx, j, "receipt_unverifiable")
	}
	if err != nil {
		return err
	}
	j.Row, j.NativeUser = r.ID, r.UserID
	switch r.Status {
	case "NOT_START", "SUBMITTED", "QUEUED", "IN_PROGRESS":
		j.Phase, j.Status = "polling", "in_progress"
		return v.save(ctx, j, videoPollInterval)
	case "SUCCESS", "FAILURE":
	default:
		return errProEvidence
	}
	if r.Finished <= 0 {
		return errProEvidence
	}
	records, err := v.client.relayUsageHistory(ctx, "", false)
	if err != nil {
		return err
	}
	proof, err := videoFinalEvidence(j, *r, records)
	if err != nil {
		// A failed task (or rejected POST with a correlated task) may have
		// only the provisional debit. Give delayed adjustments the review
		// window before the ledger records an unverifiable timeout.
		if r.Status == "FAILURE" || j.submitRejected() {
			return v.unconfirmed(ctx, j, "receipt_unverifiable")
		}
		return err
	}
	j.Proof = proof
	j.Phase, j.Quota, j.Terminal, j.Finished = "settling", *r.Quota, r.Status, r.Finished
	// Pin the exact terminal evidence before the idempotent ledger call.
	return v.save(ctx, j, 0)
}

func (v *NativeVideo) readTask(ctx context.Context, j *videoJob) (*videoReceipt, error) {
	if !videoTaskID.MatchString(j.NativeID) {
		return nil, errProEvidence
	}
	req, err := v.nativeRequest(ctx, "GET", "/v1/video/generations/"+j.NativeID, nil)
	if err != nil {
		return nil, err
	}
	resp, err := v.client.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusBadRequest {
		var failure struct{ Code string }
		if json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&failure) == nil && failure.Code == "task_not_exist" {
			return nil, errNativeReceiptAbsent
		}
	}
	var receipt struct {
		Code string
		Data videoReceipt
	}
	if err = videoJSON(resp, 4<<20, &receipt); err != nil {
		return nil, err
	}
	r := receipt.Data
	if receipt.Code != "success" || r.TaskID != j.NativeID || r.Properties.Model != j.Meter.ModelID ||
		r.ID <= 0 || r.UserID <= 0 || r.Action != "text_to_video" || (j.Row != 0 && (j.Row != r.ID || j.NativeUser != r.UserID)) {
		return nil, errProEvidence
	}
	return &r, nil
}

func (v *NativeVideo) settle(ctx context.Context, j *videoJob) error {
	amount, err := j.amount(j.Quota)
	if err != nil {
		return err
	}
	req := SettleRequest{BaseAmount: amount, ProviderCurrency: j.Currency, UpstreamRef: j.NativeID,
		OfficialAmount: gin.H{"nativeQuota": j.Quota, "baseAmountDecimal": j.UnitPrice, "currency": j.Currency, "routerRateVersion": j.Meter.RouterRateVersion},
		ActualUsage: gin.H{"qty": j.Quota, "unit": j.Meter.Unit, "modelId": j.Meter.ModelID, "routeId": j.Meter.RouteID, "videoId": j.ID,
			"nativeTaskId": j.NativeID, "nativeRequestId": j.NativeRequestID, "nativeRowId": j.Row, "nativeUserId": j.NativeUser,
			"proof": j.Proof, "nativeStatus": j.Terminal, "finishTime": j.Finished}}
	var reply struct {
		PlatformDifferenceUnits string
		Hold                    struct {
			ID, Status, SettledUnits, UpstreamRef string
			ActualUsage                           struct {
				VideoID, NativeTaskID string
				Qty                   *int64
			}
		}
	}
	if err = v.client.doInternalJSON(ctx, "POST", "/internal/billing/v1/holds/"+j.Hold+"/settle", req, &reply); err != nil {
		return err
	}
	h := reply.Hold
	if h.ID != j.Hold || h.UpstreamRef != j.NativeID || h.ActualUsage.VideoID != j.ID || h.ActualUsage.NativeTaskID != j.NativeID ||
		h.ActualUsage.Qty == nil || *h.ActualUsage.Qty != j.Quota || reply.PlatformDifferenceUnits != "0" ||
		(j.Quota == 0 && (h.Status != "released" || h.SettledUnits != "0")) ||
		(j.Quota > 0 && (h.Status != "settled" || !positiveUnits.MatchString(h.SettledUnits))) {
		return errProEvidence
	}
	j.SettledUnits, j.Phase, j.Status = h.SettledUnits, "done", "completed"
	if j.Terminal == "FAILURE" {
		j.Status = "failed"
	}
	return v.save(ctx, j, -1)
}

// Keep looking for a correlated submit until the ledger deadline. An absent
// acknowledgement is never permission to repeat the native POST.
func (v *NativeVideo) unconfirmed(ctx context.Context, j *videoJob, reason string) error {
	j.Phase, j.Status = "unconfirmed", "unknown"
	deadline := j.Deadline
	if reason == "receipt_not_found" || reason == "receipt_unverifiable" || (reason == "missing_native_id" && j.NativeID != "") {
		deadline = deadline.Add(24 * time.Hour)
	}
	if delay := time.Until(deadline); delay > 0 {
		if j.NativeRequestID != "" || j.NativeID != "" {
			delay = min(delay, videoPollInterval)
		}
		return v.save(ctx, j, delay)
	}
	// If the acknowledgement contained a task ID, a missing log alone cannot
	// close a running task. Only a correlated terminal row or rc52's explicit
	// task_not_exist can corroborate a write-off.
	if j.NativeID != "" && j.Submit == nil {
		r, err := v.readTask(ctx, j)
		if err != nil && !errors.Is(err, errNativeReceiptAbsent) {
			return err
		}
		if r != nil && ((r.Status != "SUCCESS" && r.Status != "FAILURE") || r.Finished <= 0) {
			return v.save(ctx, j, videoPollInterval)
		}
	}
	// Persist the exact timeout request before sending it. If its reply is
	// lost, recovery must replay that decision against the same hold.
	j.Phase, j.TimeoutReason = "timing_out", reason
	return v.save(ctx, j, 0)
}

func (v *NativeVideo) closeUnconfirmed(ctx context.Context, j *videoJob) error {
	if j.Deadline.IsZero() {
		// Older spools used ordinary holds. Their original sweep owns expiry.
		// Only a fully released, matching reservation can close this job.
		var ledger struct {
			Hold struct {
				HoldRecord
				RequestID string
			}
		}
		if err := v.client.doInternalJSON(ctx, http.MethodGet, "/internal/billing/v1/holds/"+j.Hold, nil, &ledger); err != nil {
			return err
		}
		h := ledger.Hold
		if h.ID != j.Hold || h.RequestID != j.LedgerRequest || (h.UpstreamRef != "" && h.UpstreamRef != j.ID) ||
			h.Status != "released" || h.SettledUnits != "0" || h.ReleasedUnits != h.AuthorizedUnits || !positiveUnits.MatchString(h.AuthorizedUnits) {
			// A late legacy receipt can still be found while its hold is open.
			j.Phase, j.TimeoutReason = "unconfirmed", ""
			return v.save(ctx, j, time.Minute)
		}
	} else if err := v.client.timeoutNativeReceipt(ctx, j.Hold, j.ID, j.NativeRequestID, j.TimeoutReason); err != nil {
		var httpErr *HTTPError
		var body struct{ Error string }
		if errors.As(err, &httpErr) && httpErr.Status == http.StatusConflict &&
			json.Unmarshal(httpErr.Body, &body) == nil && body.Error == "receipt_timeout_unavailable" {
			// The ledger owns its clock. Resume receipt checks if it positively
			// refused release; an ambiguous transport failure must instead replay.
			j.Phase, j.TimeoutReason = "unconfirmed", ""
			return v.save(ctx, j, time.Minute)
		}
		return err
	}
	j.Phase, j.Status, j.SettledUnits, j.Finished = "done", "failed", "0", time.Now().Unix()
	return v.save(ctx, j, -1)
}
