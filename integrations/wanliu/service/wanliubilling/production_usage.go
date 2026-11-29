package unihub

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"

	"github.com/QuantumNous/new-api/common"
)

var errNativeUsage = errors.New("missing or inconsistent native usage")

type nativeUsageEvidence struct {
	qty int64
	raw map[string]any
}

type nativeUsageFields struct {
	Prompt     *int64 `json:"prompt_tokens"`
	Completion *int64 `json:"completion_tokens"`
	Input      *int64 `json:"input_tokens"`
	Output     *int64 `json:"output_tokens"`
	Total      *int64 `json:"total_tokens"`
	Image      *int64 `json:"image_tokens"`
	Generated  *int64 `json:"generated_images"`
	Pages      *int64 `json:"pages"`
	Estimated  bool   `json:"estimated"`
	Billing    struct {
		Estimated bool `json:"estimated"`
	} `json:"billing_usage"`
	PromptDetails *nativeTokenDetails `json:"prompt_tokens_details"`
	InputDetails  *nativeTokenDetails `json:"input_tokens_details"`
}

type nativeTokenDetails struct {
	Text  *int64 `json:"text_tokens"`
	Audio *int64 `json:"audio_tokens"`
	Image *int64 `json:"image_tokens"`
}

func parseNativeUsage(operation, modelID, nativeID string, payload []byte) (nativeUsageEvidence, error) {
	var response struct {
		Model     string            `json:"model"`
		RequestID string            `json:"request_id"`
		Code      string            `json:"code"`
		Error     json.RawMessage   `json:"error"`
		Data      []json.RawMessage `json:"data"`
		Pages     json.RawMessage   `json:"pages"`
		Usage     json.RawMessage   `json:"usage"`
	}
	if common.Unmarshal(payload, &response) != nil || response.Code != "" ||
		!nativeModelMatches(operation, modelID, response.Model) ||
		response.RequestID != "" && response.RequestID != nativeID ||
		len(response.Error) > 0 && !bytes.Equal(bytes.TrimSpace(response.Error), []byte("null")) {
		return nativeUsageEvidence{}, errNativeUsage
	}
	hasUsage := len(response.Usage) > 0 && !bytes.Equal(bytes.TrimSpace(response.Usage), []byte("null"))
	if !hasUsage && operation != "image_generation" {
		return nativeUsageEvidence{}, errNativeUsage
	}
	var usage nativeUsageFields
	var raw map[string]any
	if hasUsage {
		if common.Unmarshal(response.Usage, &usage) != nil || common.Unmarshal(response.Usage, &raw) != nil ||
			usage.Estimated || usage.Billing.Estimated || negativeNativeUsage(usage) {
			return nativeUsageEvidence{}, errNativeUsage
		}
	}
	qty, err := reconcileNativeQuantity(operation, response.Data, response.Pages, usage)
	if err != nil {
		return nativeUsageEvidence{}, err
	}
	if !hasUsage {
		raw = map[string]any{"delivered_images": qty}
	}
	return nativeUsageEvidence{qty: qty, raw: raw}, nil
}

func nativeModelMatches(operation, expected, actual string) bool {
	if actual == "" || actual == expected {
		return true
	}
	if operation == "image_generation" && expected == "seedream-4.0" {
		return actual == "doubao-seedream-4-0-250828" || actual == "seedream-4-0-250828"
	}
	return false
}

func negativeNativeUsage(usage nativeUsageFields) bool {
	for _, value := range []*int64{usage.Prompt, usage.Completion, usage.Input, usage.Output, usage.Total, usage.Image, usage.Generated, usage.Pages} {
		if value != nil && *value < 0 {
			return true
		}
	}
	return false
}

