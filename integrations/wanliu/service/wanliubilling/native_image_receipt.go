package unihub

import (
	"context"
	"encoding/json"
)

// imageReceiptQuota receives the unique consume record already matched to the
// native request ID and model by nativeReceipt.
func (c *Client) imageReceiptQuota(ctx context.Context, receipt nativeReceipt) (int64, error) {
	var meta *struct {
		IsTask          bool   `json:"is_task"`
		TaskID          string `json:"task_id"`
		Sync            bool   `json:"task_sync"`
		ResultDiscarded bool   `json:"result_discarded"`
		RequestPath     string `json:"request_path"`
	}
	if json.Unmarshal([]byte(receipt.Other), &meta) != nil || meta == nil {
		return 0, errNativeReceiptUnverifiable
	}
	if !meta.IsTask {
		if meta.TaskID != "" || meta.Sync || meta.ResultDiscarded {
			return 0, errNativeReceiptUnverifiable
		}
		return *receipt.Quota, nil
	}
	if !nativeIDPattern.MatchString(meta.TaskID) || meta.TaskID == "." || meta.TaskID == ".." {
		return 0, errNativeReceiptUnverifiable
	}
	if meta.ResultDiscarded {
		if !meta.Sync || meta.RequestPath != "/v1/images/generations" {
			return 0, errNativeReceiptUnverifiable
		}
		// rc.52 sets result_discarded only for an immediate terminal task.
		// Submit settles its final quota (zero for failure) before writing
		// this consume record. The task retrieval API hides discarded tasks.
		return *receipt.Quota, nil
	}

	// task_sync also covers an async provider task polled inside an Images
	// request. Its submit receipt can precede the final quota adjustment.
	return c.inlineTaskQuota(ctx, meta.TaskID, receipt.Model)
}
