package unihub

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"github.com/expr-lang/expr/ast"
	"github.com/expr-lang/expr/parser"
	"github.com/shopspring/decimal"
)

// Each coefficient bounds one native charge dimension after quota conversion.
// For a conditional, each coefficient can come from the more expensive branch.
type nativeRates map[string]decimal.Decimal

type nativeLenTier struct {
	maxLen    decimal.Decimal
	inclusive bool
	rates     nativeRates
}

type nativeTariff struct {
	Meter     routeMeter
	unitPrice decimal.Decimal
	rates     nativeRates
	lenTiers  []nativeLenTier
}

func (t nativeTariff) amount(quota int64) string {
	return t.unitPrice.Mul(decimal.NewFromInt(quota)).String()
}

func (t nativeTariff) activeRates(facts map[string]float64) nativeRates {
	if len(t.lenTiers) == 0 {
		return t.rates
	}
	p, pOK := facts["p"]
	c, cOK := facts["c"]
	if !pOK || !cOK || math.IsNaN(p) || math.IsNaN(c) || p < 0 || c < 0 ||
		p > 1<<53-1 || c > 1<<53-1 || p != math.Trunc(p) || c != math.Trunc(c) {
		return t.rates
	}
	// Actual provider `len` (prompt_tokens, or even total_tokens) is strictly
	// upper-bounded by p + c (prompt upper bound + hard max_tokens cap).
	lenBound := decimal.NewFromFloat(p).Add(decimal.NewFromFloat(c))
	for _, tier := range t.lenTiers {
		if (tier.inclusive && lenBound.LessThanOrEqual(tier.maxLen)) ||
			(!tier.inclusive && lenBound.LessThan(tier.maxLen)) {
			return tier.rates
		}
	}
	return t.rates
}

func (t nativeTariff) reserve(facts map[string]float64) (int64, error) {
	quota := decimal.Zero
	for dimension, rate := range t.activeRates(facts) {
		fact := dimension
		switch dimension {
		case "cr", "cc", "cc1h", "cc12h":
			fact = "p" // Each cache category is independently bounded by total input.
		}
		v, ok := facts[fact]
		if !ok || math.IsNaN(v) || v < 0 || v > 1<<53-1 || (fact != "seconds" && v != math.Trunc(v)) {
			return 0, fmt.Errorf("invalid native reserve fact %s", fact)
		}
		quota = quota.Add(rate.Mul(decimal.NewFromFloat(v)))
	}
	bound := quota.Ceil().BigInt()
	if bound.Sign() <= 0 || !bound.IsInt64() {
		return 0, errors.New("native quota bound out of range")
	}
	return bound.Int64(), nil
}

type nativeUsageField struct {
	Type string   `json:"type"`
	Unit string   `json:"unit"`
	Enum []string `json:"enum"`
}

type nativePriceRow struct {
	Model     string                      `json:"model_name"`
	Mode      string                      `json:"billing_mode"`
	Expr      string                      `json:"billing_expr"`
	Groups    []string                    `json:"enable_groups"`
	Endpoints []string                    `json:"supported_endpoint_types"`
	Schema    map[string]nativeUsageField `json:"billing_usage_schema"`
	Variants  []json.RawMessage           `json:"billing_plugin_variants"`
}

type nativeEndpoint struct {
	Method string `json:"method"`
	Path   string `json:"path"`
}

type nativePriceList struct {
	Success     bool                       `json:"success"`
	Rows        []nativePriceRow           `json:"data"`
	GroupRatios map[string]json.RawMessage `json:"group_ratio"`
	Endpoints   map[string]nativeEndpoint  `json:"supported_endpoint"`
}

// Bound decimal length and exponent before allocating arbitrary-precision numbers.
var nativeNumberPattern = regexp.MustCompile(`^(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]{1,2})?$`)

func nativeNumber(s string) (decimal.Decimal, bool) {
	if len(s) > 64 || !nativeNumberPattern.MatchString(s) {
		return decimal.Zero, false
	}
	d, err := decimal.NewFromString(s)
	return d, err == nil
}

