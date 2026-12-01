package unihub

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

var videoPublicID = regexp.MustCompile(`^video_[0-9a-f]{64}$`)
var videoTaskID = regexp.MustCompile(`^task_[0-9a-zA-Z]{32}$`)
var videoRequestID = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

func videoHash(parts ...string) [32]byte { return sha256.Sum256([]byte(strings.Join(parts, "\x00"))) }
func videoHex(parts ...string) string    { sum := videoHash(parts...); return hex.EncodeToString(sum[:]) }

type videoInput struct {
	model string
	body  []byte
	facts map[string]float64
}

// Rebuild the exact outgoing body. Models, durations, resolutions and media
// overrides in arbitrary metadata would invalidate the text-only reservation.
func prepareVideo(body []byte) (videoInput, error) {
	var raw map[string]json.RawMessage
	var model, prompt string
	if json.Unmarshal(body, &raw) != nil || json.Unmarshal(raw["model"], &model) != nil ||
		json.Unmarshal(raw["prompt"], &prompt) != nil || strings.TrimSpace(prompt) == "" || len(prompt) > 16000 {
		return videoInput{}, errUnboundedRequest
	}
	for k := range raw {
		switch k {
		case "model", "prompt", "seconds", "size":
		default:
			return videoInput{}, errUnboundedRequest
		}
	}
	seconds := 5
	if s, ok := raw["seconds"]; ok {
		var value string
		if len(s) > 0 && s[0] == '"' {
			if json.Unmarshal(s, &value) != nil {
				return videoInput{}, errUnboundedRequest
			}
		} else {
			value = string(s)
		}
		n, err := strconv.Atoi(value)
		if err != nil || strconv.Itoa(n) != value || n < 4 || n > 30 {
			return videoInput{}, errUnboundedRequest
		}
		seconds = n
	}
	size := "720p"
	if s, ok := raw["size"]; ok && (len(s) == 0 || s[0] != '"' || json.Unmarshal(s, &size) != nil) {
		return videoInput{}, errUnboundedRequest
	}
	// Use only verified 16:9 tiers. Ark reads the dispatched tier and aspect
	// ratio from metadata; its top-level size alone only affects its estimate.
	var pixels int
	switch strings.ToLower(size) {
	case "480p", "854x480":
		size, pixels = "480p", 854*480
	case "720p", "1280x720":
		size, pixels = "720p", 1280*720
	case "1080p", "1920x1080":
		size, pixels = "1080p", 1920*1080
	default:
		return videoInput{}, errUnboundedRequest
	}
	wire := map[string]any{"model": model, "prompt": prompt, "seconds": seconds}
	var facts map[string]float64
	switch model {
	case "wan3.0-video", "wan3.0-video-prime":
		wire["resolution"] = strings.ToUpper(size)
		wire["ratio"] = "16:9"
		facts = map[string]float64{"seconds": float64(seconds)}
	case "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115":
		if model == "doubao-seedance-2-5-flash-261115" && size == "1080p" {
			return videoInput{}, errUnboundedRequest
		}
		// Ark also accepts legacy "--" prompt switches. Do not let text
		// override the dimensions, frame count or duration of this request.
		if strings.Contains(prompt, "--") {
			return videoInput{}, errUnboundedRequest
		}
		wire["metadata"] = map[string]string{"resolution": size, "ratio": "16:9"}
		tokens := (int64(seconds)*int64(pixels)*24 + 1023) / 1024
		facts = map[string]float64{"tokens": float64(tokens)}
	default:
		return videoInput{}, errUnboundedRequest
	}
	out, err := json.Marshal(wire)
	return videoInput{model, out, facts}, err
}

// Middleware intercepts only UniHub bearer requests in the public video
// namespace. Install before the generic UniHub middleware, including NoRoute.
func (v *NativeVideo) Middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		path := c.Request.URL.Path
		key, ok := extractUniHubBearer(c)
		if !ok || (path != "/v1/videos" && !strings.HasPrefix(path, "/v1/videos/")) {
			c.Next()
			return
		}
		c.Header("Cache-Control", "private, no-store")
		if c.Request.URL.RawQuery != "" || c.Request.URL.RawPath != "" {
			videoError(c, 400, "invalid_video_path")
			return
		}
		if path == "/v1/videos" && c.Request.Method == "POST" {
			v.submit(c, key)
			return
		}
		parts := strings.Split(strings.TrimPrefix(path, "/v1/videos/"), "/")
		content := len(parts) == 2 && parts[1] == "content"
		if !videoPublicID.MatchString(parts[0]) || (len(parts) != 1 && !content) || (c.Request.Method != "GET" && !(content && c.Request.Method == "HEAD")) {
			videoError(c, 404, "video_not_found")
			return
		}
		v.query(c, key, parts[0], content)
	}
}

