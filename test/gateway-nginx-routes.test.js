import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const bridgeConf = readFileSync(new URL('../integrations/wanliu/bridge-location.conf', import.meta.url), 'utf8');
const edgeConf = readFileSync(new URL('../integrations/wanliu/native-edge-models.http.conf', import.meta.url), 'utf8');

function extractBridgeRegex() {
  const match = bridgeConf.match(/location\s+~\s+"([^"]+)"/);
  assert.ok(match, 'bridge-location.conf must define a regex location');
  return new RegExp(match[1]);
}

function extractEdgeRegexes() {
  const regexes = [];
  for (const match of edgeConf.matchAll(/"~([^"]+)"\s+1;/g)) {
    if (match[1].startsWith('^1:')) {
      regexes.push(new RegExp(match[1]));
    }
  }
  assert.ok(regexes.length > 0, 'native-edge-models.http.conf must define forwarding regexes');
  return regexes;
}

const sampleOcrTask = 'ocr_0123456789abcdef01234567';
const sampleVideoId = `video_${'a'.repeat(64)}`;

const allowedPaths = [
  '/v1/models',
  '/v1/chat/completions',
  '/v1/embeddings',
  '/v1/multimodal/embeddings',
  '/v1/rerank',
  '/v1/images/generations',
  '/v1/ocr',
  '/v1/ocr/parse',
  `/v1/ocr/${sampleOcrTask}`,
  `/v1/ocr/${sampleOcrTask}/document`,
  '/v1/audio/speech',
  '/v1/audio/transcriptions',
  '/v1/native/bailian/audio/speech',
  '/v1/videos',
  `/v1/videos/${sampleVideoId}`,
  `/v1/videos/${sampleVideoId}/content`,
  '/compatible-mode/v1/embeddings',
  '/api/v1/services/rerank/text-rerank/text-rerank',
  '/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding',
];

const blockedPaths = [
  '/v1/ocr/',
  '/v1/ocr/invalid',
  '/v1/ocr/ocr_short',
  `/v1/ocr/${sampleOcrTask}/other`,
  '/v1/ocr/../models',
  '/v1/audio/translations',
  '/v1/native/bailian/audio/other',
  '/api/internal/unihub/keys/sync',
  '/v1/admin',
];

test('bridge-location.conf routes OCR job polling, audio, and standard model endpoints with upload body limit', () => {
  const regex = extractBridgeRegex();
  assert.match(bridgeConf, /client_max_body_size\s+35m;/);

  for (const path of allowedPaths) {
    assert.equal(regex.test(path), true, `bridge-location should match ${path}`);
    assert.equal(regex.test(`/llmrouter${path}`), true, `bridge-location should match /llmrouter${path}`);
  }
  for (const path of blockedPaths) {
    assert.equal(regex.test(path), false, `bridge-location should reject ${path}`);
    assert.equal(regex.test(`/llmrouter${path}`), false, `bridge-location should reject /llmrouter${path}`);
  }
});

test('native-edge-models.http.conf forwards OCR job polling and audio endpoints for uh_live_ keys', () => {
  const regexes = extractEdgeRegexes();
  const matches = (path) => regexes.some((re) => re.test(`1:${path}`));

  for (const path of allowedPaths) {
    assert.equal(matches(path), true, `native-edge-models should forward ${path}`);
  }
  for (const path of blockedPaths) {
    assert.equal(matches(path), false, `native-edge-models should not forward ${path}`);
  }
});
