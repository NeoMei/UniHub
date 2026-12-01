package unihub

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestNativeVideoContent(t *testing.T) {
	gin.SetMode(gin.TestMode)
	const clip = "0123456789"
	for _, tc := range []struct {
		name, method, clientRange, nativeRange string
		status                                 int
		length, contentRange, body             string
	}{
		{"full", "GET", "", "", 200, "10", "", clip},
		{"partial", "GET", "bytes=2-4", "bytes=2-4", 206, "3", "bytes 2-4/10", "234"},
		{"head", "HEAD", "", "bytes=0-0", 200, "10", "", ""},
		{"ranged HEAD", "HEAD", "bytes=2-4", "bytes=2-4", 206, "3", "bytes 2-4/10", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const path = "/v1/videos/task_fixture/content"
			const relayKey = "fixture-relay"
			up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != path || r.Header.Get("Range") != tc.nativeRange ||
					r.Header.Get("Authorization") != "Bearer "+relayKey {
					w.WriteHeader(http.StatusBadGateway)
					return
				}
				w.Header().Set("Content-Type", "video/mp4")
				http.ServeContent(w, r, "video.mp4", time.Time{}, strings.NewReader(clip))
			}))
			defer up.Close()
			v := &NativeVideo{client: NewClient(Config{UpstreamBaseURL: up.URL, UpstreamAPIKey: relayKey})}
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(tc.method, "/content", nil)
			c.Request.Header.Set("Range", tc.clientRange)
			c.Request.Header.Set("Authorization", "Bearer fixture-customer")
			v.serveContent(c, "task_fixture")
			require.Equal(t, tc.status, c.Writer.Status())
			require.Equal(t, tc.body, w.Body.String())
			require.Equal(t, tc.length, w.Header().Get("Content-Length"))
			require.Equal(t, tc.contentRange, w.Header().Get("Content-Range"))
			require.Equal(t, "bytes", w.Header().Get("Accept-Ranges"))
			require.Equal(t, "video/mp4", w.Header().Get("Content-Type"))
		})
	}
}

func TestNativeVideoHeadProbeMetadata(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, tc := range []struct {
		name                string
		upstreamStatus      int
		media, contentRange string
		wantStatus          int
		wantLength          string
	}{
		{"ignores range", 200, "video/mp4", "", 200, "4"},
		{"unknown total", 206, "video/mp4", "bytes 0-0/*", 200, ""},
		{"missing range", 206, "video/mp4", "", 502, ""},
		{"wrong slice", 206, "video/mp4", "bytes 0-3/400", 502, ""},
		{"invalid size", 206, "video/mp4", "bytes 0-0/0", 502, ""},
		{"invalid media", 200, "text/html", "", 502, ""},
		{"unavailable", 502, "application/json", "", 502, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", tc.media)
				w.Header().Set("Location", "/private-object")
				if tc.contentRange != "" {
					w.Header().Set("Content-Range", tc.contentRange)
				}
				w.WriteHeader(tc.upstreamStatus)
				if tc.upstreamStatus == 206 {
					_, _ = io.WriteString(w, "c")
				} else {
					_, _ = io.WriteString(w, "clip")
				}
			}))
			defer up.Close()
			v := &NativeVideo{client: NewClient(Config{UpstreamBaseURL: up.URL})}
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(http.MethodHead, "/content", nil)
			v.serveContent(c, "task_fixture")
			require.Equal(t, tc.wantStatus, c.Writer.Status())
			require.Equal(t, tc.wantLength, w.Header().Get("Content-Length"))
			require.Empty(t, w.Header().Get("Content-Range"))
			require.Empty(t, w.Header().Get("Location"))
			if tc.wantStatus == 200 {
				require.Empty(t, w.Body.Bytes())
			}
		})
	}
}

// Opt-in readback of an already settled MP4. Only the exact native content path
// is read. No submit, billing transition, spool recovery or signed URL is needed.
func TestNativeVideoExistingTaskReadback(t *testing.T) {
	id := os.Getenv("WANLIU_QA_EXISTING_VIDEO_TASK")
	if id == "" {
		t.Skip("set WANLIU_QA_EXISTING_VIDEO_TASK for existing-task readback")
	}
	require.True(t, videoTaskID.MatchString(id), "invalid native task ID")
	origin, key := os.Getenv("UNIHUB_UPSTREAM_BASE_URL"), os.Getenv("UNIHUB_UPSTREAM_API_KEY")
	require.True(t, origin != "" && key != "", "set the QA native origin and relay credential")
	v := &NativeVideo{client: NewClient(Config{UpstreamBaseURL: strings.TrimRight(origin, "/"), UpstreamAPIKey: key})}
	gin.SetMode(gin.TestMode)
	router := gin.New()
	content := func(c *gin.Context) { v.serveContent(c, id) }
	router.HEAD("/content", content)
	router.GET("/content", content)
	server := httptest.NewServer(router)
	defer server.Close()

	call := func(method, byteRange string) *http.Response {
		req, err := http.NewRequestWithContext(t.Context(), method, server.URL+"/content", nil)
		require.NoError(t, err)
		if byteRange != "" {
			req.Header.Set("Range", byteRange)
		}
		resp, err := server.Client().Do(req)
		require.True(t, err == nil, "local readback transport failed")
		return resp
	}
	head := call(http.MethodHead, "")
	defer head.Body.Close()
	require.Equal(t, 200, head.StatusCode)
	require.Equal(t, "video/mp4", head.Header.Get("Content-Type"))
	require.GreaterOrEqual(t, head.ContentLength, int64(32))
	require.Empty(t, head.Header.Get("Content-Range"))
	ranged := call(http.MethodGet, "bytes=0-31")
	defer ranged.Body.Close()
	require.Equal(t, 206, ranged.StatusCode)
	require.Equal(t, "bytes 0-31/"+strconv.FormatInt(head.ContentLength, 10), ranged.Header.Get("Content-Range"))
	prefix, err := io.ReadAll(io.LimitReader(ranged.Body, 33))
	require.NoError(t, err)
	require.Len(t, prefix, 32)
	require.True(t, bytes.Equal(prefix[4:8], []byte("ftyp")), "missing MP4 file type box")
	t.Logf("HEAD %d, %d bytes; Range GET %d, %d MP4 bytes", head.StatusCode, head.ContentLength, ranged.StatusCode, len(prefix))
}