func (c *Client) nativeTariffs(ctx context.Context) (map[string]nativeTariff, error) {
	var status struct {
		Success bool `json:"success"`
		Data    struct {
			Quota json.RawMessage `json:"quota_per_unit"`
			FX    json.RawMessage `json:"usd_exchange_rate"`
		} `json:"data"`
	}
	if err := c.nativePublicJSON(ctx, "/api/status", &status); err != nil {
		return nil, err
	}
	quota, qOK := nativeNumber(string(status.Data.Quota))
	fx, fxOK := nativeNumber(string(status.Data.FX))
	if !status.Success || !qOK || !quota.IsPositive() || !fxOK || !fx.IsPositive() {
		return nil, errors.New("invalid native quota or exchange rate")
	}
	currencyPerUSD := decimal.NewFromInt(1)
	switch c.cfg.Currency {
	case "CNY":
		currencyPerUSD = fx
	case "USD":
	default:
		return nil, errors.New("unsupported native tariff currency")
	}
	// UniHub's ledger accepts up to twelve fractional places.
	unitPrice, remainder := currencyPerUSD.QuoRem(quota, 12)
	if !remainder.IsZero() || !unitPrice.IsPositive() || len(unitPrice.String()) > 64 {
		return nil, errors.New("native quota price is not representable in the ledger")
	}

	var prices nativePriceList
	if err := c.nativePublicJSON(ctx, "/api/pricing", &prices); err != nil {
		return nil, err
	}
	if !prices.Success || prices.Rows == nil || len(prices.GroupRatios) == 0 {
		return nil, errors.New("incomplete native price list")
	}
	groupMax := decimal.NewFromInt(1) // rc.52's fallback for a group with no override.
	groups := make(map[string]string, len(prices.GroupRatios))
	for name, raw := range prices.GroupRatios {
		ratio, ok := nativeNumber(string(raw))
		if !ok || strings.TrimSpace(name) == "" {
			return nil, errors.New("invalid native group ratio")
		}
		groups[name] = ratio.String()
		groupMax = decimal.Max(groupMax, ratio)
	}

	tariffs := make(map[string]nativeTariff)
	seen := make(map[string]bool)
	for _, row := range prices.Rows {
		if seen[row.Model] {
			delete(tariffs, row.Model) // A duplicate model cannot pin a unique tariff.
			continue
		}
		seen[row.Model] = true
		if !row.supported(groups) {
			continue
		}
		operation := row.operation(prices.Endpoints)
		rates, lenTiers := row.upperRatesWithLenTiers(operation)
		if len(rates) == 0 {
			continue
		}
		scale := quota.Mul(groupMax)
		if operation == "chat" {
			scale = scale.Shift(-6) // Chat prices are USD per million tokens. Task expressions yield USD.
		}
		for key, rate := range rates {
			rates[key] = rate.Mul(scale)
		}
		for i := range lenTiers {
			for key, rate := range lenTiers[i].rates {
				lenTiers[i].rates[key] = rate.Mul(scale)
			}
		}
		slices.Sort(row.Groups)
		slices.Sort(row.Endpoints)
		// Use semantic row fields. rc.52 attaches an unrelated global pricing_version
		// marker to whichever row happens to be first in its map iteration.
		pin, err := json.Marshal([]any{row, groups, quota.String(), fx.String(), c.cfg.Currency, operation})
		if err != nil {
			return nil, err
		}
		digest := sha256.Sum256(pin)
		modelHash := sha256.Sum256([]byte(row.Model))
		tariffs[row.Model] = nativeTariff{
			Meter: routeMeter{
				RouteID: "native:" + hex.EncodeToString(modelHash[:16]), ModelID: row.Model,
				Operation: operation, Unit: "网关消费额度", MinBillableQty: "1",
				MeterVersion: "m_native_quota_v1", RouterRateVersion: hex.EncodeToString(digest[:]),
				BaseAmountDecimal: unitPrice.String(),
			},
			unitPrice: unitPrice, rates: rates, lenTiers: lenTiers,
		}
	}
	return tariffs, nil
}

// Price metadata is public. Keep this independent of the authenticated model and log requests.
func (c *Client) nativePublicJSON(ctx context.Context, path string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.cfg.UpstreamBaseURL+path, nil)
	if err != nil {
		return fmt.Errorf("invalid native metadata URL for %s", path)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("native metadata unavailable at %s", path)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("native metadata at %s returned HTTP %d", path, resp.StatusCode)
	}
	const limit = 8 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(body) > limit || json.Unmarshal(body, dst) != nil {
		return fmt.Errorf("invalid native metadata at %s", path)
	}
	return nil
}

