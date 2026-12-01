-- Add the native Kimi K2.7 Code channel to the canonical ID alongside Bailian.
BEGIN;
DO $migration$
DECLARE
    target channels%ROWTYPE;
    mapping jsonb;
    canonical constant text := 'kimi-k2.7-code';
    upstream constant text := 'kimi-for-coding-highspeed';
BEGIN
    SELECT * INTO STRICT target FROM channels
      WHERE name = 'Kimi Coding Plan' AND type = 58 FOR UPDATE;
    mapping := coalesce(nullif(target.model_mapping, '')::jsonb, '{}'::jsonb);
    IF target.status <> 1 OR NOT (upstream = ANY(string_to_array(target.models, ',')))
       OR coalesce(mapping->>upstream, upstream) <> upstream
       OR coalesce(mapping->>canonical, upstream) <> upstream
       OR NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(target.settings::jsonb->'advanced_custom'->'advanced_routes') route
           WHERE route->>'incoming_path' = '/v1/chat/completions'
             AND route->>'upstream_path' = '/coding/v1/chat/completions'
             AND coalesce(route->'models', '[]'::jsonb) = '[]'::jsonb
       ) THEN
        RAISE EXCEPTION 'Kimi channel configuration has changed; recheck the binding';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM abilities WHERE channel_id = target.id AND model = upstream AND enabled) THEN
        RAISE EXCEPTION 'Source model has no enabled routing ability';
    END IF;

    UPDATE channels SET
      models = CASE WHEN canonical = ANY(string_to_array(models, ',')) THEN models ELSE models || ',' || canonical END,
      model_mapping = (mapping || jsonb_build_object(canonical, upstream))::text
      WHERE id = target.id;

    INSERT INTO abilities ("group",model,channel_id,enabled,priority,weight,tag)
      SELECT "group",canonical,channel_id,enabled,priority,weight,tag
      FROM abilities WHERE channel_id = target.id AND model = upstream
      ON CONFLICT ("group",model,channel_id) DO NOTHING;
    IF EXISTS (
        (SELECT "group",enabled,priority,weight,tag FROM abilities WHERE channel_id = target.id AND model = upstream)
        EXCEPT
        (SELECT "group",enabled,priority,weight,tag FROM abilities WHERE channel_id = target.id AND model = canonical)
    ) OR EXISTS (
        (SELECT "group",enabled,priority,weight,tag FROM abilities WHERE channel_id = target.id AND model = canonical)
        EXCEPT
        (SELECT "group",enabled,priority,weight,tag FROM abilities WHERE channel_id = target.id AND model = upstream)
    ) THEN
        RAISE EXCEPTION 'Existing canonical ability differs from the verified source ability';
    END IF;
END
$migration$;
COMMIT;
