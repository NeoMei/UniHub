package unihub

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
)

const (
	maxGeneratedImages      = 8
	maxTextInputItems       = 256
	maxMultimodalInputItems = 16
	maxMultimodalImages     = 4
	maxVisionDimension      = 2048
	maxVisionPixels         = 4_000_000
	maxEmbeddingDimensions  = 4096
	maxReservationQuantity  = 100_000_000
)

var errUnboundedRequest = errors.New("request has no executable billing upper bound")

type preparedProductionRequest struct {
	body             []byte
	path             string
	reservationQty   int64
	responseProtocol string
}

func prepareProductionRequest(path, operation, modelID string, raw []byte, cfg Config) (preparedProductionRequest, error) {
	prepared := preparedProductionRequest{body: raw, path: path}
	var err error
	switch operation {
	case "embedding":
		if !validDimensions(raw) {
			err = errUnboundedRequest
		} else {
			prepared.reservationQty, err = embeddingReservation(raw)
		}
		prepared.path = "/v1/embeddings"
	case "rerank":
		prepared, err = rerankProductionRequest(path, raw)
	case "multimodal_embedding":
		if !validDimensions(raw) {
			err = errUnboundedRequest
		} else {
			prepared, err = multimodalProductionRequest(path, modelID, raw)
		}
	case "image_generation":
		prepared.reservationQty, err = imageGenerationReservation(raw)
	case "ocr_parse":
		prepared.reservationQty, err = strictIntegerField(raw, "pages", 0, cfg.OCRMaxPages)
		prepared.path = cfg.OCRUpstreamPath
	default:
		err = errUnboundedRequest
	}
	if err != nil || prepared.reservationQty <= 0 || prepared.reservationQty > maxReservationQuantity || !strings.HasPrefix(prepared.path, "/") {
		return preparedProductionRequest{}, errUnboundedRequest
	}
	return prepared, nil
}

func validDimensions(raw []byte) bool {
	var request struct {
		Dimensions json.RawMessage `json:"dimensions"`
	}
	return common.Unmarshal(raw, &request) == nil && validDimension(request.Dimensions)
}

