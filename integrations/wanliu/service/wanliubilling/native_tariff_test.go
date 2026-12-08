package unihub

import (
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/pkg/billingexpr"
	"github.com/stretchr/testify/require"
)

func nativeTestPricing(expr string) nativePriceList {
	return nativePriceList{
		Success: true, GroupRatios: map[string]json.RawMessage{"default": json.RawMessage("1"), "vip": json.RawMessage("2.5")},
		Endpoints: map[string]nativeEndpoint{"openai": {"POST", "/v1/chat/completions"}, "image-generation": {"POST", "/v1/images/generations"}},
		Rows:      []nativePriceRow{{Model: "test/Chat", Mode: "tiered_expr", Groups: []string{"default"}, Endpoints: []string{"openai"}, Expr: expr}},
	}
}

func nativeTestClient(t *testing.T, prices *nativePriceList, status *string) *Client {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/status", func(w http.ResponseWriter, r *http.Request) {
		if len(r.Header.Values("Authorization"))+len(r.Header.Values("Cookie"))+len(r.Header.Values("X-UniHub-Service-Token")) != 0 {
			t.Error("public metadata request carried credentials")
		}
		_, _ = w.Write([]byte(*status))
	})
	mux.HandleFunc("GET /api/pricing", func(w http.ResponseWriter, r *http.Request) {
		if len(r.Header.Values("Authorization"))+len(r.Header.Values("Cookie"))+len(r.Header.Values("X-UniHub-Service-Token")) != 0 {
			t.Error("public pricing request carried credentials")
		}
		if err := json.NewEncoder(w).Encode(prices); err != nil {
			t.Error(err)
		}
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return NewClient(Config{UpstreamBaseURL: srv.URL, Currency: "CNY", Region: "cn"})
}

const nativeTestStatus = `{"success":true,"data":{"quota_per_unit":500000,"usd_exchange_rate":7.3}}`

func TestNativeTariffPinAndExactAmounts(t *testing.T) {
	status := nativeTestStatus
	prices := nativeTestPricing(`v1:len <= 100 ? tier("小", p * 0.1 + c * 1) : tier("大", p * 0.2 + c * 1.5 + cr * 2 + cc * 3 + cc1h * 4 + cc12h * 5)`)
	client := nativeTestClient(t, &prices, &status)
	fetch := func() nativeTariff {
		rates, err := client.nativeTariffs(t.Context())
		require.NoError(t, err)
		require.Contains(t, rates, "test/Chat")
		return rates["test/Chat"]
	}
	base := fetch()
	require.Equal(t, "chat", base.Meter.Operation)
	require.Equal(t, "m_native_quota_v1", base.Meter.MeterVersion)
	require.Equal(t, "网关消费额度", base.Meter.Unit)
	require.Equal(t, "1", base.Meter.MinBillableQty)
	require.Equal(t, "0.0000146", base.Meter.BaseAmountDecimal)
	require.Equal(t, "14.6000146", base.amount(1000001))
	require.Equal(t, "134661231738079.696969", base.amount(9223372036854773765))
	// When p + c <= 100, len <= 100 is guaranteed so only the small tier
	// (p*0.1 + c*1) applies; above 100, the larger tier (cr + max(p, cc) = 5,
	// c = 1.5) bounds the hold while still excluding rejected 1h/12h cache keys.
	qSmall, err := base.reserve(map[string]float64{"p": 10, "c": 5, "cr": 0})
	require.NoError(t, err)
	require.EqualValues(t, 8, qSmall) // ceil((10*0.1 + 5*1) * 1.25) = ceil(7.5) = 8
	qLarge, err := base.reserve(map[string]float64{"p": 90, "c": 20, "cr": 0})
	require.NoError(t, err)
	require.EqualValues(t, 600, qLarge) // ceil((90*5 + 20*1.5) * 1.25) = 600
	require.Equal(t, base.Meter, fetch().Meter)

	previous := base
	verifyPin := func() {
		next := fetch()
		require.Equal(t, base.Meter.RouteID, next.Meter.RouteID)
		require.NotEqual(t, previous.Meter.RouterRateVersion, next.Meter.RouterRateVersion)
		previous = next
	}
	prices.Rows[0].Expr = `tier("standard", p * 1.000000000000000000001 + c * 2)`
	verifyPin()
	// A price just above an integer must round upwards even when float64 loses the increment.
	prices.GroupRatios["vip"] = json.RawMessage("2")
	verifyPin()
	q, err := previous.reserve(map[string]float64{"p": 1, "c": 0})
	require.NoError(t, err)
	require.EqualValues(t, 2, q)                           // ceil(1.000000000000000000001 * 1) = 2.
	prices.GroupRatios["default"] = json.RawMessage("1.3") // Non-maximum changes also invalidate the pin.
	verifyPin()
	prices.Rows[0].Groups = []string{"vip", "default"}
	verifyPin()
	slices.Reverse(prices.Rows[0].Groups)
	require.Equal(t, previous.Meter, fetch().Meter)
	status = strings.ReplaceAll(nativeTestStatus, "500000", "1000000")
	verifyPin()
	status = strings.ReplaceAll(status, "7.3", "7.2")
	verifyPin()
	client.cfg.Currency = "USD"
	verifyPin()
	require.Equal(t, "0.000001", previous.amount(1))
}

func TestNativeTariffRejectsInvalidMetadata(t *testing.T) {
	prices := nativeTestPricing(`tier("standard", p * 1 + c * 2)`)
	status := nativeTestStatus
	client := nativeTestClient(t, &prices, &status)
	for _, invalid := range []string{
		`{}`, `{"success":false,"data":{"quota_per_unit":500000,"usd_exchange_rate":7.3}}`,
		`{"success":true,"data":{"quota_per_unit":500000}}`, strings.ReplaceAll(nativeTestStatus, "7.3", "0"),
		strings.ReplaceAll(nativeTestStatus, "500000", "3"), strings.ReplaceAll(nativeTestStatus, "7.3", `"NaN"`),
		nativeTestStatus + "{}",
	} {
		status = invalid
		_, err := client.nativeTariffs(t.Context())
		require.Error(t, err, status)
	}
	status = nativeTestStatus
	for _, invalid := range []json.RawMessage{json.RawMessage(`"0"`), json.RawMessage("-1"), json.RawMessage("null")} {
		prices.GroupRatios["vip"] = invalid
		_, err := client.nativeTariffs(t.Context())
		require.Error(t, err)
	}
	prices.GroupRatios["vip"] = json.RawMessage("0") // A free group can coexist with a paid group.
	available, err := client.nativeTariffs(t.Context())
	require.NoError(t, err)
	require.Contains(t, available, "test/Chat")
	client.cfg.Currency = "EUR"
	_, err = client.nativeTariffs(t.Context())
	require.Error(t, err)
	client.cfg.Currency = "CNY"
	prices.Rows = append(prices.Rows, prices.Rows[0])
	tariffs, err := client.nativeTariffs(t.Context())
	require.NoError(t, err)
	require.Empty(t, tariffs)
}

func TestNativeTariffRejectsUnknownExpressionOrProtocol(t *testing.T) {
	status := nativeTestStatus
	for _, expr := range []string{
		`tier("p + c", p * 1)`, `p * 1 + c * 0`, `tier("free", fixed(0))`, `p * 1 + c * -1`,
		`p * 1 + c * 1 / p`, `unknown() ? p * 1 : c * 1`, `len <= 10 ? p * 1 + c * 1 : unknown()`,
		`p * 1 + c * hidden`, `tier("constant", 10)`, `v2:p * 1 + c * 1`, `len <= 100 ?`,
	} {
		prices := nativeTestPricing(expr)
		require.Empty(t, prices.Rows[0].upperRates("chat"), expr)
	}
	prices := nativeTestPricing(`p * 1 + c * 2`)
	client := nativeTestClient(t, &prices, &status)
	row := prices.Rows[0]
	for _, change := range []func(*nativePriceRow){
		func(r *nativePriceRow) { r.Endpoints = []string{"anthropic"} },
		func(r *nativePriceRow) { r.Mode = "ratio" },
		func(r *nativePriceRow) { r.Groups = []string{"missing"} },
		func(r *nativePriceRow) { r.Variants = []json.RawMessage{json.RawMessage("{}")} },
		func(r *nativePriceRow) { r.Model = "wan3.0-video" }, // known video with chat pricing
		func(r *nativePriceRow) {
			r.Model = "wan3.0-video-unverified"
			r.Schema = map[string]nativeUsageField{"seconds": {Type: "number", Unit: "second"}}
			r.Expr = `tier("seconds", u("seconds") * 1)`
		},
		func(r *nativePriceRow) {
			r.Endpoints = []string{"image-generation"}
			r.Schema = map[string]nativeUsageField{"image_count": {Type: "number", Unit: "second"}}
			r.Expr = `u("image_count") * 1`
		},
	} {
		prices.Rows[0] = row
		change(&prices.Rows[0])
		rates, err := client.nativeTariffs(t.Context())
		require.NoError(t, err)
		require.Empty(t, rates)
	}
	prices.Rows[0] = row
	prices.Endpoints["openai"] = nativeEndpoint{Method: "POST", Path: "/v1/embeddings"}
	rates, err := client.nativeTariffs(t.Context())
	require.NoError(t, err)
	require.Empty(t, rates)
}

func TestNativeTariffUnpricedLongCacheWrites(t *testing.T) {
	status := nativeTestStatus
	prices := nativeTestPricing("")
	prices.GroupRatios["vip"] = json.RawMessage("1")
	client := nativeTestClient(t, &prices, &status)
	for _, tc := range []struct {
		expr    string
		minimum int64
	}{
		// prepareNativeChat rejects 1h/12h cache controls; bound covers cr + max(p, cc).
		{`p + 2 * c`, 50},
		{`p + 2 * c + cc * 10`, 500},
		{`p + 2 * c + cr * 2 + cc * 10`, 600},
	} {
		prices.Rows[0].Expr = tc.expr
		rates, err := client.nativeTariffs(t.Context())
		require.NoError(t, err)
		reserved, err := rates["test/Chat"].reserve(map[string]float64{"p": 100, "c": 0})
		require.NoError(t, err)
		require.GreaterOrEqual(t, reserved, tc.minimum)
	}
}

func TestNativeTariffMediaBounds(t *testing.T) {
	prices := nativeTestPricing(`tier("默认", p * 1 + c * 2)`)
	row := prices.Rows[0]
	row.Model, row.Endpoints = "image", []string{"image-generation"}
	row.Schema = map[string]nativeUsageField{
		"input_image_count": {Type: "number", Unit: "count"}, "image_count": {Type: "number", Unit: "count"},
		"size": {Enum: []string{"1K", "2K"}},
	}
	row.Expr = `u("size") == "2K" ? tier("高", u("image_count") * 0.12 + u("input_image_count") * 0.03) : tier("低", u("image_count") * 0.06)`
	prices.Rows = append(prices.Rows, row)
	row.Model, row.Endpoints = "wan3.0-video", []string{"openai"}
	row.Schema = map[string]nativeUsageField{"seconds": {Type: "number", Unit: "second"}}
	row.Expr = `u("seconds") * 0.2`
	prices.Rows = append(prices.Rows, row)
	row.Model = "doubao-seedance-2-5-flash-261115"
	row.Schema = map[string]nativeUsageField{"tokens": {Type: "number", Unit: "token"}}
	row.Expr = `u("tokens") * 6.3013698630137 / 1000000`
	prices.Rows = append(prices.Rows, row)
	status := nativeTestStatus
	client := nativeTestClient(t, &prices, &status)
	rates, err := client.nativeTariffs(t.Context())
	require.NoError(t, err)
	require.Len(t, rates, 4)
	for _, tc := range []struct {
		model string
		facts map[string]float64
		want  int64
	}{
		{"image", map[string]float64{"input_image_count": 2, "image_count": 3}, 525000},
		{"wan3.0-video", map[string]float64{"seconds": 6.25}, 1562500},
		{"doubao-seedance-2-5-flash-261115", map[string]float64{"tokens": 600}, 4727},
	} {
		v, err := rates[tc.model].reserve(tc.facts)
		require.NoError(t, err)
		require.Equal(t, tc.want, v)
	}
	for _, facts := range []map[string]float64{nil, {"image_count": 3}, {"input_image_count": 1, "image_count": -1},
		{"input_image_count": 0, "image_count": math.Inf(1)}, {"input_image_count": 0, "image_count": math.NaN()},
		{"input_image_count": 0, "image_count": 1.5}, {"input_image_count": 0, "image_count": 1<<53 - 1},
	} {
		_, err := rates["image"].reserve(facts)
		require.Error(t, err)
	}
}

func TestNativeTariffLivePublicCoverage(t *testing.T) {
	if os.Getenv("WANLIU_TEST_PUBLIC_PRICING") != "1" {
		t.Skip("set WANLIU_TEST_PUBLIC_PRICING=1 to read the public Wanliu prices")
	}
	client := NewClient(Config{Currency: "CNY", Region: "cn", UpstreamBaseURL: "https://llmrouter.quukk.com"})
	// Replay one public snapshot through the client so price changes between
	// requests cannot invalidate the comparison with rc.52's own settlement.
	var prices nativePriceList
	var statusJSON json.RawMessage
	require.NoError(t, client.nativePublicJSON(t.Context(), "/api/pricing", &prices))
	require.NoError(t, client.nativePublicJSON(t.Context(), "/api/status", &statusJSON))
	var status struct {
		Data struct {
			QuotaPerUnit float64 `json:"quota_per_unit"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(statusJSON, &status))
	raw := string(statusJSON)
	rates, err := nativeTestClient(t, &prices, &raw).nativeTariffs(t.Context())
	require.NoError(t, err)
	rows := make(map[string]nativePriceRow)
	for _, row := range prices.Rows {
		rows[row.Model] = row
	}
	var maxRatio float64
	for _, raw := range prices.GroupRatios {
		ratio, err := strconv.ParseFloat(string(raw), 64)
		require.NoError(t, err)
		maxRatio = math.Max(maxRatio, ratio)
	}
	groups := map[string]string{
		"chat": `MiniMax-M2.5 ZHIPU/GLM-5.3-Flash deepseek-v4-1-flash-261017 deepseek-v4-1-flash-economy-261017
			deepseek-v4.1-flash-1017 glm-5 glm-5-3-flash-260828 glm-5.3 glm-5.3-flash k3 k3.1-pro k3.1-pro-highspeed
			kimi-for-coding-highspeed kimi-k2.5 kimi-k2.7-code kimi-k3-1-pro-261024 kimi-k3.1-pro kimi/kimi-k2.7-code
			kimi/kimi-k3.1-pro qwen-vl-ocr qwen3-vl-plus qwen3.5-plus qwen3.6-plus qwen3.7-plus qwen3.8-max
			qwen3.8-max-0902 vanchin/deepseek-v4-pro vanchin/deepseek-v4.1-flash-1017`,
		"image_generation": "qwen-image-3.0-pro",
		"video_generation": "wan3.0-video wan3.0-video-prime doubao-seedance-2-5-260628 doubao-seedance-2-5-flash-261115",
	}
	total := 0
	for operation, list := range groups {
		models := strings.Fields(list)
		for _, model := range models {
			t.Run(model, func(t *testing.T) {
				rate, ok := rates[model]
				require.True(t, ok, "expected a supported public price")
				require.Equal(t, operation, rate.Meter.Operation)
				q, err := rate.reserve(map[string]float64{"p": 1000, "c": 800, "seconds": 15, "tokens": 10000, "image_count": 2, "input_image_count": 1})
				require.NoError(t, err)
				require.Positive(t, q)
				require.Equal(t, rate.amount(1), rate.Meter.BaseAmountDecimal)

				expr := rows[model].Expr
				snap := billingexpr.BillingSnapshot{
					ExprString: expr, ExprHash: billingexpr.ExprHashString(expr), ExprVersion: billingexpr.ExprVersion(expr),
					GroupRatio: maxRatio, QuotaPerUnit: status.Data.QuotaPerUnit, TaskUsageBilling: operation != "chat",
				}
				scenarios := []billingexpr.TokenParams{
					{P: 1000, C: 800, Len: 1000},
					{CR: 1000, C: 800, Len: 1000},
					{CC: 1000, C: 800, Len: 1000},
					{CR: 1000, CC: 1000, C: 800, Len: 1000},
				}
				usage := map[string]any{"seconds": 15.0, "tokens": 10000.0, "image_count": 2.0, "input_image_count": 1.0,
					"output_image_type": "qima_output_2k", "video_input": "none", "served_model": model, "resolution": "1080P"}
				if strings.HasPrefix(model, "doubao-seedance") {
					usage["resolution"] = "1080p"
				}
				for _, params := range scenarios {
					actual, err := billingexpr.ComputeTieredQuotaWithRequest(&snap, params, billingexpr.RequestInput{Usage: usage})
					require.NoError(t, err)
					require.Positive(t, actual.ActualQuotaAfterGroup)
					require.GreaterOrEqual(t, q, int64(actual.ActualQuotaAfterGroup))
				}
			})
		}
		t.Logf("%s: %d", operation, len(models))
		total += len(models)
	}
	require.Equal(t, 33, total)
}

func TestNativeTariffKimiCacheBoundsAndRequestEstimate(t *testing.T) {
	status := nativeTestStatus
	prices := nativeTestPricing(`tier("standard", p * 1.78082191780822 + c * 9.31506849315068 + cr * 0.178082191780822 + cc * 1.78082191780822 + cc1h * 3.56164383561644)`)
	client := nativeTestClient(t, &prices, &status)
	rates, err := client.nativeTariffs(t.Context())
	require.NoError(t, err)
	rate := rates["test/Chat"]

	// Input bound uses cr + max(p, cc) = 0.178 + 1.781 = 1.959 (since
	// prepareNativeChat rejects 1h/12h cache TTL fields).
	bigSys := strings.Repeat("You are an expert software engineer assisting in a workspace. ", 1300)
	raw, err := json.Marshal(map[string]any{
		"model":      "kimi-k3.1-pro",
		"messages":   []map[string]any{{"role": "system", "content": bigSys}, {"role": "user", "content": "Reply OK only."}},
		"max_tokens": 32768,
		"stream":     true,
	})
	require.NoError(t, err)
	prepared, err := prepareNativeChat(raw)
	require.NoError(t, err)
	require.Greater(t, prepared.facts["p"], float64(18000))
	require.Less(t, prepared.facts["p"], float64(30000))

	q, err := rate.reserve(prepared.facts)
	require.NoError(t, err)
	// Tight sound bound for ~76KB + 32K output stays well under 460,000 quota (~1,340 credits).
	require.Less(t, q, int64(460000))

	// Realistic 100K-token (~400KB) payload stays well under 750,000 quota (~2,190 credits).
	hugeSys := strings.Repeat("You are an expert software engineer assisting in a workspace. ", 6500)
	raw100k, err := json.Marshal(map[string]any{
		"model":      "kimi-k3.1-pro",
		"messages":   []map[string]any{{"role": "system", "content": hugeSys}, {"role": "user", "content": "Reply OK only."}},
		"max_tokens": 32768,
		"stream":     true,
	})
	require.NoError(t, err)
	prep100k, err := prepareNativeChat(raw100k)
	require.NoError(t, err)
	q100k, err := rate.reserve(prep100k.facts)
	require.NoError(t, err)
	require.Less(t, q100k, int64(700000))
}

func TestNativeTariffLenTieredQwenVLPreHold(t *testing.T) {
	status := nativeTestStatus
	prices := nativeTestPricing(`len <= 32768 ? tier("32K", p * 0.136986301369863 + c * 1.36986301369863 + cc * 0.171232876712329 + cr * 0.0273972602739726) : len <= 131072 ? tier("128K", p * 0.205479452054795 + c * 2.05479452054795 + cc * 0.256849315068493 + cr * 0.0410958904109589) : tier("256K", p * 0.410958904109589 + c * 4.10958904109589 + cc * 0.513698630136986 + cr * 0.0821917808219178)`)
	client := nativeTestClient(t, &prices, &status)
	rates, err := client.nativeTariffs(t.Context())
	require.NoError(t, err)
	rate := rates["test/Chat"]

	q32k, err := rate.reserve(map[string]float64{"p": 5000, "c": 4096})
	require.NoError(t, err)
	q128k, err := rate.reserve(map[string]float64{"p": 50000, "c": 4096})
	require.NoError(t, err)
	q256k, err := rate.reserve(map[string]float64{"p": 150000, "c": 4096})
	require.NoError(t, err)

	// 32K tier must NOT pay the 3x 256K tier rate on small requests.
	require.Less(t, q32k, int64(9000))
	require.Less(t, q32k, q128k)
	require.Less(t, q128k, q256k)
}

func TestRatesForPublishedCatalogRetainsVerifiedRatesDuringTransientProbeFailure(t *testing.T) {
	status := nativeTestStatus
	prices := nativeTestPricing(`tier("standard", p * 0.2 + c * 1.0)`)
	failPricing := false
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/status", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(status))
	})
	mux.HandleFunc("GET /api/pricing", func(w http.ResponseWriter, r *http.Request) {
		if failPricing {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		_ = json.NewEncoder(w).Encode(&prices)
	})
	mux.HandleFunc("GET /api/log/self", func(w http.ResponseWriter, r *http.Request) {
		if failPricing {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		_, _ = w.Write([]byte(`{"success":true,"data":{"total":0,"items":[]}}`))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)

	client := NewClient(Config{
		UpstreamBaseURL:  srv.URL,
		NativeUsageToken: "test-usage-token",
		Currency:         "CNY",
		Region:           "cn",
	})
	initial, statusStr := client.availableNativeRates(t.Context())
	require.Equal(t, "ready", statusStr)
	require.Contains(t, initial, "test/Chat")
	published := []CatalogModel{{
		ModelID: "test/Chat",
		Routes: []CatalogRoute{{
			RouteID:           initial["test/Chat"].Meter.RouteID,
			Operation:         "chat",
			MeterVersion:      nativeQuotaMeter,
			RouterRateVersion: initial["test/Chat"].Meter.RouterRateVersion,
		}},
	}}

	// Expire normal TTL, trigger transient 429 on probe, and verify the
	// version-pinned tariff is retained within the grace window.
	failPricing = true
	client.mu.Lock()
	client.nativeRatesReadAt = client.nativeRatesReadAt.Add(-2 * publishedNativeRatesTTL)
	client.mu.Unlock()

	got := client.ratesForPublishedCatalog(t.Context(), published)
	require.Contains(t, got, "test/Chat")
	require.Equal(t, initial["test/Chat"].Meter.RouterRateVersion, got["test/Chat"].Meter.RouterRateVersion)
}
