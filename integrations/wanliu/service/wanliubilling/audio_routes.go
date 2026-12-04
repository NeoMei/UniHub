package unihub

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
)

const (
	maxAudioRequestBytes  = 25 << 20
	maxAudioResponseBytes = 32 << 20
	maxAudioSeconds       = 3600

	bailianTTSModel      = "qwen3-tts-flash"
	bailianASRModel      = "qwen3-asr-flash"
	bailianDefaultOrigin = "https://dashscope.aliyuncs.com"
	bailianGenPath       = "/api/v1/services/aigc/multimodal-generation/generation"
)

var bailianAudioArtifactHost = regexp.MustCompile(`^dashscope(-result-[a-z0-9-]+)?\.oss-[a-z0-9-]+\.aliyuncs\.com$`)

func (cfg Config) usesBailianAudio() bool {
	return cfg.BailianAudioUpstreamBaseURL != "" &&
		cfg.BailianAudioUpstreamAPIKey != "" &&
		!strings.HasPrefix(cfg.BailianAudioUpstreamAPIKey, "uh_live_")
}

func isBailianAudioModel(modelID string) bool {
	return modelID == bailianTTSModel || modelID == bailianASRModel
}

func normalizeBailianAudioURL(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Port() != "" || u.Fragment != "" {
		return "", false
	}
	if !bailianAudioArtifactHost.MatchString(strings.ToLower(u.Host)) {
		return "", false
	}
	u.Scheme = "https"
	return u.String(), true
}

func trustedBailianAudioURL(raw string) bool {
	_, ok := normalizeBailianAudioURL(raw)
	return ok
}

func mapBailianTTSVoice(voice string) string {
	trimmed := strings.TrimSpace(voice)
	if trimmed == "" {
		return "Cherry"
	}
	switch strings.ToLower(trimmed) {
	case "alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse", "marin", "cedar":
		return "Cherry"
	default:
		return trimmed
	}
}

func detectAudioMimeType(data []byte, headerMime string) string {
	if len(data) >= 12 && string(data[0:4]) == "RIFF" && string(data[8:12]) == "WAVE" {
		return "audio/wav"
	}
	if len(data) >= 4 && string(data[0:4]) == "OggS" {
		return "audio/ogg"
	}
	if len(data) >= 4 && string(data[0:4]) == "fLaC" {
		return "audio/flac"
	}
	if (len(data) >= 3 && string(data[0:3]) == "ID3") || (len(data) >= 2 && data[0] == 0xff && (data[1]&0xe0) == 0xe0) {
		return "audio/mpeg"
	}
	if headerMime != "" {
		if mt, _, err := mime.ParseMediaType(headerMime); err == nil && strings.HasPrefix(mt, "audio/") {
			return mt
		}
	}
	return "audio/wav"
}

type multipartAudioRequest struct {
	Model    string
	File     []byte
	MimeType string
	Language string
	Prompt   string
	Seconds  int64
}

func parseMultipartAudioRequest(contentType string, raw []byte) (multipartAudioRequest, error) {
	mediaType, params, err := mime.ParseMediaType(contentType)
	if err != nil || mediaType != "multipart/form-data" || params["boundary"] == "" {
		return multipartAudioRequest{}, errors.New("invalid multipart content type")
	}
	reader := multipart.NewReader(bytes.NewReader(raw), params["boundary"])
	var out multipartAudioRequest
	var partMime string
	for {
		part, partErr := reader.NextPart()
		if errors.Is(partErr, io.EOF) {
			break
		}
		if partErr != nil {
			return multipartAudioRequest{}, partErr
		}
		name := part.FormName()
		ct := part.Header.Get("Content-Type")
		data, readErr := io.ReadAll(io.LimitReader(part, maxAudioRequestBytes+1))
		_ = part.Close()
		if readErr != nil || len(data) > maxAudioRequestBytes {
			return multipartAudioRequest{}, errors.New("audio part too large")
		}
		switch name {
		case "model":
			out.Model = strings.TrimSpace(string(data))
		case "language":
			out.Language = strings.TrimSpace(string(data))
		case "prompt":
			out.Prompt = strings.TrimSpace(string(data))
		case "file":
			out.File = data
			partMime = ct
		}
	}
	if len(out.File) == 0 {
		return multipartAudioRequest{}, errors.New("missing audio file")
	}
	out.MimeType = detectAudioMimeType(out.File, partMime)
	out.Seconds = estimateAudioDurationSeconds(out.File)
	return out, nil
}

