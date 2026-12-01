package unihub

import (
	"encoding/base64"
	"encoding/json"
	"math"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/pkg/billingexpr"
)

// Persist the submit receipt before rc52's bounded recent-log window advances.
// Never persist the unrelated records returned for the shared relay token.
type videoSubmitEvidence struct {
	RequestID string
	TaskID    string
	Quota     int64
	Expr      string
	Group     float64
	Facts     map[string]any
}

type videoLogOther struct {
	Task   bool           `json:"is_task"`
	TaskID string         `json:"task_id"`
	Path   string         `json:"request_path"`
	Mode   string         `json:"billing_mode"`
	Expr   string         `json:"expr_b64"`
	Group  *float64       `json:"group_ratio"`
	Facts  map[string]any `json:"usage_facts"`
	Pre    *int64         `json:"pre_consumed_quota"`
	Actual *int64         `json:"actual_quota"`
	Reason string         `json:"reason"`
}

func videoSubmitReceipt(j *videoJob, records []nativeReceipt) (*videoSubmitEvidence, error) {
	var submit *videoSubmitEvidence
	for _, r := range records {
		if r.Type != 2 || (j.NativeRequestID != "" && r.RequestID != j.NativeRequestID) {
			continue
		}
		var m videoLogOther
		decoded := json.Unmarshal([]byte(r.Other), &m) == nil
		if j.NativeRequestID == "" && (!decoded || j.NativeID == "" || m.TaskID != j.NativeID || m.Path != "/v1/videos") {
			continue
		}
		if submit != nil || r.Model != j.Meter.ModelID || r.Quota == nil || *r.Quota < 0 || *r.Quota > j.MaxQuota ||
			!decoded || !nativeIDPattern.MatchString(r.RequestID) || !m.Task || m.Path != "/v1/videos" || !videoTaskID.MatchString(m.TaskID) ||
			(j.NativeID != "" && m.TaskID != j.NativeID) || m.Mode != "tiered_expr" || m.Group == nil || *m.Group < 0 || (*m.Group == 0 && *r.Quota != 0) || m.Pre != nil || m.Actual != nil {
			return nil, errNativeReceiptUnverifiable
		}
		expr, err := base64.StdEncoding.DecodeString(m.Expr)
		if err != nil || len(expr) == 0 || len(expr) > 4096 || len(m.Facts) == 0 {
			return nil, errNativeReceiptUnverifiable
		}
		submit = &videoSubmitEvidence{RequestID: r.RequestID, TaskID: m.TaskID, Quota: *r.Quota, Expr: string(expr), Group: *m.Group, Facts: m.Facts}
	}
	if submit == nil {
		return nil, errNativeReceiptAbsent
	}
	return submit, nil
}

// Task status and quota are written in separate native operations. Check a
// post-accounting log or prove the exact no-delta amount from the frozen
// native submission. Absence of an adjustment log carries no price evidence.
func videoFinalEvidence(j *videoJob, r videoReceipt, records []nativeReceipt) (string, error) {
	if j.Submit == nil || r.TaskID != j.Submit.TaskID || r.Quota == nil || *r.Quota < 0 || *r.Quota > j.MaxQuota {
		return "", errProEvidence
	}
	initial, actual := j.Submit.Quota, *r.Quota
	proof := ""
	for _, log := range records {
		if log.Type != 2 && log.Type != 6 {
			continue
		}
		var m videoLogOther
		if json.Unmarshal([]byte(log.Other), &m) != nil || m.TaskID != r.TaskID {
			continue
		}
		if log.Type == 2 && log.RequestID == j.NativeRequestID && m.Path == "/v1/videos" {
			continue
		}
		if !m.Task || log.Model != j.Meter.ModelID || log.Quota == nil || *log.Quota < 0 || proof != "" || m.Path != "" {
			return "", errProEvidence
		}
		switch {
		case m.Pre != nil && m.Actual != nil && *m.Pre == initial && *m.Actual == actual:
			if (actual > initial && log.Type == 2 && *log.Quota == actual-initial) ||
				(actual < initial && log.Type == 6 && *log.Quota == initial-actual) {
				proof = "native_task_adjustment"
			}
		case r.Status == "FAILURE" && actual == 0 && log.Type == 6 && m.Reason != "" && m.Actual == nil && m.Pre == nil && *log.Quota == initial:
			proof = "native_task_refund"
		}
		if proof == "" {
			return "", errProEvidence
		}
	}
	if proof != "" {
		return proof, nil
	}
	if actual != initial {
		return "", errProEvidence
	}
	if r.Status == "FAILURE" && actual == 0 {
		return "zero_native_reservation", nil
	}
	if r.Status != "SUCCESS" || !videoNoDelta(j.Meter.ModelID, j.Submit, r.Data) {
		return "", errProEvidence
	}
	return "native_final_facts_no_delta", nil
}

