-- Estado do registro no último envio (ex.: título "aberto" ou "final"), para saber o que acompanhar.
ALTER TABLE entity_links ADD COLUMN IF NOT EXISTS state text;
CREATE INDEX IF NOT EXISTS entity_links_state_idx ON entity_links (connection_id, entity, state);
