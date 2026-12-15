-- Wanliu CN. Ensure the canonical deepseek-flash model routes to DeepSeek V4.1
-- Flash 1214 across all enabled 1214 channels and removes any stale 1017 / V4.0
-- flash mapping.
BEGIN;
DO $migration$
DECLARE
    ch RECORD;
    mapping jsonb;
    upstream text;
    canonical constant text := 'deepseek-flash';
    candidates constant text[] := ARRAY[
        'deepseek-v4.1-flash-1214',
        'deepseek-v4-1-flash-261214',
        'vanchin/deepseek-v4.1-flash-1214'
    ];
    matched_count int := 0;
BEGIN
    FOR ch IN
        SELECT * FROM channels
        WHERE status = 1
          AND string_to_array(models, ',') && candidates
        FOR UPDATE
    LOOP
        upstream := NULL;
        SELECT c INTO upstream
        FROM unnest(candidates) AS c
        WHERE c = ANY(string_to_array(ch.models, ','))
          AND EXISTS (
              SELECT 1 FROM abilities
              WHERE channel_id = ch.id AND model = c AND enabled
          )
        LIMIT 1;

        IF upstream IS NULL THEN
            CONTINUE;
        END IF;

        matched_count := matched_count + 1;
        mapping := coalesce(nullif(ch.model_mapping, '')::jsonb, '{}'::jsonb);

        UPDATE channels SET
          models = CASE
            WHEN canonical = ANY(string_to_array(models, ',')) THEN models
            ELSE models || ',' || canonical
          END,
          model_mapping = (mapping || jsonb_build_object(canonical, upstream))::text
        WHERE id = ch.id;

        DELETE FROM abilities
        WHERE channel_id = ch.id AND model = canonical;

        INSERT INTO abilities ("group", model, channel_id, enabled, priority, weight, tag)
          SELECT "group", canonical, channel_id, enabled, priority, weight, tag
          FROM abilities
          WHERE channel_id = ch.id AND model = upstream
          ON CONFLICT ("group", model, channel_id) DO NOTHING;
    END LOOP;

    IF matched_count = 0 THEN
        RAISE EXCEPTION 'No enabled DeepSeek V4.1 Flash 1214 channel found for %', canonical;
    END IF;
END
$migration$;
COMMIT;
