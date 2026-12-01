package unihub

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"sync"
	"time"
)

const (
	nativeReceiptGrace   = 15 * time.Second
	nativeAttemptTimeout = time.Minute
	nativeClaimDuration  = nativeAttemptTimeout + 30*time.Second
)

// NativeReconciler owns the bridge's local journal. Install it at startup,
// before serving requests. Each worker makes at most one remote call sequence
// at a time, with SQLite leases covering overlapping bridge processes.
type NativeReconciler struct {
	db         *sql.DB
	client     *Client
	cancel     context.CancelFunc
	stopped    chan struct{}
	closeErr   error    // read only after stopped is closed
	foreground sync.Map // hold ID -> foregroundReceipt, for this process only
}

type foregroundReceipt struct {
	done     <-chan struct{}
	deadline time.Time
}

// Only dispatch identifiers and the original tariff go on disk. In particular,
// neither the request context nor the body is needed to replay settlement.
type nativeDispatchRecord struct {
	DispatchRef string     `json:"dispatchRef"`
	NativeID    string     `json:"nativeId"`
	Meter       routeMeter `json:"meter"`
	Currency    string     `json:"currency"`
	Rejected    bool       `json:"rejected,omitempty"`
}

func StartNativeReconciler(ctx context.Context, client *Client, dir string) (*NativeReconciler, error) {
	if client == nil {
		return nil, errors.New("native receipt journal requires a client")
	}
	db, err := openNativeJournal(ctx, dir)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(ctx)
	r := &NativeReconciler{db: db, client: client, cancel: cancel, stopped: make(chan struct{})}
	client.reconciler = r
	go r.run(ctx)
	return r, nil
}

// Track must complete after the native response headers and before reading
// the body. A caller disconnect must not cancel this local durability boundary.
func (r *NativeReconciler) Track(ctx context.Context, id, ref, nativeID string, meter routeMeter, currency string) error {
	return r.track(ctx, id, nativeDispatchRecord{DispatchRef: ref, NativeID: nativeID, Meter: meter, Currency: currency})
}

func (r *NativeReconciler) track(ctx context.Context, id string, record nativeDispatchRecord) error {
	ref, nativeID, meter, currency := record.DispatchRef, record.NativeID, record.Meter, record.Currency
	if !nativeIDPattern.MatchString(id) || id == "." || id == ".." || !nativeIDPattern.MatchString(ref) ||
		!nativeIDPattern.MatchString(nativeID) || currency == "" || meter.ModelID == "" || meter.RouteID == "" ||
		meter.RouterRateVersion == "" || meter.MeterVersion != nativeQuotaMeter || meter.BaseAmountDecimal == "" ||
		meter.Unit == "" || (meter.Operation != "chat" && meter.Operation != "image_generation") {
		return errors.New("incomplete native receipt dispatch")
	}
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	if err := r.insertDispatch(writeCtx, id, record, nativeReceiptGrace); err != nil {
		return err
	}
	// A long stream may still be reading its body when the initial grace
	// expires. Keep only its cancellation signal and bounded deadline in RAM.
	// A restarted bridge can process the row without waiting for the old stream.
	if deadline, ok := ctx.Deadline(); ok && ctx.Err() == nil {
		// The synchronous native handler itself has a four-minute deadline.
		if limit := time.Now().Add(4 * time.Minute); deadline.After(limit) {
			deadline = limit
		}
		guard := foregroundReceipt{ctx.Done(), deadline}
		if _, loaded := r.foreground.LoadOrStore(id, guard); !loaded {
			// Another bridge can acknowledge this row during a rolling restart.
			context.AfterFunc(ctx, func() { r.foreground.CompareAndDelete(id, guard) })
		}
	}
	return nil
}

// Done acknowledges an exact, verified settlement. Calling it again is safe.
func (r *NativeReconciler) Done(ctx context.Context, id string) error {
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	_, err := r.db.ExecContext(writeCtx, "DELETE FROM native_receipts WHERE hold_id = ?", id)
	if err == nil {
		r.foreground.Delete(id)
	}
	return err
}

func (r *NativeReconciler) Close() error {
	r.cancel()
	<-r.stopped
	return r.closeErr
}

