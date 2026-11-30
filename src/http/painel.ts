// Página do painel de administração, servida em /painel. Os dados vêm das rotas /admin (exigem ADMIN_TOKEN).
export const PAINEL_HTML = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Integração Bling x Demander</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --ink:#1d2330; --muted:#5f6b7a; --line:#dde2e8; --accent:#2f6fde; --ok:#1d8a4e; --warn:#b26b00; --err:#c4352b; }
  * { box-sizing:border-box; }
  body { margin:0; font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--ink); }
  header { background:var(--ink); color:#fff; padding:14px 24px; display:flex; justify-content:space-between; align-items:center; }
  header h1 { font-size:17px; margin:0; font-weight:600; }
  main { max-width:960px; margin:24px auto; padding:0 16px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:18px 20px; margin-bottom:16px; }
  h2 { font-size:16px; margin:0 0 12px; }
  h3 { font-size:15px; margin:0; }
  label { display:block; font-size:13px; color:var(--muted); margin:10px 0 4px; }
  input, select { width:100%; padding:8px 10px; border:1px solid var(--line); border-radius:6px; font:inherit; background:#fff; }
  input[type=checkbox] { width:auto; margin-right:6px; }
  button { font:inherit; padding:8px 14px; border-radius:6px; border:1px solid var(--accent); background:var(--accent); color:#fff; cursor:pointer; }
  button.sec { background:#fff; color:var(--accent); }
  button.link { border:none; background:none; color:var(--accent); padding:0; }
  button:disabled { opacity:.5; cursor:default; }
  .row { display:flex; gap:10px; align-items:end; flex-wrap:wrap; }
  .row > * { flex:1; min-width:160px; }
  .row > button { flex:0 0 auto; }
  table { width:100%; border-collapse:collapse; font-size:14px; }
  th, td { text-align:left; padding:7px 6px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--muted); font-weight:500; font-size:13px; }
  .badge { display:inline-block; padding:2px 8px; border-radius:10px; font-size:12px; font-weight:600; }
  .b-ok { background:#e3f4ea; color:var(--ok); } .b-warn { background:#fdf1dc; color:var(--warn); } .b-err { background:#fbe5e3; color:var(--err); } .b-off { background:#eceff3; color:var(--muted); }
  .muted { color:var(--muted); font-size:13px; }
  .mod { border:1px solid var(--line); border-radius:8px; padding:12px 14px; margin-top:10px; }
  .mod-head { display:flex; justify-content:space-between; align-items:center; gap:10px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:0 12px; }
  .map td input { padding:5px 8px; }
  #toast { position:fixed; bottom:20px; left:50%; transform:translateX(-50%); background:var(--ink); color:#fff; padding:10px 16px; border-radius:8px; display:none; max-width:90%; }
  .copy { word-break:break-all; background:var(--bg); border:1px solid var(--line); border-radius:6px; padding:8px; font-size:13px; margin-top:8px; }
  .hidden { display:none; }
</style>
</head>
<body>
<header><h1>Integração Bling x Demander</h1><button class="sec" id="sair" style="display:none">Sair</button></header>
<main id="app"></main>
<div id="toast"></div>
<script>
(() => {
  const app = document.getElementById('app');
  const MODULOS = [
    { id: 'produtos', nome: 'Produtos', desc: 'Cadastro de produtos do Bling para o Demander.', direcoes: ['bling_to_demander'],
      campos: [{ k: 'enviarPrecoVenda', t: 'check', l: 'Enviar também o preço de venda do cadastro' }],
      depara: [{ kind: 'categoria_grupo', de: 'Categoria no Bling (ID)', para: 'Grupo de produtos no Demander (código)' }] },
    { id: 'precos', nome: 'Preços', desc: 'Preços do Bling para listas de preço do Demander. Listas criadas no Demander não são tocadas.', direcoes: ['bling_to_demander'],
      campos: [{ k: 'listaPadrao', t: 'text', l: 'Lista de preço que recebe o preço do cadastro (código no Demander)' },
               { k: 'percentualDescontoMaximo', t: 'number', l: 'Desconto máximo permitido (%)' }],
      depara: [{ kind: 'loja_lista_preco', de: 'Loja no Bling (ID)', para: 'Lista de preço no Demander (código)' }] },
    { id: 'estoque', nome: 'Estoque', desc: 'Saldo de estoque do Bling para as filiais do Demander.', direcoes: ['bling_to_demander'],
      campos: [{ k: 'saldo', t: 'select', l: 'Qual saldo enviar', op: [['virtual', 'Disponível (desconta reservas)'], ['fisico', 'Físico']] }],
      depara: [{ kind: 'deposito_filial', de: 'Depósito no Bling (ID)', para: 'Filial no Demander (código)' }] },
    { id: 'clientes', nome: 'Clientes', desc: 'Bling manda no cadastro. Clientes novos do Demander são criados no Bling.', direcoes: ['both', 'bling_to_demander', 'demander_to_bling'], campos: [], depara: [] },
    { id: 'pedidos', nome: 'Pedidos', desc: 'Pedidos do Demander criados no Bling a cada 3 minutos; a situação do Bling volta como status.', direcoes: ['both', 'demander_to_bling'],
      campos: [{ k: 'statusIntegrado', t: 'number', l: 'Status do Demander para "integrado no ERP" (obrigatório)' },
               { k: 'statusErro', t: 'number', l: 'Status do Demander para "erro na integração"' },
               { k: 'lojaId', t: 'number', l: 'Loja padrão no Bling (ID)' },
               { k: 'criarCliente', t: 'check', l: 'Criar no Bling o cliente que ainda não existir', padrao: true }],
      depara: [{ kind: 'situacao_status', de: 'Situação no Bling (ID)', para: 'Status no Demander (código)' },
               { kind: 'filial_loja', de: 'Filial no Demander (código)', para: 'Loja no Bling (ID)' },
               { kind: 'vendedor', de: 'Vendedor no Demander (código)', para: 'Vendedor no Bling (ID)' }] },
    { id: 'contas_receber', nome: 'Contas a receber', desc: 'Contas em aberto no Bling viram títulos no Demander; pagas ficam quitadas.', direcoes: ['bling_to_demander'],
      campos: [{ k: 'intervaloMinutos', t: 'number', l: 'De quantos em quantos minutos (padrão 30)' },
               { k: 'tipoTituloPadrao', t: 'text', l: 'Tipo de título padrão (ex.: Boleto)' }],
      depara: [{ kind: 'forma_pagamento_tipo', de: 'Forma de pagamento no Bling (ID)', para: 'Tipo de título (ex.: Boleto)' }] },
  ];
  const DIRECAO = { both: 'Nos dois sentidos', bling_to_demander: 'Bling → Demander', demander_to_bling: 'Demander → Bling' };

  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
    return el;
  };
  const toast = (msg) => { const t = document.getElementById('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => (t.style.display = 'none'), 3500); };
  const token = () => sessionStorage.getItem('adminToken');

  async function api(method, path, body) {
    const res = await fetch(path, { method, headers: { Authorization: 'Bearer ' + token(), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (res.status === 401) { sessionStorage.removeItem('adminToken'); render(); throw new Error('Senha de administração incorreta'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('Erro ' + res.status));
    return data;
  }
  const run = (fn) => async (ev) => { const b = ev && ev.currentTarget; if (b) b.disabled = true; try { await fn(ev); } catch (e) { toast(e.message); } finally { if (b) b.disabled = false; } };

  function login() {
    const inp = h('input', { type: 'password', placeholder: 'Senha de administração', autocomplete: 'current-password' });
    const entrar = run(async () => { sessionStorage.setItem('adminToken', inp.value.trim()); await api('GET', '/admin/connections'); render(); });
    inp.addEventListener('keydown', (e) => e.key === 'Enter' && entrar());
    app.replaceChildren(h('div', { class: 'card' }, h('h2', {}, 'Entrar'), h('p', { class: 'muted' }, 'Use a senha de administração (ADMIN_TOKEN) configurada na hospedagem.'), inp, h('p'), h('button', { onclick: entrar }, 'Entrar')));
    inp.focus();
  }

  async function lista() {
    const { connections, unlinkedCompanies } = await api('GET', '/admin/connections');
    const nome = h('input', { placeholder: 'Ex.: Distribuidora Silva' });
    const emp = h('input', { placeholder: 'Número da empresa no Demander' });
    const tok = h('input', { type: 'password', placeholder: 'Token de API do Demander', autocomplete: 'off' });
    const criar = run(async () => {
      if (!nome.value || !emp.value || !tok.value) throw new Error('Preencha os três campos');
      const { id } = await api('POST', '/admin/connections', { name: nome.value.trim(), demanderEmpresaId: emp.value.trim(), demanderToken: tok.value.trim() });
      location.hash = '#/c/' + id;
    });
    const linhas = connections.map((c) => h('tr', {},
      h('td', {}, h('button', { class: 'link', onclick: () => (location.hash = '#/c/' + c.id) }, c.name)),
      h('td', {}, c.active ? h('span', { class: 'badge b-ok' }, 'Ativo') : h('span', { class: 'badge b-off' }, 'Pausado')),
      h('td', {}, c.blingAuthorized ? (c.blingCompanyId ? h('span', { class: 'badge b-ok' }, 'Conectado') : h('span', { class: 'badge b-warn' }, 'Falta vincular conta')) : h('span', { class: 'badge b-warn' }, 'Falta autorizar')),
      h('td', {}, c.errors24h ? h('span', { class: 'badge b-err' }, c.errors24h + ' erros em 24h') : h('span', { class: 'muted' }, 'sem erros'))));
    app.replaceChildren(
      h('div', { class: 'card' }, h('h2', {}, 'Clientes'),
        connections.length ? h('table', {}, h('tr', {}, h('th', {}, 'Cliente'), h('th', {}, 'Situação'), h('th', {}, 'Bling'), h('th', {}, 'Últimas 24h')), linhas)
          : h('p', { class: 'muted' }, 'Nenhum cliente cadastrado ainda.')),
      h('div', { class: 'card' }, h('h2', {}, 'Cadastrar novo cliente'),
        h('div', { class: 'row' }, h('div', {}, h('label', {}, 'Nome do cliente'), nome), h('div', {}, h('label', {}, 'ID da empresa no Demander'), emp), h('div', {}, h('label', {}, 'Token de API do Demander'), tok)),
        h('p'), h('button', { onclick: criar }, 'Cadastrar')),
      unlinkedCompanies.length ? h('div', { class: 'card' }, h('h2', {}, 'Contas Bling aguardando vínculo'),
        h('p', { class: 'muted' }, 'Estas contas autorizaram o aplicativo e mandaram eventos, mas ainda não foram ligadas a um cliente. Abra o cliente e escolha a conta dele.'),
        h('table', {}, unlinkedCompanies.map((u) => h('tr', {}, h('td', {}, u.company_id), h('td', { class: 'muted' }, 'último evento: ' + (u.last_event || '') + ' em ' + new Date(u.last_seen).toLocaleString('pt-BR')))))) : null,
    );
  }

  async function detalhe(id) {
    const [{ connection: c, modules, mappings }, { unlinkedCompanies }] = await Promise.all([api('GET', '/admin/connections/' + id), api('GET', '/admin/connections')]);
    const recarregar = () => detalhe(id).catch((e) => toast(e.message));

    // Bling
    const linkBox = h('div', { class: 'copy hidden' });
    const gerar = run(async () => {
      const { url } = await api('GET', '/admin/connections/' + id + '/bling/authorize');
      linkBox.replaceChildren(h('div', {}, 'Abra este link logado na conta Bling do cliente (vale 15 minutos):'), h('a', { href: url, target: '_blank', rel: 'noopener' }, url));
      linkBox.classList.remove('hidden');
      try { await navigator.clipboard.writeText(url); toast('Link copiado'); } catch {}
    });
    const sel = h('select', {}, h('option', { value: '' }, 'Escolha a conta…'), unlinkedCompanies.map((u) => h('option', { value: u.company_id }, u.company_id + ' (visto em ' + new Date(u.last_seen).toLocaleString('pt-BR') + ')')));
    const manual = h('input', { placeholder: 'ou digite o código da conta (companyId)' });
    const vincular = run(async () => {
      const companyId = (manual.value || sel.value).trim();
      if (!companyId) throw new Error('Escolha ou digite a conta');
      await api('PUT', '/admin/connections/' + id + '/bling-company', { companyId }); toast('Conta vinculada'); recarregar();
    });
    const bling = h('div', { class: 'card' }, h('h2', {}, 'Conexão com o Bling'),
      h('p', {}, 'Autorização: ', c.blingAuthorized ? h('span', { class: 'badge b-ok' }, 'feita') : h('span', { class: 'badge b-warn' }, 'pendente')),
      h('button', { class: c.blingAuthorized ? 'sec' : '', onclick: gerar }, c.blingAuthorized ? 'Gerar novo link de autorização' : 'Gerar link de autorização'), linkBox,
      h('p', {}, 'Conta vinculada: ', c.blingCompanyId ? h('b', {}, c.blingCompanyId) : h('span', { class: 'badge b-warn' }, 'nenhuma')),
      c.blingCompanyId ? null : h('div', {}, h('p', { class: 'muted' }, 'Depois de autorizar, faça qualquer alteração num produto do Bling do cliente. A conta aparece na lista abaixo.'),
        h('div', { class: 'row' }, sel, manual, h('button', { onclick: vincular }, 'Vincular'))));

    // Demander
    const emp = h('input', { value: c.demanderEmpresaId });
    const tok = h('input', { type: 'password', placeholder: 'deixe em branco para manter o atual', autocomplete: 'off' });
    const salvarDem = run(async () => { await api('PATCH', '/admin/connections/' + id, { demanderEmpresaId: emp.value.trim(), ...(tok.value ? { demanderToken: tok.value.trim() } : {}) }); tok.value = ''; toast('Salvo'); });
    const pausar = run(async () => { await api('PATCH', '/admin/connections/' + id, { active: !c.active }); recarregar(); });
    const demander = h('div', { class: 'card' }, h('h2', {}, 'Conexão com o Demander'),
      h('div', { class: 'row' }, h('div', {}, h('label', {}, 'ID da empresa'), emp), h('div', {}, h('label', {}, 'Token de API'), tok), h('button', { class: 'sec', onclick: salvarDem }, 'Salvar')),
      h('p'), h('button', { class: 'sec', onclick: pausar }, c.active ? 'Pausar este cliente' : 'Reativar este cliente'));

    // Módulos
    const mods = MODULOS.map((m) => {
      const atual = modules.find((x) => x.module === m.id);
      const ligado = h('input', { type: 'checkbox', checked: atual ? atual.enabled : false });
      const dir = h('select', {}, m.direcoes.map((d) => h('option', { value: d, selected: atual ? atual.direction === d : false }, DIRECAO[d])));
      const inputs = {};
      const campos = m.campos.map((f) => {
        const v = atual && atual.settings ? atual.settings[f.k] : undefined;
        let el;
        if (f.t === 'check') el = h('input', { type: 'checkbox', checked: v === undefined ? !!f.padrao : !!v });
        else if (f.t === 'select') el = h('select', {}, f.op.map(([val, txt]) => h('option', { value: val, selected: v === val }, txt)));
        else el = h('input', { type: f.t === 'number' ? 'number' : 'text', value: v === undefined ? '' : v });
        inputs[f.k] = { f, el };
        return f.t === 'check' ? h('label', {}, el, f.l) : h('div', {}, h('label', {}, f.l), el);
      });
      const salvar = run(async () => {
        const settings = {};
        for (const [k, { f, el }] of Object.entries(inputs)) {
          if (f.t === 'check') settings[k] = el.checked;
          else if (el.value !== '') settings[k] = f.t === 'number' ? Number(el.value) : el.value.trim();
        }
        if (m.id === 'pedidos' && ligado.checked && settings.statusIntegrado === undefined) throw new Error('Informe o status de "integrado no ERP"');
        await api('PUT', '/admin/connections/' + id + '/modules/' + m.id, { direction: dir.value, enabled: ligado.checked, settings });
        toast(m.nome + ': salvo');
      });
      const deparas = m.depara.map((d) => deparaEditor(id, d, mappings[d.kind] || {}));
      return h('div', { class: 'mod' },
        h('div', { class: 'mod-head' }, h('label', { style: 'margin:0;color:inherit' }, ligado, h('b', {}, m.nome)), atual && atual.enabled ? h('span', { class: 'badge b-ok' }, 'ligado') : h('span', { class: 'badge b-off' }, 'desligado')),
        h('p', { class: 'muted' }, m.desc),
        h('div', { class: 'grid' }, m.direcoes.length > 1 ? h('div', {}, h('label', {}, 'Sentido'), dir) : null, campos),
        h('p'), h('button', { onclick: salvar }, 'Salvar ' + m.nome), deparas);
    });

    // Carga inicial
    const marcas = ['produtos', 'precos', 'estoque', 'clientes'].map((k) => ({ k, el: h('input', { type: 'checkbox', checked: true }) }));
    const carga = run(async () => {
      const modules = marcas.filter((x) => x.el.checked).map((x) => x.k);
      if (!modules.length) throw new Error('Marque pelo menos um item');
      await api('POST', '/admin/connections/' + id + '/initial-load', { modules });
      toast('Carga inicial iniciada. Acompanhe no registro abaixo.');
    });
    const cargaCard = h('div', { class: 'card' }, h('h2', {}, 'Carga inicial'),
      h('p', { class: 'muted' }, 'Envia todo o cadastro do Bling para o Demander. Ligue e configure os módulos antes. Pelo limite do Demander, 1.000 produtos levam cerca de 1h40.'),
      h('div', { class: 'row' }, marcas.map(({ k, el }) => h('label', { style: 'flex:0 0 auto;color:inherit' }, el, MODULOS.find((m) => m.id === k).nome)), h('button', { onclick: carga }, 'Iniciar carga')));

    // Registro
    const corpo = h('tbody');
    const soErros = h('input', { type: 'checkbox' });
    const carregarLog = run(async () => {
      const { logs } = await api('GET', '/admin/connections/' + id + '/logs?limit=100&errors=' + (soErros.checked ? '1' : '0'));
      corpo.replaceChildren(...(logs.length ? logs.map((l) => h('tr', {},
        h('td', { class: 'muted' }, new Date(l.created_at).toLocaleString('pt-BR')),
        h('td', {}, l.module), h('td', {}, l.reference || ''),
        h('td', {}, h('span', { class: 'badge ' + (l.status === 'ok' ? 'b-ok' : l.status === 'error' ? 'b-err' : 'b-off') }, l.status === 'ok' ? 'ok' : l.status === 'error' ? 'erro' : 'ignorado')),
        h('td', {}, l.detail || ''))) : [h('tr', {}, h('td', { colspan: 5, class: 'muted' }, 'Nada registrado ainda.'))]));
    });
    soErros.addEventListener('change', carregarLog);
    const registro = h('div', { class: 'card' }, h('div', { class: 'mod-head' }, h('h2', { style: 'margin:0' }, 'Registro'), h('div', {}, h('label', { style: 'display:inline;color:inherit' }, soErros, 'só erros'), ' ', h('button', { class: 'sec', onclick: carregarLog }, 'Atualizar'))),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Quando'), h('th', {}, 'Módulo'), h('th', {}, 'Referência'), h('th', {}, 'Resultado'), h('th', {}, 'Detalhe'))), corpo));

    app.replaceChildren(h('p', {}, h('button', { class: 'link', onclick: () => (location.hash = '') }, '← Todos os clientes')),
      h('div', { class: 'card' }, h('h2', { style: 'font-size:20px' }, c.name), h('p', { class: 'muted' }, 'Siga de cima para baixo: autorize o Bling, vincule a conta, configure os módulos e rode a carga inicial.')),
      bling, demander, h('div', { class: 'card' }, h('h2', {}, 'Módulos'), mods), cargaCard, registro);
    carregarLog();
  }

  function deparaEditor(id, d, valores) {
    const corpo = h('tbody');
    const linha = (de, para) => {
      const tr = h('tr', {}, h('td', {}, de), h('td', {}, para), h('td', {}, h('button', { class: 'link', onclick: run(async () => {
        await api('DELETE', '/admin/connections/' + id + '/mappings/' + d.kind + '/' + encodeURIComponent(de)); tr.remove(); toast('Removido');
      }) }, 'remover')));
      return tr;
    };
    for (const [de, para] of Object.entries(valores)) corpo.append(linha(de, para));
    const novoDe = h('input', { placeholder: d.de }), novoPara = h('input', { placeholder: d.para });
    const add = run(async () => {
      const de = novoDe.value.trim(), para = novoPara.value.trim();
      if (!de || !para) throw new Error('Preencha os dois campos');
      await api('PUT', '/admin/connections/' + id + '/mappings/' + d.kind, { [de]: para });
      [...corpo.children].forEach((tr) => tr.firstChild.textContent === de && tr.remove());
      corpo.append(linha(de, para)); novoDe.value = ''; novoPara.value = ''; toast('Adicionado');
    });
    return h('div', { style: 'margin-top:12px' }, h('label', {}, 'De-para: ' + d.de + ' → ' + d.para),
      h('table', { class: 'map' }, corpo, h('tr', {}, h('td', {}, novoDe), h('td', {}, novoPara), h('td', {}, h('button', { class: 'sec', onclick: add }, 'Adicionar')))));
  }

  function render() {
    const sair = document.getElementById('sair');
    if (!token()) { sair.style.display = 'none'; return login(); }
    sair.style.display = '';
    const m = location.hash.match(/^#\\/c\\/([0-9a-f-]{36})$/);
    (m ? detalhe(m[1]) : lista()).catch((e) => toast(e.message));
  }
  document.getElementById('sair').addEventListener('click', () => { sessionStorage.removeItem('adminToken'); location.hash = ''; render(); });
  window.addEventListener('hashchange', render);
  render();
})();
</script>
</body>
</html>
`;
