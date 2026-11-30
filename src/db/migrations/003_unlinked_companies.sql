-- Contas Bling que mandaram webhook mas ainda não estão vinculadas a nenhuma conexão.
-- O painel mostra essa lista para o administrador escolher a conta certa de cada cliente.
CREATE TABLE IF NOT EXISTS unlinked_companies (
  company_id  text PRIMARY KEY,
  last_event  text,
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  events      integer NOT NULL DEFAULT 1
);