func (r *NativeReconciler) run(ctx context.Context) {
	defer func() {
		r.closeErr = r.db.Close()
		close(r.stopped)
	}()
	for ctx.Err() == nil {
		worked, err := r.reconcileOne(ctx, time.Now())
		if err == nil && worked {
			continue // Drain due work before polling again.
		}
		if err != nil && ctx.Err() == nil {
			log.Printf("UniHub native receipt journal: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
	}
}

func (r *NativeReconciler) handlingResponse(id string, now time.Time) bool {
	value, ok := r.foreground.Load(id)
	if !ok {
		return false
	}
	guard := value.(foregroundReceipt)
	if now.Before(guard.deadline) {
		select {
		case <-guard.done:
		default:
			return true
		}
	}
	r.foreground.CompareAndDelete(id, guard)
	return false
}

func (r *NativeReconciler) reconcileOne(ctx context.Context, now time.Time) (bool, error) {
	var id string
	var raw []byte
	var failures int
	lease := now.Add(nativeClaimDuration).UnixMilli()
	err := r.db.QueryRowContext(ctx, `
		UPDATE native_receipts SET due_ms = ?
		WHERE hold_id = (SELECT hold_id FROM native_receipts
			WHERE due_ms <= ? ORDER BY due_ms, hold_id LIMIT 1)
		RETURNING hold_id, dispatch, failures`, lease, now.UnixMilli()).Scan(&id, &raw, &failures)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}

	delay := nativeReceiptGrace
	if !r.handlingResponse(id, now) {
		var dispatch nativeDispatchRecord
		err = json.Unmarshal(raw, &dispatch)
		if err == nil {
			attemptCtx, cancel := context.WithTimeout(ctx, nativeAttemptTimeout)
			err = r.recoverDispatch(attemptCtx, id, dispatch)
			cancel()
		}
		if err == nil {
			_, err = r.db.ExecContext(ctx, `DELETE FROM native_receipts
				WHERE hold_id = ? AND due_ms = ? AND dispatch = ?`, id, lease, raw)
			return true, err
		}
		// Errors from the remote can include response bodies. Log only the
		// local hold ID. Keep retrying at a capped interval without an expiry.
		delay = min(5*time.Second<<min(failures, 6), 5*time.Minute)
		if r.client.cfg.NativeUsageToken == "" {
			delay = max(delay, r.client.receiptDelay())
		}
		failures++
		if ctx.Err() == nil && (failures == 1 || failures%10 == 0) {
			log.Printf("UniHub native settlement pending hold=%s attempts=%d retry_in=%s", id, failures, delay)
		}
	}
	_, err = r.db.ExecContext(ctx, `UPDATE native_receipts SET due_ms = ?, failures = ?
		WHERE hold_id = ? AND due_ms = ? AND dispatch = ?`,
		time.Now().Add(delay).UnixMilli(), failures, id, lease, raw)
	return true, err
}

// A missing or unusable receipt is eligible for an audited write-off only
// after the ledger deadline. Outages and unfinished tasks stay collectible.
func (r *NativeReconciler) recoverDispatch(ctx context.Context, id string, dispatch nativeDispatchRecord) error {
	reason := "missing_native_id"
	if dispatch.NativeID != "" {
		_, err := r.client.settleNativeDebit(ctx, id, dispatch.DispatchRef, dispatch.NativeID, dispatch.Meter, dispatch.Currency)
		switch {
		case errors.Is(err, errNativeReceiptAbsent):
			reason = "receipt_not_found"
			if dispatch.Rejected {
				reason = "rejected_without_receipt"
			}
		case errors.Is(err, errNativeReceiptUnverifiable):
			reason = "receipt_unverifiable"
		default:
			return err
		}
	}
	return r.client.timeoutNativeReceipt(ctx, id, dispatch.DispatchRef, dispatch.NativeID, reason)
}

func (c *Client) timeoutNativeReceipt(ctx context.Context, id, ref, requestID, reason string) error {
	var result struct{ HoldID, Status string }
	err := c.doInternalJSON(ctx, "POST", "/internal/billing/v1/holds/"+id+"/native-receipt-timeout",
		map[string]string{"reason": reason, "dispatchRef": ref, "nativeRequestId": requestID}, &result)
	if err != nil {
		return err
	}
	if result.HoldID != id || result.Status != "released" {
		return errProEvidence
	}
	return nil
}