func validDimension(raw json.RawMessage) bool {
	if len(raw) == 0 {
		return true
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var value any
	if decoder.Decode(&value) != nil {
		return false
	}
	number, ok := value.(json.Number)
	if !ok || strings.ContainsAny(number.String(), ".eE") {
		return false
	}
	dimensions, err := strconv.ParseInt(number.String(), 10, 64)
	return err == nil && dimensions > 0 && dimensions <= maxEmbeddingDimensions
}

func embeddingReservation(raw []byte) (int64, error) {
	var request struct {
		Input json.RawMessage `json:"input"`
	}
	if common.Unmarshal(raw, &request) != nil || len(request.Input) == 0 {
		return 0, errUnboundedRequest
	}
	var text string
	if common.Unmarshal(request.Input, &text) == nil {
		return textReservation(text)
	}
	var inputs []json.RawMessage
	if common.Unmarshal(request.Input, &inputs) != nil || len(inputs) == 0 || len(inputs) > maxTextInputItems {
		return 0, errUnboundedRequest
	}
	var total int64
	for _, rawInput := range inputs {
		if common.Unmarshal(rawInput, &text) != nil {
			return 0, errUnboundedRequest
		}
		bound, err := textReservation(text)
		if err != nil || !addReservation(&total, bound) {
			return 0, errUnboundedRequest
		}
	}
	return total, nil
}

func textReservation(text string) (int64, error) {
	if text == "" {
		return 0, errUnboundedRequest
	}
	// Every tokenizer token consumes at least one UTF-8 byte. Four additional
	// tokens cover the accepted embedding/rerank protocol's control tokens.
	return int64(len([]byte(text))) + 4, nil
}

func rerankProductionRequest(path string, raw []byte) (preparedProductionRequest, error) {
	prepared := preparedProductionRequest{body: raw, path: "/v1/rerank"}
	var query string
	var documents []string
	if path == "/api/v1/services/rerank/text-rerank/text-rerank" {
		var request struct {
			Model string `json:"model"`
			Input struct {
				Query     string   `json:"query"`
				Documents []string `json:"documents"`
			} `json:"input"`
			Parameters map[string]json.RawMessage `json:"parameters"`
		}
		if common.Unmarshal(raw, &request) != nil {
			return prepared, errUnboundedRequest
		}
		query, documents = request.Input.Query, request.Input.Documents
		out := map[string]any{"model": request.Model, "query": query, "documents": documents}
		for _, field := range []string{"top_n", "return_documents"} {
			if value, ok := request.Parameters[field]; ok {
				out[field] = value
			}
		}
		prepared.body, _ = common.Marshal(out)
		prepared.responseProtocol = "ali_rerank"
	} else {
		var request struct {
			Query     string   `json:"query"`
			Documents []string `json:"documents"`
		}
		if common.Unmarshal(raw, &request) != nil {
			return prepared, errUnboundedRequest
		}
		query, documents = request.Query, request.Documents
	}
	if query == "" || len(documents) == 0 || len(documents) > maxTextInputItems {
		return prepared, errUnboundedRequest
	}
	queryBound, err := textReservation(query)
	if err != nil {
		return prepared, err
	}
	var total int64
	for _, document := range documents {
		documentBound, err := textReservation(document)
		if err != nil || !addReservation(&total, queryBound) || !addReservation(&total, documentBound) {
			return prepared, errUnboundedRequest
		}
	}
	prepared.reservationQty = total
	return prepared, nil
}

func multimodalProductionRequest(path, modelID string, raw []byte) (preparedProductionRequest, error) {
	prepared := preparedProductionRequest{path: "/v1/embeddings"}
	var items []json.RawMessage
	if path == "/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding" {
		var request struct {
			Model string `json:"model"`
			Input struct {
				Contents []struct {
					Text  string `json:"text"`
					Image string `json:"image"`
					Video string `json:"video"`
				} `json:"contents"`
			} `json:"input"`
			Parameters map[string]json.RawMessage `json:"parameters"`
		}
		if common.Unmarshal(raw, &request) != nil || request.Model != modelID {
			return prepared, errUnboundedRequest
		}
		converted := make([]any, 0, len(request.Input.Contents))
		for _, content := range request.Input.Contents {
			switch {
			case content.Text != "" && content.Image == "" && content.Video == "":
				rawText, _ := common.Marshal(content.Text)
				items = append(items, rawText)
				converted = append(converted, content.Text)
			case content.Image != "" && content.Text == "" && content.Video == "":
				rawImage, _ := common.Marshal(map[string]any{
					"type": "image_url", "image_url": map[string]any{"url": content.Image},
				})
				items = append(items, rawImage)
				converted = append(converted, map[string]any{"type": "image_url", "image_url": map[string]any{"url": content.Image}})
			default:
				return prepared, errUnboundedRequest
			}
		}
		out := map[string]any{"model": modelID, "input": converted}
		if dimension, ok := request.Parameters["dimension"]; ok {
			if !validDimension(dimension) {
				return prepared, errUnboundedRequest
			}
			out["dimensions"] = dimension
		}
		prepared.body, _ = common.Marshal(out)
		prepared.responseProtocol = "ali_multimodal"
	} else {
		var request struct {
			Input json.RawMessage `json:"input"`
		}
		if common.Unmarshal(raw, &request) != nil || common.Unmarshal(request.Input, &items) != nil {
			var text string
			if common.Unmarshal(request.Input, &text) != nil {
				return prepared, errUnboundedRequest
			}
			items = []json.RawMessage{request.Input}
		}
		prepared.body = raw
	}
	if len(items) == 0 || len(items) > maxMultimodalInputItems {
		return prepared, errUnboundedRequest
	}
	var total int64
	images := 0
	for _, item := range items {
		var text string
		if common.Unmarshal(item, &text) == nil {
			bound, err := textReservation(text)
			if err != nil || !addReservation(&total, bound) {
				return prepared, errUnboundedRequest
			}
			continue
		}
		var imageURL string
		var object struct {
			Type     string `json:"type"`
			Text     string `json:"text"`
			ImageURL struct {
				URL string `json:"url"`
			} `json:"image_url"`
			VideoURL json.RawMessage `json:"video_url"`
		}
		if common.Unmarshal(item, &object) != nil || (object.Type != "image_url" && object.Type != "text") || len(object.VideoURL) > 0 {
			return prepared, errUnboundedRequest
		}
		if object.Type == "text" {
			bound, err := textReservation(object.Text)
			if err != nil || !addReservation(&total, bound) {
				return prepared, errUnboundedRequest
			}
			continue
		}
		imageURL = object.ImageURL.URL
		images++
		if images > maxMultimodalImages {
			return prepared, errUnboundedRequest
		}
		bound, err := visionReservation(imageURL)
		if err != nil || !addReservation(&total, bound) {
			return prepared, errUnboundedRequest
		}
	}
	prepared.reservationQty = total
	return prepared, nil
}

func visionReservation(dataURI string) (int64, error) {
	header, encoded, ok := strings.Cut(dataURI, ",")
	if !ok || !strings.HasSuffix(header, ";base64") ||
		!(strings.HasPrefix(header, "data:image/png") || strings.HasPrefix(header, "data:image/jpeg") || strings.HasPrefix(header, "data:image/gif")) {
		return 0, errUnboundedRequest
	}
	payload, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return 0, errUnboundedRequest
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(payload))
	if err != nil || config.Width < 64 || config.Height < 64 || config.Width > maxVisionDimension || config.Height > maxVisionDimension ||
		config.Width*config.Height > maxVisionPixels {
		return 0, errUnboundedRequest
	}
	// One token per source pixel is a conservative bound for patch-based Qwen
	// vision encoders. The 64-token allowance covers modality control tokens.
	return int64(config.Width*config.Height) + 64, nil
}