func (r nativePriceRow) supported(groups map[string]string) bool {
	if r.Model == "" || len(r.Model) > 128 || strings.TrimSpace(r.Model) != r.Model || strings.ContainsRune(r.Model, 0) ||
		r.Mode != "tiered_expr" || r.Expr == "" || len(r.Expr) > 4096 || len(r.Groups) == 0 || len(r.Variants) != 0 {
		return false
	}
	for _, group := range r.Groups {
		if group != "all" && groups[group] == "" {
			return false
		}
	}
	return true
}

func (r nativePriceRow) operation(endpoints map[string]nativeEndpoint) string {
	has := func(name, path string) bool {
		return slices.Contains(r.Endpoints, name) && endpoints[name] == (nativeEndpoint{Method: "POST", Path: path})
	}
	chat := has("openai", "/v1/chat/completions")
	// These four rc.52 plugins implement /v1/videos even when model pricing
	// reports only the channel's generic OpenAI endpoint. An arbitrary task
	// charging for seconds or tokens does not establish a video protocol.
	switch r.Model {
	case "wan3.0-video", "wan3.0-video-prime", "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115":
		if chat || has("openai-video", "/v1/videos") {
			return "video_generation"
		}
	default:
		if has("image-generation", "/v1/images/generations") {
			return "image_generation"
		}
		if has("audio-speech", "/v1/audio/speech") {
			return "speech"
		}
		if has("audio-transcriptions", "/v1/audio/transcriptions") {
			return "transcription"
		}
		if chat && len(r.Schema) == 0 {
			return "chat"
		}
	}
	return ""
}

type nativeBoundExpr struct {
	source []rune // expr AST locations count runes.
	schema map[string]nativeUsageField
	op     string
}

type nativeLenCheck struct {
	maxLen    decimal.Decimal
	inclusive bool
}

func reduceOperationRates(r nativePriceRow, operation string, rates nativeRates) nativeRates {
	// Require actual charge terms in addition to the relay protocol. A
	// prompt-only embedding or rerank expression cannot establish chat.
	switch operation {
	case "chat":
		if !rates["p"].IsPositive() || !rates["c"].IsPositive() {
			return nil
		}
		// prepareNativeChat only dispatches OpenAI /v1/chat/completions
		// payloads and strictly rejects Anthropic cache_control (1h) and OpenAI
		// prompt_cache_retention (12h), so cc1h and cc12h cannot be triggered.
		// Standard input tokens partition across prompt (p), cache read (cr),
		// and short cache write (cc). Because unadjusted OpenAI prefix counts
		// can report cr alongside cc (with p clamped to 0), bound input by
		// cr + max(p, cc).
		return nativeRates{
			"p": rates["cr"].Add(decimal.Max(rates["p"], rates["cc"])),
			"c": rates["c"],
		}
	case "image_generation":
		if !rates["image_count"].IsPositive() {
			return nil
		}
	case "video_generation":
		fact := "tokens"
		if r.Model == "wan3.0-video" || r.Model == "wan3.0-video-prime" {
			fact = "seconds"
		}
		if len(rates) != 1 || !rates[fact].IsPositive() {
			return nil
		}
	}
	return rates
}

func (r nativePriceRow) upperRates(operation string) nativeRates {
	rates, _ := r.upperRatesWithLenTiers(operation)
	return rates
}

func (r nativePriceRow) upperRatesWithLenTiers(operation string) (nativeRates, []nativeLenTier) {
	if operation == "" {
		return nil, nil
	}
	src := strings.TrimPrefix(r.Expr, "v1:")
	tree, err := parser.Parse(src)
	if err != nil {
		return nil, nil
	}
	b := nativeBoundExpr{[]rune(src), r.Schema, operation}
	// Always validate every branch of the AST globally first.
	global := reduceOperationRates(r, operation, b.ratesWithLenBound(tree.Node, nil))
	if len(global) == 0 {
		return nil, nil
	}
	if operation != "chat" {
		return global, nil
	}
	checks := b.collectLenChecks(tree.Node)
	if len(checks) == 0 {
		return global, nil
	}
	slices.SortFunc(checks, func(a, b nativeLenCheck) int {
		if cmp := a.maxLen.Cmp(b.maxLen); cmp != 0 {
			return cmp
		}
		if a.inclusive == b.inclusive {
			return 0
		}
		if !a.inclusive {
			return -1
		}
		return 1
	})
	tiers := make([]nativeLenTier, 0, len(checks))
	for _, chk := range checks {
		if len(tiers) > 0 && tiers[len(tiers)-1].maxLen.Equal(chk.maxLen) && tiers[len(tiers)-1].inclusive == chk.inclusive {
			continue
		}
		tierRates := reduceOperationRates(r, operation, b.ratesWithLenBound(tree.Node, &chk))
		if len(tierRates) == 0 {
			continue
		}
		tiers = append(tiers, nativeLenTier{maxLen: chk.maxLen, inclusive: chk.inclusive, rates: tierRates})
	}
	return global, tiers
}

