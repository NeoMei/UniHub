package unihub

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func buildTestWav(seconds int) []byte {
	const sampleRate = 16000
	dataSize := sampleRate * 2 * seconds
	buf := make([]byte, 44+dataSize)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], uint32(36+dataSize))
	copy(buf[8:12], "WAVE")
	copy(buf[12:16], "fmt ")
	binary.LittleEndian.PutUint32(buf[16:20], 16)
	binary.LittleEndian.PutUint16(buf[20:22], 1)
	binary.LittleEndian.PutUint16(buf[22:24], 1)
	binary.LittleEndian.PutUint32(buf[24:28], sampleRate)
	binary.LittleEndian.PutUint32(buf[28:32], sampleRate*2)
	binary.LittleEndian.PutUint16(buf[32:34], 2)
	binary.LittleEndian.PutUint16(buf[34:36], 16)
	copy(buf[36:40], "data")
	binary.LittleEndian.PutUint32(buf[40:44], uint32(dataSize))
	return buf
}

func TestAudioMultipartAndDuration(t *testing.T) {
	wav := buildTestWav(3)
	require.Equal(t, int64(3), estimateAudioDurationSeconds(wav))

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	require.NoError(t, writer.WriteField("model", "doubao-asr"))
	part, err := writer.CreateFormFile("file", "sample.wav")
	require.NoError(t, err)
	_, err = part.Write(wav)
	require.NoError(t, err)
	require.NoError(t, writer.Close())

	model, secs, err := extractMultipartAudioRequest(writer.FormDataContentType(), body.Bytes())
	require.NoError(t, err)
	require.Equal(t, "doubao-asr", model)
	require.Equal(t, int64(3), secs)
}

func TestExtractOcrDocumentAndJobIsolation(t *testing.T) {
	raw := []byte(`{"request_id":"job-1","model":"PaddleOCR-VL-1.6","pages":[{"markdown":{"text":"Hello OCR"},"prunedResult":{"page_index":0,"width":200,"height":80,"parsing_res_list":[{"block_label":"text","block_content":"Hello OCR","block_bbox":[1,2,3,4]}]}}],"usage":{"pages":1}}`)
	doc, total, err := extractOcrDocument("ocr_abc123", raw)
	require.NoError(t, err)
	require.Equal(t, int64(1), total)
	require.Equal(t, "ocr_abc123", doc.ID)
	require.Len(t, doc.Pages, 1)
	require.Equal(t, "Hello OCR", doc.Pages[0].Text)
	require.Len(t, doc.Pages[0].Layout, 1)
	require.Equal(t, "text", doc.Pages[0].Layout[0].Label)
	require.Equal(t, []float64{1, 2, 3, 4}, doc.Pages[0].Layout[0].BBox)

	client := NewClient(Config{})
	client.storeOcrJob("uh_live_key_a", ocrJobCacheEntry{
		ID:         "ocr_abc123",
		JobID:      "job-1",
		TotalPages: 1,
		Document:   doc,
		ExpiresAt:  time.Now().Add(time.Minute),
	})
	_, okOther := client.loadOcrJob("uh_live_key_b", "ocr_abc123")
	require.False(t, okOther)
	loaded, okOwner := client.loadOcrJob("uh_live_key_a", "ocr_abc123")
	require.True(t, okOwner)
	require.Equal(t, "job-1", loaded.JobID)
}

func TestInspectOcrUploadPng(t *testing.T) {
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+NE1kAAAAASUVORK5CYII=")
	require.NoError(t, err)
	name, pages, err := inspectOcrUploadFile(png, 100)
	require.NoError(t, err)
	require.Equal(t, "document.png", name)
	require.Equal(t, int64(1), pages)
}

