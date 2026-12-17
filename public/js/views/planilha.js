/* Tela: planilha ao vivo (Excel do SharePoint) com as métricas de cada questão.
   O servidor lê a planilha e calcula tudo; aqui só desenhamos. Quando chega uma
   versão nova o servidor avisa por eventos (SSE) e a tela recarrega na hora. */

const PL = { aba: null, filtros: {}, busca: "", imrFiltro: "todos", dados: null, es: null, relogio: null };
const PL_MAX_TABELA = 300;

const PL_TIPOS = {
  categoria: "Escolha", multipla: "Múltipla escolha", numero: "Número", percentual: "Percentual",
  duracao: "Tempo", data: "Data", texto: "Texto livre",
};
const PL_STATUS = { "Na meta": "ok", "Atenção": "warn", "Fora da meta": "bad", "Sem dados": "neutral", "Sem pontuação": "neutral" };

function plNum(n, casas = 2){
  if (n === null || n === undefined || n === "") return "—";
  return Number(n).toLocaleString("pt-BR", { maximumFractionDigits: casas });
}

/* segundos → 00:04:38 */
function plDuracao(s){
  if (s === null || s === undefined || s === "") return "—";
  const t = Math.round(Math.abs(Number(s)));
  const p = (n) => String(n).padStart(2, "0");
  return `${s < 0 ? "-" : ""}${p(Math.floor(t / 3600))}:${p(Math.floor((t % 3600) / 60))}:${p(t % 60)}`;
}

