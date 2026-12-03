package unihub

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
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