func extractMultipartAudioRequest(contentType string, raw []byte) (model string, seconds int64, err error) {
	parsed, err := parseMultipartAudioRequest(contentType, raw)
	if err != nil {
		return "", 0, err
	}
	return parsed.Model, parsed.Seconds, nil
}

func estimateAudioDurationSeconds(data []byte) int64 {
	// Parse standard PCM WAV header for accurate duration when available.
	if len(data) >= 44 && string(data[0:4]) == "RIFF" && string(data[8:12]) == "WAVE" {
		byteRate := binary.LittleEndian.Uint32(data[28:32])
		dataSize := binary.LittleEndian.Uint32(data[40:44])
		if byteRate > 0 && dataSize > 0 {
			secs := int64((uint64(dataSize) + uint64(byteRate) - 1) / uint64(byteRate))
			if secs < 1 {
				secs = 1
			}
			if secs > maxAudioSeconds {
				secs = maxAudioSeconds
			}
			return secs
		}
	}
	// Fallback conservative estimate (~16 KB/s) bounded to [1, maxAudioSeconds].
	secs := int64((len(data) + 15999) / 16000)
	if secs < 1 {
		secs = 1
	}
	if secs > maxAudioSeconds {
		secs = maxAudioSeconds
	}
	return secs
}

type speechInputRequest struct {
	Model        string
	Text         string
	Voice        string
	LanguageType string
}

func parseSpeechRequest(raw []byte) (speechInputRequest, error) {
	var body struct {
		Model string          `json:"model"`
		Input json.RawMessage `json:"input"`
		Voice string          `json:"voice"`
	}
	if common.Unmarshal(raw, &body) != nil || len(body.Input) == 0 {
		return speechInputRequest{}, errors.New("invalid speech request")
	}
	var out speechInputRequest
	out.Model = strings.TrimSpace(body.Model)
	out.Voice = strings.TrimSpace(body.Voice)
	var text string
	if json.Unmarshal(body.Input, &text) == nil {
		out.Text = strings.TrimSpace(text)
	} else {
		var nested struct {
			Text         string `json:"text"`
			Voice        string `json:"voice"`
			LanguageType string `json:"language_type"`
		}
		if json.Unmarshal(body.Input, &nested) != nil {
			return speechInputRequest{}, errors.New("invalid speech input")
		}
		out.Text = strings.TrimSpace(nested.Text)
		if nested.Voice != "" {
			out.Voice = strings.TrimSpace(nested.Voice)
		}
		out.LanguageType = strings.TrimSpace(nested.LanguageType)
	}
	if out.Text == "" {
		return speechInputRequest{}, errors.New("empty speech text")
	}
	return out, nil
}

func (c *Client) callBailianTTS(ctx context.Context, modelID string, reqData speechInputRequest, dispatchRef string) (audioBytes []byte, nativeID string, usedChars int64, status int, errBody []byte, err error) {
	inputObj := map[string]any{
		"text":  reqData.Text,
		"voice": mapBailianTTSVoice(reqData.Voice),
	}
	if reqData.LanguageType != "" {
		inputObj["language_type"] = reqData.LanguageType
	} else {
		inputObj["language_type"] = "Auto"
	}
	payload, err := json.Marshal(map[string]any{
		"model": modelID,
		"input": inputObj,
	})
	if err != nil {
		return nil, "", 0, 0, nil, err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.cfg.BailianAudioUpstreamBaseURL+bailianGenPath, bytes.NewReader(payload))
	if err != nil {
		return nil, "", 0, 0, nil, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+c.cfg.BailianAudioUpstreamAPIKey)
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("X-Request-Id", dispatchRef)

	resp, err := c.upstreamClient.Do(httpReq)
	if err != nil {
		return nil, "", 0, 0, nil, err
	}
	defer resp.Body.Close()
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if readErr != nil {
		return nil, "", 0, resp.StatusCode, nil, readErr
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, resp.Header.Get(common.RequestIdKey), 0, resp.StatusCode, body, nil
	}
	var parsed struct {
		RequestID string `json:"request_id"`
		Output    struct {
			Audio struct {
				URL  string `json:"url"`
				Data string `json:"data"`
			} `json:"audio"`
		} `json:"output"`
		Usage struct {
			Characters int64 `json:"characters"`
		} `json:"usage"`
	}
	if json.Unmarshal(body, &parsed) != nil {
		return nil, "", 0, http.StatusBadGateway, nil, errNativeUsage
	}
	nativeID = strings.TrimSpace(parsed.RequestID)
	if nativeID == "" {
		nativeID = strings.TrimSpace(resp.Header.Get(common.RequestIdKey))
	}
	usedChars = parsed.Usage.Characters
	if parsed.Output.Audio.Data != "" {
		decoded, decErr := base64.StdEncoding.DecodeString(parsed.Output.Audio.Data)
		if decErr != nil || len(decoded) < 44 {
			return nil, nativeID, usedChars, http.StatusBadGateway, nil, errNativeUsage
		}
		return decoded, nativeID, usedChars, http.StatusOK, nil, nil
	}
	audioURL, ok := normalizeBailianAudioURL(strings.TrimSpace(parsed.Output.Audio.URL))
	if !ok {
		return nil, nativeID, usedChars, http.StatusBadGateway, nil, errNativeUsage
	}
	dlReq, err := http.NewRequestWithContext(ctx, http.MethodGet, audioURL, nil)
	if err != nil {
		return nil, nativeID, usedChars, http.StatusBadGateway, nil, err
	}
	dlResp, err := c.upstreamClient.Do(dlReq)
	if err != nil {
		return nil, nativeID, usedChars, http.StatusBadGateway, nil, err
	}
	defer dlResp.Body.Close()
	audioBytes, dlErr := io.ReadAll(io.LimitReader(dlResp.Body, maxAudioResponseBytes+1))
	if dlErr != nil || dlResp.StatusCode != http.StatusOK || len(audioBytes) < 44 || len(audioBytes) > maxAudioResponseBytes {
		return nil, nativeID, usedChars, http.StatusBadGateway, nil, errNativeUsage
	}
	return audioBytes, nativeID, usedChars, http.StatusOK, nil, nil
}

