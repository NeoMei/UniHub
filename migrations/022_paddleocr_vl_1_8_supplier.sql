-- Stage 22: Sync Baidu AI Studio PaddleOCR supplier route/model metadata to PaddleOCR-VL-1.8 while retaining 1.6/vl historical hold attribution.

UPDATE supplier_accounts
SET collector_config_json = jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            COALESCE(collector_config_json, '{}'::jsonb),
            '{routePrefixes}',
            '["baidu:paddleocr"]'::jsonb,
            true
          ),
          '{routeIds}',
          '["baidu:PaddleOCR-VL-1.8", "baidu:PaddleOCR-VL-1.6", "baidu:paddleocr-vl"]'::jsonb,
          true
        ),
        '{modelIds}',
        '["PaddleOCR-VL-1.8", "PaddleOCR-VL-1.6", "paddleocr-vl"]'::jsonb,
        true
      ),
      '{exclusiveRoutes}',
      '["PaddleOCR-VL-1.8 (全平台唯一 PDF/图片文档解析上游)"]'::jsonb,
      true
    ),
    updated_at = statement_timestamp()
WHERE slug = 'baidu-paddleocr';
