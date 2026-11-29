package unihub

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/ledongthuc/pdf"
)

const paddleModel = "PaddleOCR-VL-1.6"
const paddleOrigin = "https://paddleocr.aistudio-app.com"
const paddleJobsPath = "/api/v2/ocr/jobs"

func (cfg Config) usesPaddleJobs() bool {
	return cfg.OCRUpstreamBaseURL == paddleOrigin && cfg.OCRUpstreamPath == paddleJobsPath
}

// AI Studio accepts file uploads. Count local pages before reserving, then verify
// the completed job and its separately downloaded artifact before settlement.
func preparePaddleUpload(raw []byte, pages int64) (body []byte, contentType string, err error) {
	var in struct {
		Document string `json:"document"`
	}
	if json.Unmarshal(raw, &in) != nil {
		return nil, "", errUnboundedRequest
	}
	header, encoded, ok := strings.Cut(in.Document, ",")
	if !ok {
		return nil, "", errUnboundedRequest
	}
	file, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil || len(file) == 0 {
		return nil, "", errUnboundedRequest
	}
	var name string
	switch header {
	case "data:application/pdf;base64":
		// The PDF reader can panic on malformed cross references and page trees.
		defer func() {
			if recover() != nil {
				body, contentType, err = nil, "", errUnboundedRequest
			}
		}()
		reader, err := pdf.NewReader(bytes.NewReader(file), int64(len(file)))
		if err != nil || int64(reader.NumPage()) != pages || !paddlePDFPagesMatch(reader, pages) {
			return nil, "", errUnboundedRequest
		}
		name = "document.pdf"
	case "data:image/png;base64", "data:image/jpeg;base64":
		cfg, format, err := image.DecodeConfig(bytes.NewReader(file))
		if err != nil || header != "data:image/"+format+";base64" || pages != 1 || cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > 32_000_000 {
			return nil, "", errUnboundedRequest
		}
		name = "document." + format
	default:
		return nil, "", errUnboundedRequest
	}
	var out bytes.Buffer
	writer := multipart.NewWriter(&out)
	if err = writer.WriteField("model", paddleModel); err != nil {
		return nil, "", err
	}
	if err = writer.WriteField("optionalPayload", "{}"); err != nil {
		return nil, "", err
	}
	part, err := writer.CreateFormFile("file", name)
	if err != nil {
		return nil, "", err
	}
	if _, err = part.Write(file); err != nil {
		return nil, "", err
	}
	if err = writer.Close(); err != nil {
		return nil, "", err
	}
	return out.Bytes(), writer.FormDataContentType(), nil
}

// Walk the page tree as well as checking the PDF's declared count. Bound both
// depth and work so malformed or self-referential documents fail before upload.
func paddlePDFPagesMatch(reader *pdf.Reader, count int64) bool {
	type entry struct {
		value pdf.Value
		depth int
	}
	pending := []entry{{reader.Trailer().Key("Root").Key("Pages"), 0}}
	var pages int64
	budget := int(count)*16 + 64
	for len(pending) > 0 {
		budget--
		last := len(pending) - 1
		item := pending[last]
		pending = pending[:last]
		if budget < 0 || item.depth > 64 {
			return false
		}
		switch item.value.Key("Type").Name() {
		case "Page":
			pages++
			if pages > count {
				return false
			}
		case "Pages":
			kids := item.value.Key("Kids")
			if kids.Len() < 1 || kids.Len() > budget-len(pending) {
				return false
			}
			for i := 0; i < kids.Len(); i++ {
				pending = append(pending, entry{kids.Index(i), item.depth + 1})
			}
		default:
			return false
		}
	}
	return pages == count
}

type paddleEnvelope struct {
	Code *int `json:"code"`
	Data struct {
		ID       string `json:"jobId"`
		State    string `json:"state"`
		Progress struct {
			Total     int64 `json:"totalPages"`
			Extracted int64 `json:"extractedPages"`
		} `json:"extractProgress"`
		Result struct {
			URL string `json:"jsonUrl"`
		} `json:"resultUrl"`
	} `json:"data"`
}

func readPaddleEnvelope(client *http.Client, req *http.Request) (paddleEnvelope, error) {
	var env paddleEnvelope
	resp, err := client.Do(req)
	if err != nil {
		return env, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, (64<<10)+1))
	if err != nil || len(body) > 64<<10 || resp.StatusCode != 200 || json.Unmarshal(body, &env) != nil || env.Code == nil || *env.Code != 0 {
		return env, errNativeUsage
	}
	return env, nil
}

