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

const videoPollInterval = 10 * time.Second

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
	case "reserved":
		return v.dispatch(ctx, j)
	case "polling":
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
	// Store rc52's server-generated request ID before reading the body. If
	// the body is lost, the exact token-scoped submit log can recover task_id.
	requestID := resp.Header.Get(common.RequestIdKey)
	if len(resp.Header.Values(common.RequestIdKey)) == 1 && nativeIDPattern.MatchString(requestID) {
		j.NativeRequestID = requestID
		if err = v.save(ackCtx, j, 0); err != nil {
			return err
		}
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

func (v *NativeVideo) poll(ctx context.Context, j *videoJob) error {
	if j.Submit == nil {
		if j.NativeRequestID == "" && j.NativeID == "" {
			// No receipt can distinguish this submit from another customer's
			// job. Preserve the committed hold for operator reconciliation.
			j.Phase, j.Status = "unconfirmed", "unknown"
			return v.save(ctx, j, -1)
		}
		records, err := v.client.relayUsageHistory(ctx, j.NativeRequestID, false)
		if err != nil {
			return err
		}
		submit, err := videoSubmitReceipt(j, records)
		if err != nil {
			return err
		}
		j.NativeID, j.NativeRequestID, j.Submit = submit.TaskID, submit.RequestID, submit
		// The bounded native log window can roll over before the task ends.
		return v.save(ctx, j, 0)
	}
	if !videoTaskID.MatchString(j.NativeID) {
		return errProEvidence
	}
	req, err := v.nativeRequest(ctx, "GET", "/v1/video/generations/"+j.NativeID, nil)
	if err != nil {
		return err
	}
	resp, err := v.client.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var receipt struct {
		Code string
		Data videoReceipt
	}
	if err = videoJSON(resp, 4<<20, &receipt); err != nil {
		return err
	}
	r := receipt.Data
	if receipt.Code != "success" || r.TaskID != j.NativeID || r.Properties.Model != j.Meter.ModelID ||
		r.ID <= 0 || r.UserID <= 0 || r.Action != "text_to_video" || (j.Row != 0 && (j.Row != r.ID || j.NativeUser != r.UserID)) {
		return errProEvidence
	}
	j.Row, j.NativeUser = r.ID, r.UserID
	switch r.Status {
	case "NOT_START", "SUBMITTED", "QUEUED", "IN_PROGRESS":
		j.Phase = "polling"
		return v.save(ctx, j, videoPollInterval)
	case "SUCCESS", "FAILURE":
	default:
		return errProEvidence
	}
	if r.Quota == nil || *r.Quota < 0 || *r.Quota > j.MaxQuota || r.Finished <= 0 {
		return errProEvidence
	}
	quota := *r.Quota
	records, err := v.client.relayUsageHistory(ctx, "", false)
	if err != nil {
		return err
	}
	proof, err := videoFinalEvidence(j, r, records)
	if err != nil {
		return err
	}
	j.Proof = proof
	j.Phase, j.Quota, j.Terminal, j.Finished = "settling", quota, r.Status, r.Finished
	// Pin the exact terminal evidence before the idempotent ledger call.
	return v.save(ctx, j, 0)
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