func imageGenerationReservation(raw []byte) (int64, error) {
	var request map[string]json.RawMessage
	if common.Unmarshal(raw, &request) != nil {
		return 0, errUnboundedRequest
	}
	if value, ok := request["sequential_image_generation"]; ok && string(value) != `"disabled"` && string(value) != "null" {
		return 0, errUnboundedRequest
	}
	return strictIntegerField(raw, "n", 1, maxGeneratedImages)
}

func strictIntegerField(raw []byte, field string, defaultValue int64, maximum int) (int64, error) {
	var request map[string]json.RawMessage
	if common.Unmarshal(raw, &request) != nil || maximum <= 0 {
		return 0, errUnboundedRequest
	}
	value, ok := request[field]
	if !ok {
		if defaultValue > 0 {
			return defaultValue, nil
		}
		return 0, errUnboundedRequest
	}
	decoder := json.NewDecoder(bytes.NewReader(value))
	decoder.UseNumber()
	var decoded any
	if decoder.Decode(&decoded) != nil {
		return 0, errUnboundedRequest
	}
	number, ok := decoded.(json.Number)
	if !ok || strings.ContainsAny(number.String(), ".eE") {
		return 0, errUnboundedRequest
	}
	parsed, err := strconv.ParseInt(number.String(), 10, 64)
	if err != nil || parsed <= 0 || parsed > int64(maximum) {
		return 0, errUnboundedRequest
	}
	return parsed, nil
}

func addReservation(total *int64, amount int64) bool {
	if amount <= 0 || *total > maxReservationQuantity-amount {
		return false
	}
	*total += amount
	return true
}

func formatNativeResponse(protocol, nativeID string, evidence nativeUsageEvidence, body []byte) ([]byte, error) {
	if protocol == "" {
		return body, nil
	}
	var response struct {
		Data    json.RawMessage `json:"data"`
		Results json.RawMessage `json:"results"`
	}
	if common.Unmarshal(body, &response) != nil {
		return nil, errNativeUsage
	}
	switch protocol {
	case "ali_rerank":
		if len(response.Results) == 0 {
			response.Results = json.RawMessage(`[]`)
		}
		return common.Marshal(map[string]any{
			"request_id": nativeID,
			"output":     map[string]any{"results": response.Results},
			"usage":      map[string]any{"input_tokens": 0, "output_tokens": 0, "total_tokens": evidence.qty},
		})
	case "ali_multimodal":
		if len(response.Data) == 0 {
			response.Data = json.RawMessage(`[]`)
		}
		imageTokens := int64(0)
		if details, ok := evidence.raw["prompt_tokens_details"].(map[string]any); ok {
			imageTokens, _ = asInt64(details["image_tokens"])
		}
		return common.Marshal(map[string]any{
			"request_id": nativeID,
			"output":     map[string]any{"embeddings": response.Data},
			"usage": map[string]any{
				"input_tokens": evidence.qty - imageTokens, "image_tokens": imageTokens,
				"output_tokens": 0, "total_tokens": evidence.qty,
			},
		})
	default:
		return nil, fmt.Errorf("unknown native response protocol %q", protocol)
	}
}