// AI Studio rotates result shards within its Beijing object-storage bucket pool.
var paddleResultHost = regexp.MustCompile(`^paddleocr-store(-([1-9]|[12][0-9]|30))?[.]bj[.]bcebos[.]com$`)

func trustedPaddleArtifact(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || u.Fragment != "" {
		return false
	}
	return paddleResultHost.MatchString(u.Host)
}

func (client *Client) runPaddleJob(req *http.Request, reserved int64, holdID, dispatchRef string) (*http.Response, error) {
	ctx, cancel := context.WithTimeout(req.Context(), 240*time.Second)
	defer cancel()
	created, err := readPaddleEnvelope(client.upstreamClient, req.WithContext(ctx))
	if err != nil || !nativeIDPattern.MatchString(created.Data.ID) || strings.ContainsAny(created.Data.ID, "/") || created.Data.ID == "." || created.Data.ID == ".." {
		return nil, errNativeUsage
	}
	id := created.Data.ID
	log.Printf("UniHub PaddleOCR dispatch hold=%s upstreamRef=%s job=%s", holdID, dispatchRef, id)
	for {
		query, err := http.NewRequestWithContext(ctx, http.MethodGet, paddleOrigin+paddleJobsPath+"/"+url.PathEscape(id), nil)
		if err != nil {
			return nil, err
		}
		query.Header.Set("Authorization", req.Header.Get("Authorization"))
		state, err := readPaddleEnvelope(client.upstreamClient, query)
		if err != nil || (state.Data.ID != "" && state.Data.ID != id) {
			return nil, errNativeUsage
		}
		switch strings.ToLower(state.Data.State) {
		case "done":
			total := state.Data.Progress.Total
			if total < 1 || total > reserved || state.Data.Progress.Extracted != total || !trustedPaddleArtifact(state.Data.Result.URL) {
				return nil, errNativeUsage
			}
			get, err := http.NewRequestWithContext(ctx, http.MethodGet, state.Data.Result.URL, nil)
			if err != nil {
				return nil, err
			}
			resp, err := client.upstreamClient.Do(get)
			if err != nil {
				return nil, err
			}
			defer resp.Body.Close()
			body, err := boundedProductionResponseBody(resp.Body, "ocr_parse")
			if resp.StatusCode != 200 || err != nil {
				return nil, errNativeUsage
			}
			return paddleResult(id, total, body)
		case "pending", "running":
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(2 * time.Second):
			}
		default:
			return nil, errNativeUsage
		}
	}
}

func paddleResult(id string, total int64, raw []byte) (*http.Response, error) {
	var pages []json.RawMessage
	var markdown []string
	decoder := json.NewDecoder(bytes.NewReader(raw))
	for {
		var record struct {
			Code   *int `json:"errorCode"`
			Result struct {
				Layout []json.RawMessage `json:"layoutParsingResults"`
			} `json:"result"`
		}
		err := decoder.Decode(&record)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil || record.Code == nil || *record.Code != 0 || len(record.Result.Layout) == 0 || int64(len(pages)+len(record.Result.Layout)) > total {
			return nil, errNativeUsage
		}
		for _, page := range record.Result.Layout {
			var layout struct {
				PrunedResult struct {
					Blocks []struct {
						Content string `json:"block_content"`
					} `json:"parsing_res_list"`
				} `json:"prunedResult"`
				Markdown struct {
					Text *string `json:"text"`
				} `json:"markdown"`
			}
			if json.Unmarshal(page, &layout) != nil || layout.Markdown.Text == nil {
				return nil, errNativeUsage
			}
			pages = append(pages, page)
			text := *layout.Markdown.Text
			if strings.TrimSpace(text) == "" {
				var blocks []string
				for _, block := range layout.PrunedResult.Blocks {
					if block.Content != "" {
						blocks = append(blocks, block.Content)
					}
				}
				text = strings.Join(blocks, "\n\n")
			}
			markdown = append(markdown, text)
		}
	}
	if int64(len(pages)) != total {
		return nil, errNativeUsage
	}
	body, err := json.Marshal(map[string]any{"request_id": id, "model": paddleModel, "pages": pages, "markdown": strings.Join(markdown, "\n\n"), "usage": map[string]int64{"pages": total}})
	if err != nil {
		return nil, err
	}
	h := make(http.Header)
	h.Set(common.RequestIdKey, id)
	h.Set("Content-Type", "application/json")
	return &http.Response{StatusCode: 200, Header: h, Body: io.NopCloser(bytes.NewReader(body))}, nil
}
