# Integração Bling x Demander

Middleware multi-cliente que sincroniza o **Bling** (ERP) com o **Demander** (força de vendas).
Cada cliente tem sua própria conexão, com credenciais, de-paras e fila separados.

Plano de arquitetura: ver o documento "Plano de integração Bling x Demander" no projeto.

## Como funciona

```
Bling --webhooks--> [ middleware ] --upsert (30 req/min)--> Demander
Bling <--API v3---- [ middleware ] <--polling-------------- Demander
                         |
                     PostgreSQL (conexões, vínculos, de-paras, fila pg-boss, log)
```

- **Webhooks do Bling** chegam em `POST /webhooks/bling`, têm a assinatura HMAC validada e viram jobs na fila.
- **Fila (pg-boss, dentro do Postgres):** os jobs de cada conexão rodam em série (`groupConcurrency: 1`),
  então um cliente grande não atrasa os outros. Eventos repetidos do mesmo registro em 10 s viram um job só.
  Falhas são refeitas 5 vezes com espera crescente e depois vão para a fila `sync-errors`.
- **Limites de taxa:** Bling 3 req/s e Demander 30 req/min, por conexão. Respostas 429 e 5xx são refeitas.
- **Sem loop:** cada registro tem um hash do último estado enviado (`entity_links.last_hash`); se nada mudou, não é reenviado.
- **Módulos:** cada entidade é um módulo (`src/modules`). Cada conexão liga os módulos que quiser e escolhe o sentido.

## Módulos

| Módulo | Sentido | Situação |
| --- | --- | --- |
| estoque | Bling -> Demander | Pronto (fase 0) |
| produtos | Bling -> Demander | Fase 1 |
| preços (lista por loja do Bling) | Bling -> Demander | Fase 1 |
| pedidos | Demander -> Bling, status de volta | Fase 2 |
| clientes | Nos dois sentidos | Fase 3 |
| contas a receber | Bling -> Demander | Fase 4 |

## Rodando localmente

```bash
cp .env.example .env        # preencha os valores
npm install
npm run migrate
npm run dev
npm test                    # testes unitários
TEST_DATABASE_URL=postgres://... npm test   # inclui testes com Postgres real
```

## Cadastrando um cliente

Todas as rotas `/admin` exigem `Authorization: Bearer $ADMIN_TOKEN`.

```bash
# 1. Cria a conexão (token do Demander fica criptografado no banco)
curl -X POST $URL/admin/connections -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Cliente A","demanderEmpresaId":"123","demanderToken":"...","blingCompanyId":"..."}'

# 2. Gera o link para o cliente autorizar a conta Bling dele
curl $URL/admin/connections/<id>/bling/authorize -H "Authorization: Bearer $ADMIN_TOKEN"

# 3. Liga o módulo de estoque e informa qual depósito do Bling alimenta qual filial do Demander
curl -X PUT $URL/admin/connections/<id>/modules/estoque -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"direction":"bling_to_demander","settings":{"saldo":"virtual"}}'
curl -X PUT $URL/admin/connections/<id>/mappings/deposito_filial -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"<id do depósito no Bling>":"<codFilialUnidade no Demander>"}'
```

No aplicativo do Bling, configure a URL de redirecionamento como `$PUBLIC_BASE_URL/oauth/bling/callback`
e a URL de webhooks como `$PUBLIC_BASE_URL/webhooks/bling`.

## A confirmar

- Nome exato do header de assinatura dos webhooks do Bling (o código usa `X-Bling-Signature-256`) e a lista de eventos.
- Como obter o `companyId` da conta Bling no momento da autorização (hoje é informado no cadastro da conexão).
- Formato de `GET /estoques/saldos` do Bling (o código espera `depositos[]` com `saldoFisico` e `saldoVirtual`).