func (c *Client) callBailianASR(ctx context.Context, modelID string, reqData multipartAudioRequest, dispatchRef string) (transcript string, nativeID string, usedSecs int64, status int, errBody []byte, err error) {
	messages := make([]map[string]any, 0, 2)
	if reqData.Prompt != "" {
		messages = append(messages, map[string]any{
			"role":    "system",
			"content": []map[string]any{{"text": reqData.Prompt}},
		})
	}
	dataURI := "data:" + reqData.MimeType + ";base64," + base64.StdEncoding.EncodeToString(reqData.File)
	messages = append(messages, map[string]any{
		"role":    "user",
		"content": []map[string]any{{"audio": dataURI}},
	})
	asrOptions := map[string]any{"enable_itn": true}
	if reqData.Language != "" {
		asrOptions["language"] = reqData.Language
	}
	payload, err := json.Marshal(map[string]any{
		"model": modelID,
		"input": map[string]any{
			"messages": messages,
		},
		"parameters": map[string]any{
			"asr_options": asrOptions,
		},
	})
	if err != nil {
		return "", "", 0, 0, nil, err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.cfg.BailianAudioUpstreamBaseURL+bailianGenPath, bytes.NewReader(payload))
	if err != nil {
		return "", "", 0, 0, nil, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+c.cfg.BailianAudioUpstreamAPIKey)
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("X-Request-Id", dispatchRef)

	resp, err := c.upstreamClient.Do(httpReq)
	if err != nil {
		return "", "", 0, 0, nil, err
	}
	defer resp.Body.Close()
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if readErr != nil {
		return "", "", 0, resp.StatusCode, nil, readErr
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", resp.Header.Get(common.RequestIdKey), 0, resp.StatusCode, body, nil
	}
	var parsed struct {
		RequestID string `json:"request_id"`
		Output    struct {
			Choices []struct {
				Message struct {
					Content []struct {
						Text string `json:"text"`
					} `json:"content"`
				} `json:"message"`
			} `json:"choices"`
		} `json:"output"`
		Usage struct {
			Seconds int64 `json:"seconds"`
		} `json:"usage"`
	}
	if json.Unmarshal(body, &parsed) != nil || len(parsed.Output.Choices) == 0 {
		return "", "", 0, http.StatusBadGateway, nil, errNativeUsage
	}
	nativeID = strings.TrimSpace(parsed.RequestID)
	if nativeID == "" {
		nativeID = strings.TrimSpace(resp.Header.Get(common.RequestIdKey))
	}
	var parts []string
	for _, item := range parsed.Output.Choices[0].Message.Content {
		if item.Text != "" {
			parts = append(parts, item.Text)
		}
	}
	return strings.Join(parts, ""), nativeID, parsed.Usage.Seconds, http.StatusOK, nil, nil
}