func videoError(c *gin.Context, status int, code string) {
	c.AbortWithStatusJSON(status, gin.H{"error": code})
}

func (v *NativeVideo) submit(c *gin.Context, key string) {
	media, _, _ := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if media != "application/json" {
		videoError(c, 415, "video_json_required")
		return
	}
	b, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 128<<10))
	if err != nil {
		videoError(c, 400, "invalid_video_request")
		return
	}
	input, err := prepareVideo(b)
	if err != nil {
		videoError(c, 400, "unsupported_video_input")
		return
	}
	requestID := c.GetHeader("X-Request-Id")
	if requestID == "" {
		requestID = uuid.NewString()
	}
	if !videoRequestID.MatchString(requestID) || len(c.Request.Header.Values("X-Request-Id")) > 1 {
		videoError(c, 400, "invalid_request_id")
		return
	}
	c.Header("X-Request-Id", requestID)
	owner := videoHex("video-owner", key)
	id := "video_" + videoHex("video-id", owner, requestID)
	digest := videoHex(string(input.body))
	ctx := c.Request.Context()
	catalog, err := v.client.Catalog(ctx, key, true)
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	if !catalog.HasAppSeat {
		videoError(c, 403, "app_seat_required")
		return
	}
	lane := v.lane(id)
	lane.Lock()
	defer lane.Unlock()
	job, err := v.load(ctx, id)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		videoError(c, 503, "video_spool_unavailable")
		return
	}
	if job != nil {
		if job.Digest != digest || job.Owner != owner {
			videoError(c, 409, "video_request_conflict")
			return
		}
		if job.Phase != "creating" {
			videoReply(c, job, http.StatusOK)
			return
		}
	} else {
		if !v.client.videoAvailable() {
			videoError(c, http.StatusServiceUnavailable, "native_video_receipts_unavailable")
			return
		}
		_, route := resolveModelRoute(catalog, input.model, routeMapping{Operation: "video_generation"})
		rate, ok := catalog.nativeRates[input.model]
		m := rate.Meter
		if route == nil || !ok || m.ModelID != input.model || m.Operation != "video_generation" || m.RouteID != route.RouteID ||
			m.MeterVersion != nativeQuotaMeter || m.MeterVersion != route.MeterVersion || m.RouterRateVersion != route.RouterRateVersion || m.Unit != route.Unit {
			videoError(c, 403, "video_route_not_published")
			return
		}
		bound, err := rate.reserve(input.facts)
		if err != nil || bound <= 0 {
			videoError(c, 400, "invalid_video_reservation")
			return
		}
		job = &videoJob{ID: id, Owner: owner, Digest: digest, LedgerRequest: "vid_" + uuid.NewString(),
			Meter: m, Currency: v.client.cfg.Currency, UnitPrice: rate.amount(1), MaxQuota: bound, Phase: "creating", Status: "queued", Created: time.Now().Unix()}
		if err = v.save(ctx, job, videoReserveTTL); err != nil {
			videoError(c, 503, "video_spool_unavailable")
			return
		}
	}
	if err := v.verifyCapability(ctx); err != nil {
		videoError(c, 503, "native_video_receipts_unavailable")
		return
	}
	amount, err := job.amount(job.MaxQuota)
	if err != nil {
		videoError(c, 503, "video_tariff_unavailable")
		return
	}
	// The account-level ledger key is private and generated only after the
	// owner/request/body intent is durable. A retry may recover its own hold.
	hold, err := v.client.CreateHold(ctx, HoldRequest{APIKey: key, RequestID: job.LedgerRequest, RouteID: job.Meter.RouteID,
		MeterVersion: job.Meter.MeterVersion, RouterRateVersion: job.Meter.RouterRateVersion, ProviderCurrency: job.Currency,
		BaseAmount: amount, OfficialAmount: gin.H{"maxNativeQuota": job.MaxQuota, "baseAmountDecimal": job.UnitPrice, "videoId": id},
		TTLSeconds: int(videoReserveTTL.Seconds()), ReconcileTTLSeconds: 3600, NativeReceiptRecovery: true})
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	if _, err = uuid.Parse(hold.Hold.ID); err != nil || hold.Hold.Status != "reserved" || !positiveUnits.MatchString(hold.Hold.AuthorizedUnits) {
		videoError(c, 409, "video_reservation_unconfirmed")
		return
	}
	if !hold.Hold.PricingSnapshot.NativeReceiptRecovery || hold.Hold.ReconcileDeadline.IsZero() {
		videoError(c, 503, "video_hold_recovery_unavailable")
		return
	}
	job.Deadline = hold.Hold.ReconcileDeadline
	job.Hold, job.Phase, job.Body = hold.Hold.ID, "reserved", input.body
	if err = v.save(context.WithoutCancel(ctx), job, 0); err != nil {
		videoError(c, 503, "video_spool_unavailable")
		return
	}
	v.signal()
	videoReply(c, job, http.StatusAccepted)
}