func reconcileNativeQuantity(operation string, data []json.RawMessage, rawPages json.RawMessage, usage nativeUsageFields) (int64, error) {
	switch operation {
	case "embedding":
		if usage.Prompt == nil || *usage.Prompt <= 0 || usage.Total == nil || *usage.Total != *usage.Prompt ||
			!zeroOrEqual(usage.Completion, 0) || !zeroOrEqual(usage.Output, 0) ||
			!zeroOrEqual(usage.Input, *usage.Prompt) {
			return 0, errNativeUsage
		}
		return *usage.Prompt, nil
	case "rerank":
		if usage.Total == nil || *usage.Total <= 0 || !zeroOrEqual(usage.Prompt, *usage.Total) ||
			!zeroOrEqual(usage.Input, *usage.Total) || !zeroOrEqual(usage.Completion, 0) || !zeroOrEqual(usage.Output, 0) {
			return 0, errNativeUsage
		}
		return *usage.Total, nil
	case "image_generation":
		return reconcileDeliveredImages(data, usage.Generated)
	case "multimodal_embedding":
		return reconcileMultimodalQuantity(usage)
	case "ocr_parse":
		if usage.Pages == nil || *usage.Pages <= 0 || !reconcilePageCount(rawPages, *usage.Pages) {
			return 0, errNativeUsage
		}
		return *usage.Pages, nil
	default:
		return 0, errNativeUsage
	}
}

func reconcileDeliveredImages(data []json.RawMessage, reported *int64) (int64, error) {
	if len(data) == 0 {
		return 0, errNativeUsage
	}
	seen := make(map[string]struct{}, len(data)*2)
	for _, raw := range data {
		var item struct {
			URL string `json:"url"`
			B64 string `json:"b64_json"`
		}
		if common.Unmarshal(raw, &item) != nil || item.URL == "" && item.B64 == "" {
			return 0, errNativeUsage
		}
		identities := make([]string, 0, 2)
		if item.URL != "" {
			parsed, err := url.Parse(item.URL)
			if err != nil || !parsed.IsAbs() || parsed.Host == "" || parsed.User != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") {
				return 0, errNativeUsage
			}
			identities = append(identities, "url:"+item.URL)
		}
		if item.B64 != "" {
			decoded, err := base64.StdEncoding.Strict().DecodeString(item.B64)
			if err != nil || len(decoded) == 0 {
				return 0, errNativeUsage
			}
			identities = append(identities, "b64:"+item.B64)
		}
		for _, identity := range identities {
			if _, duplicate := seen[identity]; duplicate {
				return 0, errNativeUsage
			}
			seen[identity] = struct{}{}
		}
	}
	quantity := int64(len(data))
	if reported != nil && *reported != quantity {
		return 0, errNativeUsage
	}
	return quantity, nil
}

func zeroOrEqual(actual *int64, expected int64) bool {
	return actual == nil || *actual == 0 || *actual == expected
}

func reconcileMultimodalQuantity(usage nativeUsageFields) (int64, error) {
	if usage.Total == nil {
		return 0, errNativeUsage
	}
	if usage.Prompt != nil && *usage.Prompt > 0 {
		qty := *usage.Prompt
		if *usage.Total != qty || !zeroOrEqual(usage.Completion, 0) || !zeroOrEqual(usage.Output, 0) ||
			!detailsMatch(usage.PromptDetails, qty) {
			return 0, errNativeUsage
		}
		if usage.Input != nil && *usage.Input > 0 || usage.Image != nil && *usage.Image > 0 {
			if usage.Input == nil {
				return 0, errNativeUsage
			}
			nativeQty := *usage.Input
			if usage.Image != nil {
				nativeQty += *usage.Image
			}
			if nativeQty != qty {
				return 0, errNativeUsage
			}
		}
		return qty, nil
	}
	if usage.Input == nil || *usage.Input <= 0 {
		return 0, errNativeUsage
	}
	qty := *usage.Input
	if usage.Image != nil {
		qty += *usage.Image
	}
	output := int64(0)
	if usage.Output != nil {
		output = *usage.Output
	}
	if qty <= 0 || *usage.Total != qty+output || !detailsMatch(usage.InputDetails, *usage.Input) {
		return 0, errNativeUsage
	}
	return qty, nil
}

func detailsMatch(details *nativeTokenDetails, total int64) bool {
	if details == nil {
		return true
	}
	var sum int64
	var reported bool
	for _, value := range []*int64{details.Text, details.Audio, details.Image} {
		if value == nil {
			continue
		}
		if *value < 0 {
			return false
		}
		sum += *value
		reported = reported || *value > 0
	}
	return !reported || sum == total
}

func reconcilePageCount(raw json.RawMessage, expected int64) bool {
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return true
	}
	var count int64
	if common.Unmarshal(raw, &count) == nil {
		return count == expected
	}
	var pages []json.RawMessage
	return common.Unmarshal(raw, &pages) == nil && int64(len(pages)) == expected
}