func TestCatalogModelsExposesProductProviderAndModalities(t *testing.T) {
	gin.SetMode(gin.TestMode)
	unihubSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"app": {"id": "app-1", "name": "SuperWagie", "providerId": "superwagie", "providerName": "SuperWagie"},
			"provider": {"id": "superwagie", "name": "SuperWagie"},
			"accountKind": "personal",
			"region": "cn",
			"currency": "CNY",
			"hasAppSeat": true,
			"pricingVersionId": "pv-1",
			"pricingVersionCode": "v1",
			"creditsPerCurrency": 200,
			"models": [
				{"modelId": "qwen3-vl-plus", "operations": ["chat"], "input_modalities": ["text", "image"], "pricing": {}, "routes": []},
				{"modelId": "doubao-tts", "operations": ["speech"], "pricing": {}, "routes": []},
				{"modelId": "doubao-asr", "operations": ["transcription"], "pricing": {}, "routes": []}
			]
		}`))
	}))
	defer unihubSrv.Close()

	client := NewClient(Config{
		Enabled:           true,
		UpstreamSimulator: true,
		InternalURL:       unihubSrv.URL,
		ServiceToken:      "svc-token",
		Region:            "cn",
		Currency:          "CNY",
	})
	router := gin.New()
	Register(router, client)

	req := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	req.Header.Set("Authorization", "Bearer uh_live_test_key")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)

	var resp struct {
		Provider struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"provider"`
		Data []struct {
			ID              string   `json:"id"`
			OwnedBy         string   `json:"owned_by"`
			InputModalities []string `json:"input_modalities"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Equal(t, "superwagie", resp.Provider.ID)
	require.Equal(t, "SuperWagie", resp.Provider.Name)
	require.Len(t, resp.Data, 3)
	require.Equal(t, "superwagie", resp.Data[0].OwnedBy)
	require.Equal(t, []string{"text", "image"}, resp.Data[0].InputModalities)
}

func TestBailianAudioHelpersAndDispatch(t *testing.T) {
	require.True(t, trustedBailianAudioURL("https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/a/b.wav?Expires=123"))
	require.True(t, trustedBailianAudioURL("https://dashscope.oss-cn-beijing.aliyuncs.com/a/b.wav"))
	upgraded, ok := normalizeBailianAudioURL("http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/a.wav?Expires=123")
	require.True(t, ok)
	require.Equal(t, "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/a.wav?Expires=123", upgraded)
	require.False(t, trustedBailianAudioURL("ftp://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/a.wav"))
	require.False(t, trustedBailianAudioURL("https://evil.example.com/a.wav"))

	require.Equal(t, "Cherry", mapBailianTTSVoice("alloy"))
	require.Equal(t, "Cherry", mapBailianTTSVoice(""))
	require.Equal(t, "Ethan", mapBailianTTSVoice("Ethan"))

	flat, err := parseSpeechRequest([]byte(`{"model":"qwen3-tts-flash","input":"你好","voice":"alloy"}`))
	require.NoError(t, err)
	require.Equal(t, "qwen3-tts-flash", flat.Model)
	require.Equal(t, "你好", flat.Text)
	require.Equal(t, "alloy", flat.Voice)

	nested, err := parseSpeechRequest([]byte(`{"model":"qwen3-tts-flash","input":{"text":"测试","voice":"Cherry","language_type":"Chinese"}}`))
	require.NoError(t, err)
	require.Equal(t, "测试", nested.Text)
	require.Equal(t, "Cherry", nested.Voice)
	require.Equal(t, "Chinese", nested.LanguageType)

	wav := buildTestWav(1)
	client := NewClient(Config{
		BailianAudioUpstreamBaseURL: bailianDefaultOrigin,
		BailianAudioUpstreamAPIKey:  "sk-test-bailian",
	})

	// Test TTS dispatch (JSON + OSS WAV fetch)
	calls := 0
	client.upstreamClient.Transport = paddleTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if calls == 1 {
			require.Equal(t, "Bearer sk-test-bailian", r.Header.Get("Authorization"))
			require.Equal(t, bailianGenPath, r.URL.Path)
			body := `{"request_id":"req-tts-1","output":{"audio":{"url":"http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/out.wav"}},"usage":{"characters":12}}`
			return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
		}
		require.Empty(t, r.Header.Get("Authorization"))
		require.Equal(t, "https", r.URL.Scheme)
		require.Equal(t, "dashscope-result-bj.oss-cn-beijing.aliyuncs.com", r.URL.Host)
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(bytes.NewReader(wav))}, nil
	})
	audio, nid, chars, status, _, err := client.callBailianTTS(context.Background(), bailianTTSModel, flat, "up-1")
	require.NoError(t, err)
	require.Equal(t, 200, status)
	require.Equal(t, "req-tts-1", nid)
	require.Equal(t, int64(12), chars)
	require.Equal(t, wav, audio)

	// Test ASR dispatch (multipart WAV -> DashScope multimodal generation)
	client.upstreamClient.Transport = paddleTransport(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "Bearer sk-test-bailian", r.Header.Get("Authorization"))
		require.Equal(t, bailianGenPath, r.URL.Path)
		rawReq, _ := io.ReadAll(r.Body)
		require.Contains(t, string(rawReq), "data:audio/wav;base64,")
		body := `{"request_id":"req-asr-1","output":{"choices":[{"message":{"content":[{"text":"你好世界"}]}}]},"usage":{"seconds":2}}`
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	text, asrID, secs, asrStatus, _, err := client.callBailianASR(context.Background(), bailianASRModel, multipartAudioRequest{
		Model: bailianASRModel, File: wav, MimeType: "audio/wav", Seconds: 2,
	}, "up-2")
	require.NoError(t, err)
	require.Equal(t, 200, asrStatus)
	require.Equal(t, "req-asr-1", asrID)
	require.Equal(t, int64(2), secs)
	require.Equal(t, "你好世界", text)
}

