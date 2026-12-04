package unihub

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// The stock token log is scoped to the relay key and returns its recent history.
// Coalesce concurrent lookups, reuse receipts already found, and honor the
// native limiter before allowing new paid calls.
type tokenLogCache struct {
	sync.Mutex
	records []nativeReceipt
	loaded  time.Time
	retryAt time.Time
	reading chan struct{}
}

func (c *Client) receiptDelay() time.Duration {
	c.tokenLog.Lock()
	defer c.tokenLog.Unlock()
	return time.Until(c.tokenLog.retryAt)
}

func (c *Client) relayUsageHistory(ctx context.Context, requiredID string, probe bool) ([]nativeReceipt, error) {
	cache := &c.tokenLog
	for {
		cache.Lock()
		age := time.Since(cache.loaded)
		reuse := age < 2*time.Second || probe && age < 15*time.Minute
		if requiredID != "" && !reuse {
			for _, r := range cache.records {
				if r.RequestID == requiredID && r.Type == 2 {
					reuse = true
					break
				}
			}
		}
		if reuse {
			rows := cache.records
			cache.Unlock()
			return rows, nil
		}
		if time.Now().Before(cache.retryAt) {
			// A previously authenticated key still supplies a valid metering
			// contract during throttling. Admission checks the retry deadline.
			if probe && !cache.loaded.IsZero() {
				rows := cache.records
				cache.Unlock()
				return rows, nil
			}
			cache.Unlock()
			return nil, errors.New("native receipt rate limited")
		}
		if waiting := cache.reading; waiting != nil {
			cache.Unlock()
			select {
			case <-waiting:
				continue
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		cache.reading = make(chan struct{})
		cache.Unlock()
		rows, retry, err := c.fetchTokenHistory(ctx)
		cache.Lock()
		if err == nil {
			cache.records, cache.loaded = rows, time.Now()
		}
		if retry > 0 {
			cache.retryAt = time.Now().Add(retry)
		}
		close(cache.reading)
		cache.reading = nil
		cache.Unlock()
		return rows, err
	}
}

func (c *Client) fetchTokenHistory(ctx context.Context) ([]nativeReceipt, time.Duration, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", c.cfg.UpstreamBaseURL+"/api/log/token", nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.cfg.UpstreamAPIKey)
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		delay := time.Minute
		if seconds, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && seconds > 0 && seconds <= 86400 {
			delay = time.Duration(seconds) * time.Second
		} else if at, err := http.ParseTime(resp.Header.Get("Retry-After")); err == nil && time.Until(at) > 0 {
			delay = time.Until(at)
		}
		return nil, delay, errors.New("native receipt rate limited")
	}
	var data struct {
		Success bool
		Data    []nativeReceipt
	}
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 16<<20)).Decode(&data) != nil || !data.Success || data.Data == nil || len(data.Data) > 1000 {
		return nil, 0, errors.New("invalid native token history")
	}
	return data.Data, 0, nil
}