func handleAudioModelCall(c *gin.Context, client *Client, apiKey string, mapping routeMapping) {
	rawBody, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, maxAudioRequestBytes))
	if err != nil {
		c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_request_body"})
		return
	}
	contentType := c.GetHeader("Content-Type")
	var requestedModel string
	var billableQty int64
	var parsedASR multipartAudioRequest
	var parsedTTS speechInputRequest
	if mapping.Operation == "transcription" {
		parsedASR, err = parseMultipartAudioRequest(contentType, rawBody)
		if err != nil {
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_audio_request"})
			return
		}
		requestedModel = parsedASR.Model
		billableQty = parsedASR.Seconds
		if requestedModel == "" {
			requestedModel = mapping.DefaultModel
		}
	} else {
		parsedTTS, err = parseSpeechRequest(rawBody)
		if err != nil {
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid_speech_request"})
			return
		}
		requestedModel = parsedTTS.Model
		if requestedModel == "" {
			requestedModel = mapping.DefaultModel
		}
		billableQty = int64(len([]rune(parsedTTS.Text)))
		if billableQty < 10 {
			billableQty = 10
		}
		contentType = "application/json"
	}

	bypass := client.cfg.CatalogCacheTTL <= 0
	catalog, err := client.Catalog(c.Request.Context(), apiKey, bypass)
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	if !catalog.HasAppSeat {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "app_seat_required"})
		return
	}
	modelEntry, route := resolveModelRoute(catalog, requestedModel, mapping)
	if modelEntry == nil || route == nil {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "model_not_allowed", "model": requestedModel})
		return
	}
	spec, ok := ResolveRouteSpec(client, catalog, modelEntry.ModelID, route)
	if !ok {
		c.AbortWithStatusJSON(http.StatusBadGateway, gin.H{"error": "router_rate_missing", "routeId": route.RouteID})
		return
	}
	baseAmount, err := ComputeBaseAmount(spec, billableQty)
	if err != nil {
		c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": "rate_compute_failed"})
		return
	}

	requestID := strings.TrimSpace(c.GetHeader("Idempotency-Key"))
	if requestID == "" {
		requestID = strings.TrimSpace(c.GetHeader("X-Request-Id"))
	}
	if requestID == "" {
		requestID = randomHexID("req")
	}
	c.Header("X-Request-Id", requestID)
	holdResp, err := client.CreateHold(c.Request.Context(), HoldRequest{
		APIKey:            apiKey,
		RequestID:         requestID,
		RouteID:           route.RouteID,
		MeterVersion:      route.MeterVersion,
		RouterRateVersion: route.RouterRateVersion,
		BaseAmount:        baseAmount,
		ProviderCurrency:  spec.ProviderCurrency,
		OfficialAmount: map[string]any{
			"estimatedQty": billableQty,
			"unit":         route.Unit,
			"rateDecimal":  spec.RateDecimal,
			"currency":     spec.ProviderCurrency,
		},
		TTLSeconds:          300,
		ReconcileTTLSeconds: 3600,
	})
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	if !newReservation(c, holdResp) {
		return
	}
	holdID := holdResp.Hold.ID
	dispatchRef := randomHexID("up")
	c.Header("X-UniHub-Hold-Id", holdID)
	c.Header("X-UniHub-Route-Id", route.RouteID)

	if err := client.CommitHold(c.Request.Context(), holdID, dispatchRef, "dispatching"); err != nil {
		pendingMeter(c, holdID, dispatchRef, "commit_unconfirmed")
		return
	}

	start := time.Now()
	useBailian := isBailianAudioModel(modelEntry.ModelID) && client.cfg.usesBailianAudio()
	var respStatus int
	var respContentType string
	var respBody []byte
	var nativeID string
	actualQty := billableQty

	if useBailian {
		if mapping.Operation == "transcription" {
			text, nid, usedSecs, status, errBody, callErr := client.callBailianASR(context.WithoutCancel(c.Request.Context()), modelEntry.ModelID, parsedASR, dispatchRef)
			if callErr != nil {
				pendingMeter(c, holdID, dispatchRef, "native_transport_unconfirmed")
				return
			}
			nativeID = nid
			respStatus = status
			if status < 200 || status >= 300 {
				respBody = errBody
			} else {
				if usedSecs > 0 && usedSecs <= billableQty {
					actualQty = usedSecs
				}
				respContentType = "application/json"
				respBody, _ = json.Marshal(map[string]any{"text": text})
			}
		} else {
			audioBytes, nid, usedChars, status, errBody, callErr := client.callBailianTTS(context.WithoutCancel(c.Request.Context()), modelEntry.ModelID, parsedTTS, dispatchRef)
			if callErr != nil {
				pendingMeter(c, holdID, dispatchRef, "native_transport_unconfirmed")
				return
			}
			nativeID = nid
			respStatus = status
			if status < 200 || status >= 300 {
				respBody = errBody
			} else {
				if usedChars >= 10 && usedChars <= billableQty {
					actualQty = usedChars
				}
				respContentType = "audio/wav"
				respBody = audioBytes
			}
		}
	} else {
		if client.cfg.UpstreamBaseURL == "" || client.cfg.UpstreamAPIKey == "" {
			_ = client.ReleaseHold(context.Background(), holdID)
			c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "upstream_not_configured"})
			return
		}
		req, reqErr := http.NewRequestWithContext(context.WithoutCancel(c.Request.Context()), http.MethodPost, client.cfg.UpstreamBaseURL+c.Request.URL.Path, bytes.NewReader(rawBody))
		if reqErr != nil {
			_ = client.ReleaseHold(context.Background(), holdID)
			c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "invalid_upstream_request"})
			return
		}
		req.Header.Set("Authorization", "Bearer "+client.cfg.UpstreamAPIKey)
		req.Header.Set("Content-Type", contentType)
		req.Header.Set("X-Request-Id", dispatchRef)

		resp, doErr := client.upstreamClient.Do(req)
		if doErr != nil {
			pendingMeter(c, holdID, dispatchRef, "native_transport_unconfirmed")
			return
		}
		defer resp.Body.Close()

		var readErr error
		respBody, readErr = io.ReadAll(io.LimitReader(resp.Body, maxAudioResponseBytes+1))
		if readErr != nil || len(respBody) > maxAudioResponseBytes {
			pendingMeter(c, holdID, dispatchRef, "native_response_incomplete")
			return
		}
		respStatus = resp.StatusCode
		respContentType = resp.Header.Get("Content-Type")
		nativeID = resp.Header.Get(common.RequestIdKey)
	}

	settledRef := dispatchRef
	if nativeID != "" {
		settledRef = nativeID
		c.Header(common.RequestIdKey, nativeID)
	}
	if respStatus < 200 || respStatus >= 300 {
		if respStatus >= 500 || respStatus == http.StatusTooManyRequests {
			pendingMeter(c, holdID, settledRef, "native_transport_unconfirmed")
			return
		}
		_ = client.ReleaseHold(context.Background(), holdID)
		if len(respBody) > 0 && json.Valid(respBody) {
			c.Data(respStatus, "application/json", respBody)
		} else {
			c.JSON(respStatus, gin.H{"error": "upstream_failed", "holdId": holdID})
		}
		c.Abort()
		return
	}

	if mapping.Operation == "transcription" {
		var parsed struct {
			Text *string `json:"text"`
		}
		if common.Unmarshal(respBody, &parsed) != nil || parsed.Text == nil {
			pendingMeter(c, holdID, settledRef, "native_usage_unconfirmed")
			return
		}
	} else if len(respBody) == 0 {
		pendingMeter(c, holdID, settledRef, "native_usage_unconfirmed")
		return
	}

	actualAmount, err := ComputeBaseAmount(spec, actualQty)
	if err != nil {
		pendingMeter(c, holdID, settledRef, "settlement_compute_failed")
		return
	}
	completed := time.Now()
	settlement, err := client.SettleHold(context.WithoutCancel(c.Request.Context()), holdID, SettleRequest{
		BaseAmount:       actualAmount,
		ProviderCurrency: spec.ProviderCurrency,
		UpstreamRef:      settledRef,
		OfficialAmount: map[string]any{
			"actualQty":   actualQty,
			"unit":        route.Unit,
			"rateDecimal": spec.RateDecimal,
			"currency":    spec.ProviderCurrency,
		},
		ActualUsage: map[string]any{
			"qty":               actualQty,
			"unit":              route.Unit,
			"modelId":           modelEntry.ModelID,
			"routeId":           route.RouteID,
			"meterVersion":      route.MeterVersion,
			"routerRateVersion": route.RouterRateVersion,
			"nativeRequestId":   settledRef,
			"dispatchRef":       dispatchRef,
			"dispatchAt":        start.UTC(),
			"completedAt":       completed.UTC(),
		},
	})
	if err != nil || settlement == nil || settlement.Hold.ID != holdID || settlement.Hold.Status != "settled" {
		pendingMeter(c, holdID, settledRef, "settlement_unconfirmed")
		return
	}
	c.Header("X-UniHub-Settled-Units", settlement.Hold.SettledUnits)
	if respContentType == "" {
		if mapping.Operation == "transcription" {
			respContentType = "application/json"
		} else {
			respContentType = "audio/wav"
		}
	}
	c.Data(respStatus, respContentType, respBody)
	c.Abort()
}
