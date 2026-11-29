package unihub

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/require"
)

type paddleTransport func(*http.Request) (*http.Response, error)

func (f paddleTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestPaddleUploadAndCompletedJob(t *testing.T) {
	png := "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+NE1kAAAAASUVORK5CYII="
	raw := []byte(fmt.Sprintf(`{"document":"data:image/png;base64,%s"}`, png))
	body, content, err := preparePaddleUpload(raw, 1)
	require.NoError(t, err)
	_, _, err = preparePaddleUpload(raw, 2)
	require.Error(t, err)
	_, _, err = preparePaddleUpload([]byte(`{"document":"https://example.org/a.png"}`), 1)
	require.Error(t, err)
	req, err := http.NewRequest("POST", paddleOrigin+paddleJobsPath, bytes.NewReader(body))
	require.NoError(t, err)
	req.Header.Set("Authorization", "Bearer fixture")
	req.Header.Set("Content-Type", content)
	c := NewClient(Config{})
	var requests []string
	c.upstreamClient.Transport = paddleTransport(func(r *http.Request) (*http.Response, error) {
		requests = append(requests, r.Method+" "+r.URL.Host+r.URL.Path)
		var response string
		switch len(requests) {
		case 1:
			require.Equal(t, "Bearer fixture", r.Header.Get("Authorization"))
			require.Equal(t, paddleModel, r.FormValue("model"))
			f, _, err := r.FormFile("file")
			require.NoError(t, err)
			defer f.Close()
			got, err := io.ReadAll(f)
			require.NoError(t, err)
			require.Equal(t, png, base64.StdEncoding.EncodeToString(got))
			response = `{"code":0,"data":{"jobId":"job-1"}}`
		case 2:
			require.Equal(t, "Bearer fixture", r.Header.Get("Authorization"))
			response = `{"code":0,"data":{"jobId":"job-1","state":"done","extractProgress":{"totalPages":1,"extractedPages":1},"resultUrl":{"jsonUrl":"https://paddleocr-store-7.bj.bcebos.com/result"}}}`
		case 3:
			require.Empty(t, r.Header.Get("Authorization"))
			response = `{"errorCode":0,"result":{"layoutParsingResults":[{"markdown":{"text":""},"prunedResult":{"parsing_res_list":[{"block_content":"UNIHUB OCR 16"}]}}]}}`
		default:
			t.Fatal("unexpected request")
		}
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(response))}, nil
	})
	out, err := c.runPaddleJob(req, 1, "hold", "dispatch")
	require.NoError(t, err)
	defer out.Body.Close()
	require.Equal(t, []string{"POST paddleocr.aistudio-app.com/api/v2/ocr/jobs", "GET paddleocr.aistudio-app.com/api/v2/ocr/jobs/job-1", "GET paddleocr-store-7.bj.bcebos.com/result"}, requests)
	require.Equal(t, "job-1", out.Header.Get(common.RequestIdKey))
	data, err := io.ReadAll(out.Body)
	require.NoError(t, err)
	usage, err := parseNativeUsage("ocr_parse", paddleModel, "job-1", data)
	require.NoError(t, err)
	require.EqualValues(t, 1, usage.qty)
	require.Contains(t, string(data), `"markdown":"UNIHUB OCR 16"`)
	_, err = paddleResult("job", 2, []byte(`{"errorCode":0,"result":{"layoutParsingResults":[{"markdown":{"text":"one"}}]}}`))
	require.Error(t, err)
	require.True(t, trustedPaddleArtifact("https://paddleocr-store-12.bj.bcebos.com/result"))
	for _, bad := range []string{"https://paddleocr-store-2.other.example/result", "https://example.org/result", "http://paddleocr-store-7.bj.bcebos.com/result", "https://name@paddleocr-store-7.bj.bcebos.com/result"} {
		require.False(t, trustedPaddleArtifact(bad))
	}
}
