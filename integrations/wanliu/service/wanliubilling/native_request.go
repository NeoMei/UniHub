package unihub

import (
	"encoding/json"
	"math"
	"strings"
	"unicode/utf8"
)

// estimateTextTokenBound returns a conservative BPE token upper bound for text.
// It is substantially tighter than 1 byte = 1 token on English/JSON/CJK agent
// payloads while staying safely above actual token counts (including long digit
// runs and adversarial punctuation).
func estimateTextTokenBound(raw []byte) int64 {
	if len(raw) == 0 {
		return 0
	}
	var count float64
	i := 0
	n := len(raw)
	for i < n {
		b := raw[i]
		if b < utf8.RuneSelf {
			if (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') {
				j := i + 1
				for j < n && ((raw[j] >= 'a' && raw[j] <= 'z') || (raw[j] >= 'A' && raw[j] <= 'Z')) {
					j++
				}
				length := float64(j - i)
				if length/3.8 > 1.0 {
					count += length / 3.8
				} else {
					count += 1.0
				}
				i = j
				continue
			}
			if b >= '0' && b <= '9' {
				j := i + 1
				for j < n && raw[j] >= '0' && raw[j] <= '9' {
					j++
				}
				length := float64(j - i)
				if length/2.5 > 1.0 {
					count += length / 2.5
				} else {
					count += 1.0
				}
				i = j
				continue
			}
			switch b {
			case '\n':
				count += 0.5
			case ' ', '\t', '\r':
				count += 0.05
			default:
				count += 0.65
			}
			i++
			continue
		}
		r, size := utf8.DecodeRune(raw[i:])
		if (r >= 0x4E00 && r <= 0x9FFF) || (r >= 0x3400 && r <= 0x4DBF) || (r >= 0x3040 && r <= 0x30FF) || (r >= 0xAC00 && r <= 0xD7A3) {
			count += 1.15
		} else {
			count += 1.8
		}
		i += size
	}
	est := int64(math.Ceil(count * 1.15))
	if est < 1 {
		est = 1
	}
	if est > int64(len(raw)) {
		return int64(len(raw))
	}
	return est
}

// New routes reserve against the native tariff. Bound only the payload that
// will actually be dispatched; tool definitions and tool results count as input.
type nativeRequest struct {
	body   []byte
	facts  map[string]float64
	stream bool
}

func prepareNativeChat(raw []byte) (nativeRequest, error) {
	var fields map[string]json.RawMessage
	var messages []map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || json.Unmarshal(fields["messages"], &messages) != nil || len(messages) == 0 {
		return nativeRequest{}, errUnboundedRequest
	}
	for key := range fields {
		switch key {
		case "model", "messages", "tools", "tool_choice", "parallel_tool_calls", "max_tokens", "max_completion_tokens", "n", "stream", "stream_options", "temperature", "top_p", "stop", "reasoning_effort", "thinking", "presence_penalty", "frequency_penalty", "seed", "user", "response_format":
		default:
			return nativeRequest{}, errUnboundedRequest
		}
	}
	if n, err := strictIntegerField(raw, "n", 1, 1); err != nil || n != 1 {
		return nativeRequest{}, errUnboundedRequest
	}
	capField := "max_tokens"
	if _, ok := fields["max_completion_tokens"]; ok {
		if _, both := fields[capField]; both {
			return nativeRequest{}, errUnboundedRequest
		}
		capField = "max_completion_tokens"
	}
	cap, err := strictIntegerField(raw, capField, proOutputDefault, 32768)
	if err != nil {
		return nativeRequest{}, err
	}
	fields[capField], _ = json.Marshal(cap)
	var stream bool
	if b, ok := fields["stream"]; ok && json.Unmarshal(b, &stream) != nil {
		return nativeRequest{}, errUnboundedRequest
	}
	var schema []struct{ Type string }
	if b, ok := fields["tools"]; ok {
		if json.Unmarshal(b, &schema) != nil {
			return nativeRequest{}, errUnboundedRequest
		}
		for _, tool := range schema {
			if tool.Type != "function" {
				return nativeRequest{}, errUnboundedRequest
			}
		}
	}
	// Estimate tokens conservatively for text and control metadata. Inline image
	// data is charged by dimensions; subtract its estimated base64 text so it is
	// not counted twice.
	bound := estimateTextTokenBound(raw) + int64(64+32*len(messages))
	images := 0
	for _, message := range messages {
		for k := range message {
			switch k {
			case "role", "name", "content", "tool_calls", "tool_call_id", "reasoning_content":
			default:
				return nativeRequest{}, errUnboundedRequest
			}
		}
		b := message["content"]
		if len(b) == 0 || string(b) == "null" || b[0] == '"' {
			continue
		}
		// image_url uses an underscore in the OpenAI schema.
		var wire []struct {
			Type  string
			Image struct{ URL string } `json:"image_url"`
		}
		if json.Unmarshal(b, &wire) != nil {
			return nativeRequest{}, errUnboundedRequest
		}
		for _, part := range wire {
			switch part.Type {
			case "text":
			case "image_url":
				images++
				tokens, err := visionReservation(part.Image.URL)
				if err != nil || images > maxMultimodalImages {
					return nativeRequest{}, errUnboundedRequest
				}
				bound += tokens - estimateTextTokenBound([]byte(part.Image.URL))
			default:
				return nativeRequest{}, errUnboundedRequest
			}
		}
	}
	if bound < 1 || bound > maxReservationQuantity {
		return nativeRequest{}, errUnboundedRequest
	}
	body, err := json.Marshal(fields)
	return nativeRequest{body: body, stream: stream, facts: map[string]float64{"p": float64(bound), "c": float64(cap)}}, err
}

func prepareNativeImage(raw []byte) (nativeRequest, error) {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return nativeRequest{}, errUnboundedRequest
	}
	// OpenAI generation (including image-to-image input). Opaque provider
	// overrides can change quantity and belong on a separately bounded route.
	for key := range fields {
		switch key {
		case "model", "prompt", "n", "size", "response_format", "quality", "image", "seed", "negative_prompt", "user":
		default:
			return nativeRequest{}, errUnboundedRequest
		}
	}
	count, err := strictIntegerField(raw, "n", 1, 6)
	if err != nil {
		return nativeRequest{}, err
	}
	imageCount := 0
	if b, ok := fields["image"]; ok {
		var images []string
		if json.Unmarshal(b, &images) != nil {
			var single string
			if json.Unmarshal(b, &single) != nil || single == "" {
				return nativeRequest{}, errUnboundedRequest
			}
			images = []string{single}
		}
		imageCount = len(images)
		if imageCount > 3 {
			return nativeRequest{}, errUnboundedRequest
		}
		for _, img := range images {
			if strings.TrimSpace(img) == "" {
				return nativeRequest{}, errUnboundedRequest
			}
		}
	}
	return nativeRequest{body: raw, facts: map[string]float64{"input_image_count": float64(imageCount), "image_count": float64(count)}}, nil
}