func videoReply(c *gin.Context, j *videoJob, status int) {
	c.Header("X-UniHub-Route-Id", j.Meter.RouteID)
	if j.Hold != "" {
		c.Header("X-UniHub-Hold-Id", j.Hold)
	}
	body := gin.H{"object": "video", "id": j.ID, "model": j.Meter.ModelID, "status": j.Status, "created_at": j.Created}
	if j.Phase == "done" {
		body["completed_at"] = j.Finished
		c.Header("X-UniHub-Settled-Units", j.SettledUnits)
		if j.TimeoutReason != "" {
			c.Header("X-UniHub-Billing-State", "released")
			body["billing_reason"] = j.TimeoutReason
		}
		if j.Hold == "" && j.Status == "failed" {
			c.Header("X-UniHub-Billing-State", "not_dispatched")
			body["billing_reason"] = "reservation_unconfirmed"
		}
		if j.Status == "completed" {
			body["content_url"] = "/v1/videos/" + j.ID + "/content"
		}
	} else if j.Phase == "unconfirmed" || j.Phase == "timing_out" {
		c.Header("X-UniHub-Billing-State", "reconciliation_required")
	} else if j.Phase == "settling" {
		c.Header("X-UniHub-Billing-State", "pending")
	}
	c.AbortWithStatusJSON(status, body)
}

func (v *NativeVideo) query(c *gin.Context, key, id string, content bool) {
	ctx := c.Request.Context()
	j, err := v.load(ctx, id)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && j.Owner != videoHex("video-owner", key)) {
		videoError(c, 404, "video_not_found")
		return
	}
	if err != nil {
		videoError(c, 503, "video_spool_unavailable")
		return
	}
	// Check current key validity and entitlement even for completed jobs.
	// Recovery never requires the caller's credential.
	var auth struct{ HasAppSeat bool }
	if err = v.client.doInternalJSON(ctx, http.MethodPost, "/internal/billing/v1/catalog", gin.H{"apiKey": key}, &auth); err != nil {
		writeUpstreamError(c, err)
		return
	}
	if !auth.HasAppSeat {
		videoError(c, 403, "app_seat_required")
		return
	}
	if !content {
		videoReply(c, j, 200)
		return
	}
	if j.Phase != "done" || j.Status != "completed" {
		videoError(c, 409, "video_not_ready")
		return
	}
	v.serveContent(c, j.NativeID)
}

func (v *NativeVideo) serveContent(c *gin.Context, nativeID string) {
	// The native relay can resolve content to an object signed specifically for GET.
	// Probe one byte for a plain HEAD, then describe the complete representation.
	head := c.Request.Method == http.MethodHead
	byteRange := c.GetHeader("Range")
	probe := head && byteRange == ""
	if probe {
		byteRange = "bytes=0-0"
	}
	req, err := v.nativeRequest(c.Request.Context(), http.MethodGet, "/v1/videos/"+nativeID+"/content", nil)
	if err != nil {
		videoError(c, 502, "video_content_unavailable")
		return
	}
	if byteRange != "" {
		req.Header.Set("Range", byteRange)
	}
	resp, err := v.client.upstreamClient.Do(req)
	if err != nil {
		videoError(c, 502, "video_content_unavailable")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 && resp.StatusCode != 206 {
		videoError(c, 502, "video_content_unavailable")
		return
	}
	mediaType, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if err != nil || (!strings.HasPrefix(mediaType, "video/") && mediaType != "application/octet-stream") {
		videoError(c, 502, "invalid_native_video_content")
		return
	}
	status := resp.StatusCode
	if probe && status == http.StatusPartialContent {
		total, ok := strings.CutPrefix(resp.Header.Get("Content-Range"), "bytes 0-0/")
		if !ok {
			videoError(c, 502, "invalid_native_video_content")
			return
		}
		resp.Header.Del("Content-Range")
		resp.Header.Del("Content-Length")
		if total != "*" {
			size, err := strconv.ParseUint(total, 10, 63)
			if err != nil || size == 0 {
				videoError(c, 502, "invalid_native_video_content")
				return
			}
			resp.Header.Set("Content-Length", strconv.FormatUint(size, 10))
		}
		status = http.StatusOK
	}
	for _, name := range []string{"Content-Range", "Content-Length", "Accept-Ranges"} {
		if value := resp.Header.Get(name); value != "" {
			c.Header(name, value)
		}
	}
	c.Header("Content-Type", mediaType)
	c.Header("X-Content-Type-Options", "nosniff")
	c.Status(status)
	if !head {
		_, _ = io.Copy(c.Writer, resp.Body)
	}
	c.Abort()
}
