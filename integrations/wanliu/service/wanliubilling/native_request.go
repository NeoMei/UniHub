package unihub

import (
	"encoding/json"
	"strings"
)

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
	// Count serialized bytes for text and control metadata. Inline image data
	// is charged by dimensions; do not count its base64 text a second time.
	bound := int64(len(raw) + 64 + 32*len(messages))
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
				bound += tokens - int64(len(part.Image.URL))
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
