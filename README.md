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
| produtos | Bling -> Demander | Pronto (fase 1) |
| precos (lista padrão + uma lista por loja do Bling) | Bling -> Demander | Pronto (fase 1) |
| estoque | Bling -> Demander | Pronto (fase 0) |
| pedidos | Demander -> Bling, status de volta | Pronto (fase 2) |
| clientes | Nos dois sentidos | Pronto (fase 3) |
| contas_receber | Bling -> Demander (títulos financeiros) | Pronto (fase 4) |

## Rodando localmente

```bash
cp .env.example .env        # preencha os valores
npm install
npm run migrate
npm run dev
npm test                    # testes unitários
TEST_DATABASE_URL=postgres://... npm test   # inclui testes com Postgres real
```

## Painel de administração

Abra `https://SEU-ENDERECO/painel` e entre com o `ADMIN_TOKEN`. Pelo painel dá para cadastrar clientes,
gerar o link de autorização do Bling, vincular a conta Bling, ligar e configurar os módulos, preencher os
de-paras, rodar a carga inicial e ver o registro de erros, sem usar comandos.

## Cadastrando um cliente pela API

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

### Produtos e preços

```bash
# Produtos. De-para opcional: categoria do Bling -> grupo de produtos do Demander.
curl -X PUT $URL/admin/connections/<id>/modules/produtos -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"direction":"bling_to_demander"}'
curl -X PUT $URL/admin/connections/<id>/mappings/categoria_grupo -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"<id da categoria no Bling>":"<codGrupoProduto>"}'

# Preços. listaPadrao recebe o preço do cadastro; cada loja do Bling mapeada vira uma lista própria.
# Listas criadas pelo cliente no Demander não são tocadas.
curl -X PUT $URL/admin/connections/<id>/modules/precos -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"direction":"bling_to_demander","settings":{"listaPadrao":"BLING","percentualDescontoMaximo":0}}'
curl -X PUT $URL/admin/connections/<id>/mappings/loja_lista_preco -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"<id da loja no Bling>":"<codListaPreco no Demander>"}'
```

Produto excluído ou inativo no Bling fica **inativo** no Demander (não é apagado).

### Pedidos

A cada 3 minutos o serviço lê os pedidos pendentes de integração no Demander, cria cada um no Bling e muda o
status no Demander para "integrado". O número do pedido do Demander vai no campo "número do pedido na loja"
do Bling, então um pedido nunca é criado duas vezes. Quando a situação muda no Bling, o status
correspondente é gravado no Demander.

```bash
# statusIntegrado: codStatus do Demander que indica "já está no ERP" (obrigatório)
# statusErro: codStatus para "erro na integração" (opcional); lojaId: loja padrão do Bling (opcional)
curl -X PUT $URL/admin/connections/<id>/modules/pedidos -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"direction":"both","settings":{"statusIntegrado":3,"statusErro":8,"lojaId":204}}'
# Situação do Bling -> codStatus do Demander
curl -X PUT $URL/admin/connections/<id>/mappings/situacao_status -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"<id da situação no Bling>":"<codStatus>"}'
# Opcionais: filial do Demander -> loja do Bling, vendedor do Demander -> vendedor do Bling
curl -X PUT $URL/admin/connections/<id>/mappings/filial_loja ... -d '{"<codFilial>":"<id da loja no Bling>"}'
curl -X PUT $URL/admin/connections/<id>/mappings/vendedor ... -d '{"<codVendedor>":"<id do vendedor no Bling>"}'
```

Se o cliente do pedido ainda não existir no Bling, ele é criado a partir do cadastro do Demander
(desligue com `"criarCliente": false` nas configurações do módulo pedidos).

### Clientes

- **Bling -> Demander:** o Bling manda no cadastro. Toda alteração de contato no Bling é gravada no Demander
  (código = CPF/CNPJ só com números, para clientes que nasceram no Bling).
- **Demander -> Bling:** a cada 3 minutos, clientes novos cadastrados no Demander são criados no Bling.
  Antes, o CPF/CNPJ é procurado no Bling; se já existir, os dois são só vinculados. Alterações no Demander
  de clientes já vinculados são ignoradas (o Bling é o dono), o que evita loops.
- A cidade é convertida pelo nome + UF no código de cidade do Demander. A tabela de cidades é baixada uma vez.

```bash
curl -X PUT $URL/admin/connections/<id>/modules/clientes -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"direction":"both"}'
```

### Contas a receber

A cada 30 minutos (configurável) o serviço lê as contas em aberto no Bling e grava como títulos financeiros
no Demander, com o saldo que falta receber. Quando uma conta sai da lista de abertas, ela é consultada:
recebida vira **quitada** (com a data de pagamento), cancelada ou devolvida vira **inativa**.
Contas já pagas antes de ligar o módulo não são enviadas.

```bash
curl -X PUT $URL/admin/connections/<id>/modules/contas_receber -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"direction":"bling_to_demander","settings":{"intervaloMinutos":30,"tipoTituloPadrao":"Boleto"}}'
# Opcional: forma de pagamento do Bling -> tipo do título no Demander
curl -X PUT $URL/admin/connections/<id>/mappings/forma_pagamento_tipo ... -d '{"<id da forma no Bling>":"Boleto"}'
```

### Carga inicial

Envia todos os produtos do Bling, com preços e estoques, e todos os clientes para o Demander. Roda em segundo plano e respeita
o limite de 30 req/min do Demander: 1.000 produtos com produto + preço + estoque levam cerca de 1 h 40 min.

```bash
curl -X POST $URL/admin/connections/<id>/initial-load -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"modules":["produtos","precos","estoque","clientes"]}'
```

No aplicativo do Bling, configure a URL de redirecionamento como `$PUBLIC_BASE_URL/oauth/bling/callback`
e a URL de webhooks como `$PUBLIC_BASE_URL/webhooks/bling`.

## A confirmar

- Nome exato do header de assinatura dos webhooks do Bling (o código usa `X-Bling-Signature-256`) e a lista de eventos.
- Como obter o `companyId` da conta Bling no momento da autorização (hoje é informado no cadastro da conexão).
- Formato de `GET /produtos/lojas` do Bling (o código espera `loja.id` e `preco`).
- Filtros `numeroDocumento` (contatos), `codigos[]` (produtos) e `numerosLojas[]` (pedidos) da API do Bling.
- Formato da resposta de `GET /pedidos?idPedido=` do Demander (o código aceita o objeto direto ou dentro de `pedido`).
- Eventos de webhook de contatos do Bling (o código espera `contact.created` e `contact.updated`).
- Campos de `GET /contas/receber` do Bling: `saldo`, `dataPagamento`, `numeroDocumento` e o filtro `situacoes[]`.
- Campos de cidade (`codigo`, `nome`, `uf`), `tipoPessoa` ("F"/"J") e `email` na API do Demander.
- Se mudar o status no Demander tira o pedido da lista de pendentes.
- Preço promocional das lojas ainda não é enviado (o Demander exige datas de início e fim).
- Formato de `GET /estoques/saldos` do Bling (o código espera `depositos[]` com `saldoFisico` e `saldoVirtual`).