/* datas do Excel chegam em UTC "de parede": mostra sem converter fuso */
function plData(iso){
  if (!iso) return "—";
  const s = String(iso);
  if (/T00:00:00(\.000)?Z$/.test(s)) return fmtDate(s);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString("pt-BR", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function plFmt(v, tipo){
  if (v === null || v === undefined || v === "") return "";
  if (tipo === "data") return plData(v);
  if (tipo === "duracao" && typeof v === "number") return plDuracao(v);
  if (tipo === "percentual" && typeof v === "number") return `${plNum(v * 100, 2)}%`;
  if (typeof v === "number") return plNum(v, 4);
  return String(v);
}

const plMes = (ym) => { const [y, m] = ym.split("-"); return `${m}/${y.slice(2)}`; };
const plHora = (iso) => iso ? new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "—";

async function renderPlanilhaView(container){
  const tela = App.currentKey;
  plParar();
  container.innerHTML = loadingHTML("Lendo a planilha…");

  const carregar = ({ forcar = false } = {}) => {
    const q = new URLSearchParams();
    if (PL.aba) q.set("aba", PL.aba);
    if (Object.keys(PL.filtros).length) q.set("filtros", JSON.stringify(PL.filtros));
    if (forcar) q.set("atualizar", "1");
    return API.get(`/planilha?${q}`);
  };

  let d;
  try { d = await carregar(); }
  catch(err){ if (tela === App.currentKey) container.innerHTML = errorHTML(err); return; }
  if (tela !== App.currentKey) return;

  if (!d.configurado){ container.innerHTML = plNaoConfigurado(d.faltando); App.setExport(tela, null); return; }

  const admin = App.meta?.user?.papel === "admin";
  // #content é reaproveitado entre telas: os eventos ficam num elemento próprio desta tela
  container.innerHTML = `<div class="pl-root">
    <div id="plStatus"></div>
    <div id="plImr"></div>
    <div id="plAguardando"></div>
    <div id="plDetalhe">
      <div class="panel">
        <div class="panel-head"><div><h2>Detalhamento por aba</h2><p>Cada coluna da aba é uma questão, com as métricas do tipo de dado</p></div></div>
        <div class="toolbar pl-toolbar">
          <label class="toolbar-filter" id="plAbaBox"><span>Aba</span><select id="plAba"></select></label>
          <div class="pl-chips" id="plChips"></div>
        </div>
        <div id="plKpis" class="pl-kpis"></div>
        <div class="pl-cards" id="plCards"></div>
      </div>
      <div class="panel table-panel">
        <div class="panel-head"><div><h2>Registros</h2><p id="plTabelaInfo"></p></div></div>
        <div class="toolbar">
          <div class="toolbar-search">${iconSVG("search")}
            <input type="search" id="plBusca" placeholder="Buscar nos registros…" aria-label="Buscar nos registros">
          </div>
        </div>
        <div class="table-wrap" id="plTabela"></div>
      </div>
    </div>
    ${admin ? `<input type="file" id="plArquivo" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden>` : ""}
  </div>`;

  const raiz = container.querySelector(".pl-root");
  const $ = (id) => raiz.querySelector(`#${id}`);
  $("plBusca").value = PL.busca;

  const desenhar = (dados) => {
    PL.dados = dados;
    PL.aba = dados.aba ?? null;
    PL.filtros = dados.filtros ?? {};
    $("plStatus").innerHTML = plStatusHTML(dados, admin);
    $("plImr").innerHTML = dados.indicadores ? plImrHTML(dados.indicadores) : "";
    const tem = (dados.abas || []).length > 0;
    $("plAguardando").innerHTML = tem ? "" : plAguardandoHTML(dados, admin);
    $("plDetalhe").hidden = !tem;
    if (tem){
      const sel = $("plAba");
      sel.innerHTML = dados.abas.map(a => `<option ${a === dados.aba ? "selected" : ""}>${esc(a)}</option>`).join("");
      $("plAbaBox").hidden = dados.abas.length < 2;
      $("plChips").innerHTML = Object.entries(PL.filtros).map(([col, val]) => `
        <button class="pl-chip" data-tirar="${esc(col)}" title="Remover filtro">${esc(col)}: <strong>${esc(val)}</strong> ✕</button>`).join("")
        + (Object.keys(PL.filtros).length ? `<button class="btn btn-sm btn-ghost" data-limpar>Limpar filtros</button>` : `<span class="pl-dica">Clique numa resposta para filtrar todas as questões por ela.</span>`);
      $("plKpis").innerHTML = plKpisHTML(dados);
      $("plCards").innerHTML = (dados.metricas || []).map((m, i) => plCardHTML(m, i)).join("")
        || `<div class="empty-state"><strong>Aba vazia</strong><span>Não há dados nesta aba.</span></div>`;
      desenharTabela();
    }
    plExport(tela, dados);
  };

  const desenharTabela = () => {
    const dados = PL.dados;
    const cols = dados.colunas || [];
    const termo = PL.busca.trim().toLowerCase();
    const todas = dados.linhas || [];
    const achadas = termo ? todas.filter(l => l.some((v, i) => plFmt(v, cols[i]?.tipo).toLowerCase().includes(termo))) : todas;
    const vis = achadas.slice(0, PL_MAX_TABELA);
    const partes = [`${plNum(dados.total ?? 0, 0)} registro(s)`];
    if (dados.total !== dados.totalGeral) partes.push(`de ${plNum(dados.totalGeral, 0)} no total (filtrado)`);
    if (termo) partes.push(`${plNum(achadas.length, 0)} com "${PL.busca.trim()}"`);
    if (achadas.length > vis.length) partes.push(`mostrando os primeiros ${PL_MAX_TABELA}; use a busca ou exporte para ver todos`);
    if (dados.linhasCortadas) partes.push(`${plNum(dados.linhasCortadas, 0)} linha(s) além do limite da tela entram só nas métricas`);
    $("plTabelaInfo").textContent = partes.join(" · ");
    const num = (t) => ["numero", "percentual", "duracao"].includes(t);
    $("plTabela").innerHTML = cols.length ? `
      <table class="data-table">
        <thead><tr>${cols.map(c => `<th>${esc(c.nome)}</th>`).join("")}</tr></thead>
        <tbody>${vis.map(l => `<tr>${l.map((v, i) => `<td class="${num(cols[i].tipo) ? "mono" : ""}">${esc(plFmt(v, cols[i].tipo))}</td>`).join("")}</tr>`).join("")
          || `<tr><td colspan="${cols.length}"><div class="empty-state">Nenhum registro encontrado.</div></td></tr>`}</tbody>
      </table>` : "";
  };

  const atualizar = async (opts) => {
    try {
      const dados = await carregar(opts);
      if (tela === App.currentKey) desenhar(dados);
    } catch(err){
      if (tela === App.currentKey) toast(err.message || "Falha ao atualizar a planilha", "bad");
    }
  };

  /* ao vivo: o servidor avisa quando muda; a cada 30 s só redesenha o "há X min" */
  const ouvir = () => {
    const es = new EventSource("/api/planilha/eventos");
    PL.es = es;
    es.addEventListener("versao", (e) => {
      if (tela !== App.currentKey) return plParar();
      if (Number(e.data) !== PL.dados?.versao) atualizar();
    });
    es.addEventListener("status", () => { if (tela === App.currentKey) atualizar(); else plParar(); });
    es.onopen = () => raiz.querySelector(".pl-live")?.classList.remove("is-reconectando");
    es.onerror = () => raiz.querySelector(".pl-live")?.classList.add("is-reconectando");
  };
  PL.relogio = setInterval(() => {
    if (tela !== App.currentKey) return plParar();
    $("plStatus").innerHTML = plStatusHTML(PL.dados, admin);
  }, 30e3);

  raiz.addEventListener("click", async (e) => {
    const opc = e.target.closest("[data-col][data-opc]");
    if (opc){
      const m = PL.dados.metricas[Number(opc.dataset.col)];
      const item = m?.distribuicao?.[Number(opc.dataset.opc)];
      if (!m || !item || item.outros) return;
      if (PL.filtros[m.nome] === item.valor) delete PL.filtros[m.nome];
      else PL.filtros[m.nome] = item.valor;
      return atualizar();
    }
    const imr = e.target.closest("[data-imr-filtro]");
    if (imr){ PL.imrFiltro = imr.dataset.imrFiltro; $("plImr").innerHTML = plImrHTML(PL.dados.indicadores); return; }
    const tirar = e.target.closest("[data-tirar]");
    if (tirar){ delete PL.filtros[tirar.dataset.tirar]; return atualizar(); }
    if (e.target.closest("[data-limpar]")){ PL.filtros = {}; return atualizar(); }
    if (e.target.closest("[data-enviar]")) return $("plArquivo")?.click();
    const agora = e.target.closest("[data-agora]");
    if (agora){ agora.disabled = true; await atualizar({ forcar: true }); }
  });
  raiz.addEventListener("change", async (e) => {
    if (e.target.id === "plAba"){ PL.aba = e.target.value; PL.filtros = {}; return atualizar(); }
    if (e.target.id === "plArquivo" && e.target.files[0]){
      const f = e.target.files[0];
      e.target.value = "";
      try {
        const r = await fetch("/api/planilha/arquivo", {
          method: "POST", credentials: "same-origin", body: f,
          headers: { "Content-Type": "application/octet-stream", "X-Arquivo-Nome": encodeURIComponent(f.name), "X-Arquivo-Modificado": new Date(f.lastModified).toISOString() },
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `Erro ${r.status}`);
        toast(j.mudou ? "Planilha enviada" : "Essa versão já estava no painel");
        atualizar();
      } catch(err){ toast(err.message || "Não foi possível enviar", "bad"); }
    }
  });
  $("plBusca").addEventListener("input", (e) => { PL.busca = e.target.value; desenharTabela(); });

  desenhar(d);
  ouvir();
}

function plParar(){
  PL.es?.close();
  PL.es = null;
  clearInterval(PL.relogio);
  PL.relogio = null;
}

function plNaoConfigurado(faltando){
  return `
    <div class="panel pl-setup">
      <div class="panel-head"><div><h2>Conexão com a planilha incompleta</h2>
        <p>O painel está configurado para ler o Excel pelo Microsoft Graph, mas faltam variáveis.</p></div></div>
      <div class="pl-setup-body">
        <p>Faltam estas variáveis de ambiente no servidor (Railway → serviço <strong>painel-gestao</strong> → <em>Variables</em>):</p>
        <ul>${(faltando || []).map(f => `<li><code>${esc(f)}</code></li>`).join("")}</ul>
        <p>Para usar o envio pelo OneDrive sincronizado, remova as variáveis <code>MS_*</code>.</p>
      </div>
    </div>`;
}

function plAguardandoHTML(d, admin){
  return `
    <div class="panel pl-setup">
      <div class="panel-head"><div><h2>Aguardando a planilha</h2>
        <p>O painel recebe o Excel do computador que tem a pasta do SharePoint sincronizada pelo OneDrive.</p></div>
        ${admin ? `<button class="btn btn-primary" data-enviar>${iconSVG("upload")}Enviar planilha agora</button>` : ""}</div>
      <div class="pl-setup-body">
        ${d.tokenConfigurado === false ? `<p><strong>Falta a chave de envio:</strong> configure <code>PLANILHA_TOKEN</code> no servidor.</p>` : ""}
        <p>No computador com o OneDrive, rode <code>npm run planilha:enviar</code> (configuração em <code>.env.agente</code>).
        Ele envia a planilha agora e de novo a cada alteração.</p>
        ${admin ? `<p>Você também pode enviar o arquivo .xlsx pelo botão acima: ele fica valendo até a próxima versão.</p>` : ""}
      </div>
    </div>`;
}

function plStatusHTML(d, admin){
  const f = d.fonte || {};
  let vivo, classe = "", detalhe;
  if (d.modo === "envio"){
    const semContato = d.verificadoEm ? Date.now() - new Date(d.verificadoEm).getTime() : Infinity;
    const recebeu = !!d.atualizadoEm;
    vivo = !recebeu ? "Aguardando" : semContato < 90e3 ? "Ao vivo" : "Sem contato";
    classe = !recebeu ? "is-off" : semContato < 90e3 ? "" : "is-warn";
    detalhe = !recebeu ? "nenhuma planilha recebida desde que o servidor iniciou"
      : semContato < 90e3 ? `computador de envio conectado${f.origem ? ` (${esc(f.origem)})` : ""}`
      : `sem contato do computador de envio ${timeAgo(d.verificadoEm)}; mostrando a última versão recebida`;
  } else {
    vivo = d.erro ? "Sem conexão" : "Ao vivo";
    classe = d.erro ? "is-off" : "";
    detalhe = `verificada ${timeAgo(d.verificadoEm)} · atualiza a cada ${d.intervalo} s`;
  }
  const quando = f.modificadoEm ? `alterada ${timeAgo(f.modificadoEm)} (${plHora(f.modificadoEm)})${f.modificadoPor ? ` por ${esc(f.modificadoPor)}` : ""}` : "";
  return `
    ${d.erro ? `<div class="pl-alerta"><strong>Não foi possível atualizar agora.</strong> ${esc(d.erro)}${d.atualizadoEm ? " Mostrando a última leitura que deu certo." : ""}</div>` : ""}
    <div class="pl-status">
      <span class="pl-live ${classe}" title="A tela se atualiza sozinha quando a planilha muda"><span class="pl-pulse"></span>${vivo}</span>
      ${f.nome ? `<span class="pl-fonte">${iconSVG("sheet")}<strong>${esc(f.nome)}</strong>${quando ? ` · ${quando}` : ""}</span>` : ""}
      <span class="pl-meta">${detalhe}</span>
      <span class="pl-acoes">
        ${f.webUrl ? `<a class="btn btn-sm" href="${esc(f.webUrl)}" target="_blank" rel="noopener noreferrer">Abrir no Excel</a>` : ""}
        ${admin && d.modo === "envio" && d.atualizadoEm ? `<button class="btn btn-sm" data-enviar title="Enviar um .xlsx manualmente">${iconSVG("upload")}Enviar arquivo</button>` : ""}
        ${d.modo !== "envio" ? `<button class="btn btn-sm" data-agora>${iconSVG("refresh")}Atualizar agora</button>` : ""}
      </span>
    </div>`;
}

/* ---------------- quadro de indicadores (IMR) ---------------- */

function plImrHTML(q){
  const itens = q.secoes.flatMap(s => s.itens);
  const conta = (st) => itens.filter(i => i.status === st).length;
  const total = (re) => q.totais.find(t => re.test(t.rotulo.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()));
  const pontTotal = total(/^pontuacao total/) ?? total(/^pontuacao/);
  const abat = total(/^abatimento/);
  const filtros = [["todos", "Todos", itens.length], ["Fora da meta", "Fora da meta", conta("Fora da meta")],
    ["Atenção", "Atenção", conta("Atenção")], ["Sem dados", "Sem dados", conta("Sem dados")]];
  const passa = (i) => PL.imrFiltro === "todos" || i.status === PL.imrFiltro;

  return `
    <div class="kpi-row">
      <div class="kpi accent-green"><div class="value">${conta("Na meta")}<small class="pl-de"> / ${itens.length}</small></div><div class="label">Indicadores na meta</div></div>
      <div class="kpi accent-amber"><div class="value">${conta("Atenção")}</div><div class="label">Em atenção (1ª faixa)</div></div>
      <div class="kpi accent-red"><div class="value">${conta("Fora da meta")}</div><div class="label">Fora da meta</div></div>
      ${pontTotal ? `<div class="kpi ${pontTotal.valor > 0 ? "accent-red" : "accent-green"}"><div class="value">${plNum(pontTotal.valor, 0)}</div><div class="label">${esc(pontTotal.rotulo)}</div></div>` : ""}
      ${abat ? `<div class="kpi ${abat.valor > 0 ? "accent-red" : "accent-green"}"><div class="value">${plFmt(abat.valor, abat.formato === "percentual" ? "percentual" : "numero") || "0"}</div><div class="label">Abatimento</div></div>` : ""}
    </div>
    <div class="panel">
      <div class="panel-head">
        <div><h2>Indicadores do contrato</h2><p>Aba ${esc(q.aba)} · valor atingido, meta e pontuação de cada indicador</p></div>
        <div class="pl-imr-filtros" role="group" aria-label="Filtrar indicadores">
          ${filtros.map(([k, rot, n]) => `<button class="chip-tab ${PL.imrFiltro === k ? "active" : ""}" data-imr-filtro="${esc(k)}">${esc(rot)} <span>${n}</span></button>`).join("")}
        </div>
      </div>
      ${q.secoes.map(s => {
        const vis = s.itens.filter(passa);
        if (!vis.length) return "";
        return `<section class="pl-secao">
          <h3>${esc(s.titulo)}</h3>
          <div class="pl-imr-grid">${vis.map(plImrCard).join("")}</div>
        </section>`;
      }).join("") || `<div class="empty-state" style="padding:28px">Nenhum indicador nessa situação.</div>`}
      ${q.totais.length ? `<div class="pl-totais">${q.totais.map(t => `<span>${esc(t.rotulo)}: <strong>${plFmt(t.valor, t.formato === "percentual" ? "percentual" : "numero") || "0"}</strong></span>`).join("")}</div>` : ""}
    </div>`;
}

function plImrCard(i){
  const tom = PL_STATUS[i.status] || "neutral";
  const faixas = i.faixas.map(f => `${f.texto ? f.texto.replace(/\s+/g, " ") : "demais casos"} → ${f.pontos ?? "—"} pts`).join("\n");
  return `
    <article class="pl-imr tone-${tom}" title="${esc(`${i.n}. ${i.nome}\n\nFaixas:\n${faixas}`)}">
      <header><span class="pl-imr-n">Nº ${esc(i.n)}</span><span class="badge ${tom}">${esc(i.status)}</span></header>
      <h4>${esc(i.nome)}</h4>
      <div class="pl-imr-valor">${i.valor === null ? "—" : esc(plFmt(i.valor, i.formato))}</div>
      <footer>
        <span>Meta <strong>${esc(i.meta || "—")}</strong></span>
        <span class="pl-imr-pts ${i.pontos ? "has-pts" : ""}">${i.pontos === null ? "—" : `${plNum(i.pontos, 0)} pts`}</span>
      </footer>
    </article>`;
}

/* ---------------- detalhamento por aba ---------------- */

function plKpisHTML(d){
  if (!d.metricas) return "";
  const ms = d.metricas;
  const preench = ms.length && d.total ? Math.round(ms.reduce((s, m) => s + m.preenchidas / (m.total || 1), 0) / ms.length * 100) : 0;
  const filtrado = d.total !== d.totalGeral;
  return `
    <div class="kpi-row">
      <div class="kpi kpi-total"><div class="value">${plNum(d.total, 0)}</div><div class="label">${filtrado ? `Registros (de ${plNum(d.totalGeral, 0)})` : "Registros"}</div></div>
      <div class="kpi accent-blue"><div class="value">${ms.length}</div><div class="label">Questões (colunas)</div></div>
      <div class="kpi ${preench >= 90 ? "accent-green" : preench >= 60 ? "accent-amber" : "accent-red"}"><div class="value">${preench}%</div><div class="label">Preenchimento médio</div></div>
      <div class="kpi"><div class="value value-sm">${plHora(d.atualizadoEm)}</div><div class="label">Versão recebida às</div></div>
    </div>`;
}

function plCardHTML(m, i){
  const pctResp = m.total ? Math.round((m.preenchidas / m.total) * 100) : 0;
  let corpo = "";
  if (m.tipo === "categoria" || m.tipo === "multipla"){
    const ativo = PL.filtros[m.nome];
    const maior = Math.max(1, ...m.distribuicao.map(o => o.pct));
    corpo = `<div class="pl-dist">${m.distribuicao.map((o, j) => `
      <button class="pl-opc ${ativo === o.valor ? "is-on" : ""} ${o.outros ? "is-outros" : ""}" data-col="${i}" data-opc="${j}"
        ${o.outros ? "disabled title=\"Respostas menos frequentes agrupadas\"" : `title="Filtrar por: ${esc(o.valor)}"`}>
        <span class="pl-opc-nome">${esc(o.valor)}</span>
        <span class="pl-bar"><span style="width:${(o.pct / maior) * 100}%"></span></span>
        <span class="pl-opc-num">${plNum(o.qtd, 0)}</span>
        <span class="pl-opc-pct">${plNum(o.pct, 1)}%</span>
      </button>`).join("") || `<div class="pl-vazio">Sem respostas</div>`}</div>
      ${m.tipo === "multipla" ? `<p class="pl-nota">Cada registro pode marcar várias opções; o % é sobre quem respondeu.</p>` : ""}`;
  } else if (["numero", "percentual", "duracao"].includes(m.tipo)){
    const f = (v) => esc(plFmt(v, m.tipo)) || "—";
    corpo = m.media === undefined ? `<div class="pl-vazio">Sem valores</div>` : `
      <div class="pl-stats">
        <div><small>Média</small><strong>${f(m.media)}</strong></div>
        <div><small>Mediana</small><strong>${f(m.mediana)}</strong></div>
        ${m.tipo === "percentual" ? "" : `<div><small>Soma</small><strong>${f(m.soma)}</strong></div>`}
        <div><small>Mínimo</small><strong>${f(m.min)}</strong></div>
        <div><small>Máximo</small><strong>${f(m.max)}</strong></div>
      </div>`;
  } else if (m.tipo === "data"){
    const maior = Math.max(1, ...(m.porMes || []).map(x => x.qtd));
    corpo = !m.min ? `<div class="pl-vazio">Sem datas</div>` : `
      <div class="pl-stats">
        <div><small>Primeira</small><strong title="${plData(m.min)}">${fmtDate(m.min)}</strong></div>
        <div><small>Última</small><strong title="${plData(m.max)}">${fmtDate(m.max)}</strong></div>
      </div>
      ${m.porMes.length > 1 ? `<div class="pl-meses" aria-label="Registros por mês">${m.porMes.map(x => `
        <div class="pl-mes" title="${plMes(x.mes)}: ${x.qtd}"><span style="height:${(x.qtd / maior) * 100}%"></span><small>${plMes(x.mes)}</small></div>`).join("")}</div>` : ""}`;
  } else {
    corpo = `
      <div class="pl-stats">
        <div><small>Respostas</small><strong>${plNum(m.preenchidas, 0)}</strong></div>
        <div><small>Diferentes</small><strong>${plNum(m.distintos, 0)}</strong></div>
      </div>
      <p class="pl-nota">Texto livre: veja as respostas na tabela abaixo.</p>`;
  }
  return `
    <article class="pl-card">
      <header>
        <h3 title="${esc(m.nome)}">${esc(m.nome)}</h3>
        <span class="pl-tipo">${PL_TIPOS[m.tipo] || m.tipo}</span>
      </header>
      <div class="pl-resp">
        <span>${plNum(m.preenchidas, 0)} preenchida(s)${m.vazias ? ` · ${plNum(m.vazias, 0)} em branco` : ""}</span>
        <span class="pl-resp-bar" title="${pctResp}% preenchido"><span style="width:${pctResp}%"></span></span>
      </div>
      ${corpo}
    </article>`;
}

/* exporta indicadores + resumo de cada questão + registros (com filtros aplicados) */
function plExport(tela, d){
  if (!d.metricas && !d.indicadores){ App.setExport(tela, null); return; }
  App.setExport(tela, () => {
    const resumo = [];
    const q = d.indicadores;
    if (q){
      for (const s of q.secoes) for (const i of s.itens){
        resumo.push([`IMR ${i.n} · ${i.nome}`, `${i.valor === null ? "sem dados" : plFmt(i.valor, i.formato)} · meta ${i.meta || "—"} · ${i.pontos ?? "—"} pts · ${i.status}`, "text"]);
      }
      for (const t of q.totais) resumo.push([t.rotulo, plFmt(t.valor, t.formato === "percentual" ? "percentual" : "numero") || "0", "text"]);
    }
    if (d.metricas){
      resumo.push([`Aba ${d.aba}: registros`, d.total, "number"]);
      for (const m of d.metricas){
        let txt;
        if ((m.tipo === "categoria" || m.tipo === "multipla") && m.distribuicao.length){
          txt = m.distribuicao.slice(0, 5).map(o => `${o.valor}: ${o.qtd} (${plNum(o.pct, 1)}%)`).join(" · ");
        } else if (["numero", "percentual", "duracao"].includes(m.tipo) && m.media !== undefined){
          txt = `média ${plFmt(m.media, m.tipo)} · mín ${plFmt(m.min, m.tipo)} · máx ${plFmt(m.max, m.tipo)}`;
        } else if (m.tipo === "data" && m.min){
          txt = `de ${plData(m.min)} a ${plData(m.max)}`;
        } else {
          txt = `${m.preenchidas} preenchida(s), ${m.distintos ?? 0} diferente(s)`;
        }
        resumo.push([m.nome, txt, "text"]);
      }
    }
    const filtros = Object.entries(d.filtros || {}).map(([c, v]) => `${c} = ${v}`).join("; ");
    const cols = d.colunas || [];
    return {
      titulo: `Planilha ao vivo · ${d.fonte?.nome || "Excel"}`,
      subtitulo: `${d.aba ? `Aba ${d.aba}` : ""}${filtros ? ` · filtros: ${filtros}` : ""} · versão de ${fmtDateTime(d.atualizadoEm)}`,
      resumo,
      // percentual e tempo vão como texto formatado: o Excel exportado mostra igual à tela
      colunas: cols.map(c => ({ label: c.nome, type: c.tipo === "numero" ? "number" : c.tipo === "data" ? "date" : "text" })),
      linhas: (d.linhas || []).map(l => l.map((v, i) => {
        const t = cols[i].tipo;
        if (t === "data") return v ? String(v).slice(0, 10) : v;
        if (t === "percentual" || t === "duracao") return plFmt(v, t);
        return v;
      })),
    };
  });
}
