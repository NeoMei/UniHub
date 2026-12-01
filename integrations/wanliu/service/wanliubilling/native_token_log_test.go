package unihub

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestScopedRelayReceiptReadAndBackoff(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "Bearer own-key", r.Header.Get("Authorization"))
		require.Equal(t, "/api/log/token", r.URL.Path)
		switch calls.Add(1) {
		case 1:
			fmt.Fprint(w, `{"success":true,"data":[{"type":2,"request_id":"a","model_name":"first","quota":17},{"type":6,"request_id":"a","quota":1},{"type":2,"request_id":"b","model_name":"second","quota":19}]}`)
		default:
			w.Header().Set("Retry-After", "20")
			w.WriteHeader(429)
		}
	}))
	defer server.Close()
	c := NewClient(Config{UpstreamBaseURL: server.URL, UpstreamAPIKey: "own-key"})
	r, err := c.nativeReceipt(context.Background(), "second", "b")
	require.NoError(t, err)
	require.EqualValues(t, 19, *r.Quota)
	_, err = c.nativeReceipt(context.Background(), "second", "a")
	require.Error(t, err)
	c.tokenLog.loaded = time.Now().Add(-6 * time.Minute)
	_, err = c.relayUsageHistory(context.Background(), "unknown", false)
	require.Error(t, err)
	require.Positive(t, c.receiptDelay())
	_, err = c.relayUsageHistory(context.Background(), "another", false)
	require.Error(t, err)
	_, err = c.relayUsageHistory(context.Background(), "probe", true)
	require.NoError(t, err)
	require.EqualValues(t, 2, calls.Load())
}