func (b nativeBoundExpr) lenUpperBound(n ast.Node) (nativeLenCheck, bool) {
	c, ok := n.(*ast.BinaryNode)
	if !ok || (c.Operator != "<=" && c.Operator != "<") {
		return nativeLenCheck{}, false
	}
	id, ok := c.Left.(*ast.IdentifierNode)
	if !ok || id.Value != "len" {
		return nativeLenCheck{}, false
	}
	threshold, ok := b.number(c.Right)
	if !ok || !threshold.IsPositive() {
		return nativeLenCheck{}, false
	}
	return nativeLenCheck{maxLen: threshold, inclusive: c.Operator == "<="}, true
}

func (b nativeBoundExpr) collectLenChecks(n ast.Node) []nativeLenCheck {
	var out []nativeLenCheck
	switch a := n.(type) {
	case *ast.ConditionalNode:
		if a.Ternary {
			if chk, ok := b.lenUpperBound(a.Cond); ok {
				out = append(out, chk)
			}
			out = append(out, b.collectLenChecks(a.Exp1)...)
			out = append(out, b.collectLenChecks(a.Exp2)...)
		}
	case *ast.BinaryNode:
		out = append(out, b.collectLenChecks(a.Left)...)
		out = append(out, b.collectLenChecks(a.Right)...)
	default:
		_, args := nativeCall(n)
		for _, arg := range args {
			out = append(out, b.collectLenChecks(arg)...)
		}
	}
	return out
}

func (chk nativeLenCheck) guarantees(cond nativeLenCheck) bool {
	if cond.inclusive {
		return chk.maxLen.LessThanOrEqual(cond.maxLen)
	}
	return chk.maxLen.LessThan(cond.maxLen) || (!chk.inclusive && chk.maxLen.Equal(cond.maxLen))
}

func nativeCall(n ast.Node) (string, []ast.Node) {
	switch a := n.(type) {
	case *ast.CallNode:
		if id, ok := a.Callee.(*ast.IdentifierNode); ok {
			return id.Value, a.Arguments
		}
	case *ast.BuiltinNode:
		return a.Name, a.Arguments
	}
	return "", nil
}

func nativeStringArg(n ast.Node) (string, string) {
	name, args := nativeCall(n)
	if len(args) == 1 {
		if s, ok := args[0].(*ast.StringNode); ok && s.Value != "" {
			return name, s.Value
		}
	}
	return "", ""
}

func (b nativeBoundExpr) number(n ast.Node) (decimal.Decimal, bool) {
	switch n.(type) {
	case *ast.IntegerNode, *ast.FloatNode:
		loc := n.Location()
		return nativeNumber(string(b.source[loc.From:loc.To]))
	}
	return decimal.Zero, false
}

// Accept the rc.52 tier predicates. Both sides of a tier are priced, so a
// reserve never depends on predicting a cache hit, wall clock, or provider decision.
func (b nativeBoundExpr) condition(n ast.Node) bool {
	c, ok := n.(*ast.BinaryNode)
	if !ok {
		return false
	}
	switch c.Operator {
	case "&&", "||":
		return b.condition(c.Left) && b.condition(c.Right)
	case "==", "!=", "<", "<=", ">", ">=":
	default:
		return false
	}
	name, key := nativeStringArg(c.Left)
	if b.op != "chat" {
		v, ok := c.Right.(*ast.StringNode)
		return name == "u" && ok && (c.Operator == "==" || c.Operator == "!=") && slices.Contains(b.schema[key].Enum, v.Value)
	}
	if name == "param" {
		_, nilValue := c.Right.(*ast.NilNode)
		return nilValue && (c.Operator == "==" || c.Operator == "!=")
	}
	_, numeric := b.number(c.Right)
	if id, ok := c.Left.(*ast.IdentifierNode); ok {
		return numeric && (id.Value == "len" || id.Value == "cc")
	}
	return numeric && (name == "hour" || name == "weekday")
}

