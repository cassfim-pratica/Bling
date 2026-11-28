-- Esquema inicial do middleware Bling x Demander (multi-cliente).

-- Uma conexão = um cliente com sua conta Bling e sua empresa no Demander.
CREATE TABLE IF NOT EXISTS connections (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                text NOT NULL,
  active              boolean NOT NULL DEFAULT true,
  -- Identifica a conta Bling nos webhooks (campo companyId do payload).
  bling_company_id    text UNIQUE,
  -- Tokens OAuth do Bling, criptografados (AES-256-GCM).
  bling_tokens_enc    text,
  bling_token_expires_at timestamptz,
  demander_empresa_id text NOT NULL,
  -- Token x-api-token do Demander, criptografado.
  demander_token_enc  text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Quais módulos estão ligados em cada conexão e em que sentido.
CREATE TABLE IF NOT EXISTS connection_modules (
  connection_id uuid NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  module        text NOT NULL,           -- ex.: 'estoque', 'produtos', 'pedidos'
  enabled       boolean NOT NULL DEFAULT true,
  direction     text NOT NULL CHECK (direction IN ('bling_to_demander', 'demander_to_bling', 'both')),
  settings      jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (connection_id, module)
);

-- De-paras configuráveis por conexão (depósito -> filial, loja -> lista de preço, situação -> status...).
CREATE TABLE IF NOT EXISTS mappings (
  connection_id uuid NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  kind          text NOT NULL,           -- ex.: 'deposito_filial', 'loja_lista_preco', 'situacao_status'
  source_value  text NOT NULL,
  target_value  text NOT NULL,
  PRIMARY KEY (connection_id, kind, source_value)
);

-- Vínculo entre o registro no Bling e no Demander, com hash do último estado enviado
-- (usado para descartar ecos e evitar loops).
CREATE TABLE IF NOT EXISTS entity_links (
  connection_id  uuid NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  entity         text NOT NULL,          -- ex.: 'produto', 'cliente', 'pedido', 'estoque'
  bling_id       text NOT NULL,
  demander_key   text NOT NULL,
  last_hash      text,
  last_origin    text CHECK (last_origin IN ('bling', 'demander')),
  last_synced_at timestamptz,
  PRIMARY KEY (connection_id, entity, bling_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS entity_links_demander_idx
  ON entity_links (connection_id, entity, demander_key);

-- Cursor de polling por conexão e recurso (última dataAlteracao lida no Demander).
CREATE TABLE IF NOT EXISTS sync_cursors (
  connection_id uuid NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  resource      text NOT NULL,
  cursor_value  text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connection_id, resource)
);

-- Log de cada mensagem processada.
CREATE TABLE IF NOT EXISTS sync_log (
  id            bigserial PRIMARY KEY,
  connection_id uuid REFERENCES connections(id) ON DELETE CASCADE,
  module        text NOT NULL,
  direction     text NOT NULL,
  reference     text,
  status        text NOT NULL CHECK (status IN ('ok', 'skipped', 'error')),
  detail        text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sync_log_conn_created_idx ON sync_log (connection_id, created_at DESC);

-- Estado do fluxo OAuth (protege o callback contra CSRF).
CREATE TABLE IF NOT EXISTS oauth_states (
  state         text PRIMARY KEY,
  connection_id uuid NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  name       text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