// The source expression, group and initial integer quota are taken from the
// exact native consume record. Equal expression outputs under rc52's frozen
// group and quota conversion imply the same final rounded integer, including
// when the site's quota-per-unit setting has since changed.
func videoNoDelta(model string, submit *videoSubmitEvidence, raw json.RawMessage) bool {
	var body struct {
		Status     string
		Resolution string
		Content    struct{ Resolution string }
		Output     struct {
			Status     string `json:"task_status"`
			Resolution string
		}
		Usage struct {
			Input      *float64 `json:"input_video_duration"`
			Output     *float64 `json:"output_video_duration"`
			Duration   *float64
			Served     string `json:"served_model"`
			SR         json.RawMessage
			Completion *int64 `json:"completion_tokens"`
			Total      *int64 `json:"total_tokens"`
		}
	}
	if json.Unmarshal(raw, &body) != nil || submit.Group < 0 {
		return false
	}
	schema := map[string]nativeUsageField{}
	final := map[string]any{}
	switch model {
	case "wan3.0-video", "wan3.0-video-prime":
		out := body.Usage.Output
		if out == nil {
			out = body.Usage.Duration
		}
		if body.Output.Status != "SUCCEEDED" || body.Usage.Input == nil || *body.Usage.Input != 0 || out == nil || *out <= 0 {
			return false
		}
		final["seconds"] = *out
		schema["seconds"] = nativeUsageField{Type: "number", Unit: "second"}
		var res string
		if sr := body.Usage.SR; len(sr) > 0 && string(sr) != "null" {
			if sr[0] == '"' {
				if json.Unmarshal(sr, &res) != nil {
					return false
				}
			} else {
				var pixels int
				if json.Unmarshal(sr, &pixels) != nil || (pixels != 480 && pixels != 720 && pixels != 1080) {
					return false
				}
				res = strconv.Itoa(pixels)
			}
		}
		if res == "" {
			res = body.Output.Resolution
		}
		// rc52 overlays completion usage onto its frozen submit facts.
		// A missing resolution leaves the explicitly dispatched tier intact.
		if res == "" {
			res, _ = submit.Facts["resolution"].(string)
		}
		res = strings.TrimSuffix(strings.ToUpper(strings.TrimSpace(res)), "P") + "P"
		if res == "480P" || res == "720P" || res == "1080P" {
			final["resolution"] = res
			schema["resolution"] = nativeUsageField{Enum: []string{"480P", "720P", "1080P"}}
		}
		if model == "wan3.0-video-prime" && (body.Usage.Served == "wan3.0-video" || body.Usage.Served == model) {
			final["served_model"] = body.Usage.Served
			schema["served_model"] = nativeUsageField{Enum: []string{"wan3.0-video", "wan3.0-video-prime"}}
		}
	case "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115":
		tokens := body.Usage.Completion
		if tokens == nil || *tokens <= 0 {
			tokens = body.Usage.Total
		}
		if body.Status != "succeeded" || tokens == nil || *tokens <= 0 || *tokens > 1<<53-1 || submit.Facts["video_input"] != "none" {
			return false
		}
		final["tokens"], final["video_input"] = float64(*tokens), "none"
		schema["tokens"] = nativeUsageField{Type: "number", Unit: "token"}
		schema["video_input"] = nativeUsageField{Enum: []string{"video", "none"}}
		res := body.Content.Resolution
		if res == "" {
			res = body.Resolution
		}
		if res == "" {
			res, _ = submit.Facts["resolution"].(string)
		}
		res = strings.ToLower(strings.TrimSpace(res))
		if res == "480p" || res == "720p" || (res == "1080p" && model == "doubao-seedance-2-5-260628") {
			final["resolution"] = res
			schema["resolution"] = nativeUsageField{Enum: []string{"480p", "720p", "1080p"}}
		}
	default:
		return false
	}
	// Use the native tariff parser's deterministic video subset; an omitted
	// provider-selected tier (such as the served Prime model) stays unproven.
	row := nativePriceRow{Model: model, Expr: submit.Expr, Schema: schema}
	if len(row.upperRates("video_generation")) == 0 {
		return false
	}
	eval := func(facts map[string]any) (float64, bool) {
		cost, _, err := billingexpr.RunExprWithRequest(submit.Expr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
		return cost, err == nil && cost >= 0 && !math.IsNaN(cost) && !math.IsInf(cost, 0)
	}
	initial, iOK := eval(submit.Facts)
	actual, fOK := eval(final)
	return iOK && fOK && initial == actual
}