func (b nativeBoundExpr) dimension(n ast.Node) string {
	if b.op == "chat" {
		if id, ok := n.(*ast.IdentifierNode); ok {
			switch id.Value {
			case "p", "c", "cr", "cc", "cc1h", "cc12h":
				return id.Value
			}
		}
		return ""
	}
	name, key := nativeStringArg(n)
	field := b.schema[key]
	if name != "u" || field.Type != "number" {
		return ""
	}
	if b.op == "image_generation" && (key == "image_count" || key == "input_image_count") && field.Unit == "count" {
		return key
	}
	if b.op == "video_generation" && (key == "seconds" && field.Unit == "second" || key == "tokens" && field.Unit == "token") {
		return key
	}
	return ""
}

func (b nativeBoundExpr) coefficient(n ast.Node) (decimal.Decimal, bool) {
	if c, ok := n.(*ast.ConditionalNode); ok && c.Ternary && b.condition(c.Cond) {
		x, xOK := b.coefficient(c.Exp1)
		y, yOK := b.coefficient(c.Exp2)
		return decimal.Max(x, y), xOK && yOK
	}
	d, ok := b.number(n)
	return d, ok && d.IsPositive()
}

func combineNativeRates(x, y nativeRates, maximum bool) nativeRates {
	if x == nil || y == nil {
		return nil
	}
	for key, v := range y {
		if maximum {
			x[key] = decimal.Max(x[key], v)
		} else {
			x[key] = x[key].Add(v)
		}
	}
	return x
}

// Translate the recognized positive linear price algebra to quota bounds.
// Unrecognized nodes (including in predicates or unselected branches) reject the row.
func (b nativeBoundExpr) rates(n ast.Node) nativeRates {
	return b.ratesWithLenBound(n, nil)
}

func (b nativeBoundExpr) ratesWithLenBound(n ast.Node, maxLen *nativeLenCheck) nativeRates {
	switch a := n.(type) {
	case *ast.ConditionalNode:
		if a.Ternary && b.condition(a.Cond) {
			if maxLen != nil {
				if cond, ok := b.lenUpperBound(a.Cond); ok && maxLen.guarantees(cond) {
					return b.ratesWithLenBound(a.Exp1, maxLen)
				}
			}
			return combineNativeRates(b.ratesWithLenBound(a.Exp1, maxLen), b.ratesWithLenBound(a.Exp2, maxLen), true)
		}
	case *ast.BinaryNode:
		switch a.Operator {
		case "+":
			return combineNativeRates(b.ratesWithLenBound(a.Left, maxLen), b.ratesWithLenBound(a.Right, maxLen), false)
		case "*":
			dimension, coefficient := a.Left, a.Right
			if b.dimension(dimension) == "" {
				dimension, coefficient = coefficient, dimension
			}
			key := b.dimension(dimension)
			v, ok := b.coefficient(coefficient)
			if key != "" && ok {
				return nativeRates{key: v}
			}
		case "/":
			divisor, ok := b.number(a.Right)
			if ok && divisor.Equal(decimal.NewFromInt(1_000_000)) {
				rates := b.ratesWithLenBound(a.Left, maxLen)
				for key, value := range rates {
					rates[key] = value.Shift(-6)
				}
				return rates
			}
		}
	default:
		if key := b.dimension(n); key != "" {
			return nativeRates{key: decimal.NewFromInt(1)}
		}
		name, args := nativeCall(n)
		if len(args) != 2 {
			return nil
		}
		switch name {
		case "tier":
			if label, ok := args[0].(*ast.StringNode); ok && label.Value != "" {
				return b.ratesWithLenBound(args[1], maxLen)
			}
		case "max":
			return combineNativeRates(b.ratesWithLenBound(args[0], maxLen), b.ratesWithLenBound(args[1], maxLen), true)
		}
	}
	return nil
}
