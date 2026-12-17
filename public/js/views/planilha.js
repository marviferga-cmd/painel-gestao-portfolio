/* Tela: planilha ao vivo (Excel do SharePoint) com as métricas de cada questão.
   O servidor lê a planilha e calcula tudo; aqui só desenhamos. Quando chega uma
   versão nova o servidor avisa por eventos (SSE) e a tela recarrega na hora. */

const PL = { aba: null, filtros: {}, busca: "", imrFiltro: "todos", dados: null, es: null, relogio: null };
const PL_MAX_TABELA = 300;

const PL_TIPOS = {
  categoria: "Escolha", multipla: "Múltipla escolha", numero: "Número", percentual: "Percentual",
  duracao: "Tempo", data: "Data", texto: "Texto livre",
};
const PL_STATUS = { "Na meta": "ok", "Atenção": "serious", "Fora da meta": "bad", "Sem dados": "neutral", "Sem pontuação": "neutral" };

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
        <div id="plDiario"></div>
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
      $("plDiario").innerHTML = Object.keys(PL.filtros).length ? "" : plEvolucaoDiariaHTML(dados);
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
    const rel = e.target.closest("[data-relatorio]");
    if (rel){
      rel.disabled = true;
      try { await plRelatorioImr(PL.dados, rel.dataset.relatorio); toast("Relatório gerado"); }
      catch(err){ toast(err.message || "Não foi possível gerar o relatório", "bad"); }
      finally { rel.disabled = false; }
      return;
    }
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

  plTooltip(raiz);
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

/* ---------------- gráficos (SVG, uma série por gráfico, sem eixo duplo) ----------------
   Barras partem do zero, topo arredondado de 4px, 2px de respiro entre barras; a meta é
   uma linha tracejada neutra. Cada barra tem uma área de toque do tamanho da coluna
   com data-tip (tooltip). Cores vêm de classes CSS (tema claro/escuro). */

function plEscala(max){
  if (!(max > 0)) return 1;
  const e = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 2.5, 5, 10].map(m => m * e).find(v => v >= max) ?? max;
}

/* pontos: [{ rotulo, v, tip }]  ref: [números|null] na mesma ordem (meta)  fmt: v → texto */
function plBarras(pontos, { fmt = (v) => plNum(v), ref = null, altura = 190, cor = "", eixo = true, largura = 600 } = {}){
  const W = largura, H = altura, ml = eixo ? 52 : 6, mr = 8, mt = 10, mb = 22;
  const pw = W - ml - mr, ph = H - mt - mb;
  const vals = pontos.map(p => p.v).filter(v => typeof v === "number");
  const refs = (ref || []).filter(v => typeof v === "number");
  const max = plEscala(Math.max(0, ...vals, ...refs) * 1.08);
  const y = (v) => mt + ph - (Math.max(0, v) / max) * ph;
  const n = Math.max(1, pontos.length), slot = pw / n;
  const bw = Math.max(2, Math.min(26, slot - 2));
  const cada = Math.ceil(n / 12);
  let out = "";
  if (eixo) for (const t of [0, 0.5, 1]){
    const yy = y(max * t);
    out += `<line class="plc-grid" x1="${ml}" x2="${W - mr}" y1="${yy}" y2="${yy}"/>`
      + `<text class="plc-eixo" x="${ml - 6}" y="${yy + 3.5}" text-anchor="end">${esc(fmt(max * t))}</text>`;
  }
  pontos.forEach((p, i) => {
    const cx = ml + slot * i + slot / 2, x = cx - bw / 2;
    if (typeof p.v === "number" && p.v > 0){
      const top = y(p.v), base = mt + ph, r = Math.min(4, bw / 2, base - top);
      out += `<path class="plc-bar ${cor}" d="M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + bw - r}Q${x + bw},${top} ${x + bw},${top + r}V${base}Z"/>`;
    }
    if (i % cada === 0) out += `<text class="plc-eixo" x="${cx}" y="${H - 6}" text-anchor="middle">${esc(p.rotulo)}</text>`;
  });
  if (refs.length){
    const pts = (ref || []).map((v, i) => typeof v === "number" ? `${ml + slot * i + slot / 2},${y(v)}` : null).filter(Boolean);
    if (pts.length > 1) out += `<polyline class="plc-ref" points="${pts.join(" ")}"/>`;
    else if (pts.length === 1) out += `<line class="plc-ref" x1="${ml}" x2="${W - mr}" y1="${pts[0].split(",")[1]}" y2="${pts[0].split(",")[1]}"/>`;
  }
  out += `<line class="plc-base" x1="${ml}" x2="${W - mr}" y1="${mt + ph}" y2="${mt + ph}"/>`;
  pontos.forEach((p, i) => { out += `<rect class="plc-hit" x="${ml + slot * i}" y="${mt}" width="${slot}" height="${ph}" data-tip="${esc(p.tip)}"/>`; });
  return `<svg class="plc" viewBox="0 0 ${W} ${H}" role="img" preserveAspectRatio="xMidYMid meet">${out}</svg>`;
}

/* barras empilhadas por situação (contagem por mês); status sempre com rótulo na legenda */
const PL_SITUACOES = [["naMeta", "Na meta", "ok"], ["atencao", "Atenção", "serious"], ["fora", "Fora da meta", "bad"], ["semDados", "Sem dados", "neutral"]];
function plEmpilhadas(meses, largura = 360){
  const W = largura, H = 190, ml = 34, mr = 8, mt = 10, mb = 22, pw = W - ml - mr, ph = H - mt - mb;
  const max = Math.max(1, ...meses.map(m => PL_SITUACOES.reduce((s, [k]) => s + (m[k] || 0), 0)));
  const slot = pw / Math.max(1, meses.length), bw = Math.min(40, (slot - 8) * 0.6);
  // laranja e vermelho são parecidos para daltônicos: "Fora da meta" leva hachura e todo segmento tem o número ao lado
  let out = `<defs><pattern id="plHachura" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" class="plc-st bad"/><line x1="0" y1="0" x2="0" y2="6" class="plc-hachura"/></pattern></defs>`;
  for (const t of [0, 0.5, 1]){
    const yy = mt + ph - t * ph;
    out += `<line class="plc-grid" x1="${ml}" x2="${W - mr}" y1="${yy}" y2="${yy}"/><text class="plc-eixo" x="${ml - 6}" y="${yy + 3.5}" text-anchor="end">${Math.round(max * t)}</text>`;
  }
  meses.forEach((m, i) => {
    const cx = ml + slot * i + slot / 2, x = cx - bw / 2 - 8;
    let base = mt + ph, ultimoRot = Infinity;
    for (const [k, , tom] of PL_SITUACOES){
      const q = m[k] || 0; if (!q) continue;
      const h = (q / max) * ph, gap = 2;
      out += `<rect class="plc-st ${tom}" x="${x}" y="${base - h + gap / 2}" width="${bw}" height="${Math.max(1, h - gap)}" rx="2" ${tom === "bad" ? `style="fill:url(#plHachura)"` : ""}/>`;
      const ry = Math.min(base - h / 2 + 3.5, ultimoRot - 11);   // rótulos não se sobrepõem
      out += `<text class="plc-rot" x="${x + bw + 4}" y="${ry}">${q}</text>`;
      ultimoRot = ry;
      base -= h;
    }
    out += `<text class="plc-eixo" x="${cx}" y="${H - 6}" text-anchor="middle">${esc(plMesCurto(m.mes))}</text>`;
    out += `<rect class="plc-hit" x="${ml + slot * i}" y="${mt}" width="${slot}" height="${ph}" data-tip="${esc(`${plMesLongo(m.mes)}\n` + PL_SITUACOES.map(([k, rot]) => `${rot}: ${m[k] || 0}`).join("\n"))}"/>`;
  });
  return `<svg class="plc" viewBox="0 0 ${W} ${H}" role="img">${out}</svg>`;
}

/* minilinha de tendência do indicador nos meses (2px, ponto no último mês) */
function plSpark(valores, limite, fmt, meses){
  const pts = valores.map((v, i) => ({ v, i })).filter(p => typeof p.v === "number");
  if (pts.length < 2) return "";
  const W = 120, H = 30, m = 4;
  const todos = pts.map(p => p.v).concat(typeof limite === "number" ? [limite] : []);
  let lo = Math.min(...todos), hi = Math.max(...todos);
  if (hi === lo){ hi += 1; lo -= 1; }
  const x = (i) => m + (i / Math.max(1, valores.length - 1)) * (W - 2 * m);
  const y = (v) => H - m - ((v - lo) / (hi - lo)) * (H - 2 * m);
  const ult = pts[pts.length - 1];
  const tip = `Últimos meses:\n` + valores.map((v, i) => `${plMesLongo(meses[i])}: ${typeof v === "number" ? fmt(v) : "—"}`).join("\n");
  return `<svg class="plc-spark" viewBox="0 0 ${W} ${H}" data-tip="${esc(tip)}" role="img" aria-label="${esc(tip)}">
    ${typeof limite === "number" ? `<line class="plc-ref" x1="${m}" x2="${W - m}" y1="${y(limite)}" y2="${y(limite)}"/>` : ""}
    <polyline class="plc-linha" points="${pts.map(p => `${x(p.i)},${y(p.v)}`).join(" ")}"/>
    <circle class="plc-ponto" cx="${x(ult.i)}" cy="${y(ult.v)}" r="3"/>
  </svg>`;
}

const PL_MESES_CURTOS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const PL_MESES_LONGOS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const plMesCurto = (ym) => ym ? `${PL_MESES_CURTOS[Number(ym.slice(5, 7)) - 1]}/${ym.slice(2, 4)}` : "—";
const plMesLongo = (ym) => ym ? `${PL_MESES_LONGOS[Number(ym.slice(5, 7)) - 1]}/${ym.slice(0, 4)}` : "—";

/* tooltip único da tela, alimentado por data-tip */
function plTooltip(raiz){
  let tip = document.getElementById("plTip");
  if (!tip){ tip = document.createElement("div"); tip.id = "plTip"; tip.className = "pl-tip"; tip.hidden = true; document.body.appendChild(tip); }
  const mostrar = (e) => {
    const alvo = e.target.closest?.("[data-tip]");
    if (!alvo || !raiz.contains(alvo)){ tip.hidden = true; return; }
    tip.textContent = alvo.dataset.tip;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
    if (y + r.height > innerHeight - 8) y = e.clientY - r.height - 14;
    tip.style.left = `${x}px`; tip.style.top = `${y}px`;
    raiz.querySelectorAll(".plc-hit.is-on").forEach(el => el !== alvo && el.classList.remove("is-on"));
    alvo.classList.add("is-on");
  };
  raiz.addEventListener("mousemove", mostrar);
  raiz.addEventListener("mouseleave", () => { tip.hidden = true; raiz.querySelectorAll(".plc-hit.is-on").forEach(el => el.classList.remove("is-on")); });
}

/* ---------------- quadro de indicadores (IMR) ---------------- */

function plFolgaTexto(i){
  if (i.folga === null || i.folga === undefined || !i.limite) return "";
  const v = Math.abs(i.folga);
  const t = i.formato === "percentual" ? `${plNum(v * 100, 2)} p.p.` : i.formato === "duracao" ? plDuracao(v) : plNum(v, 2);
  if (i.folga >= 0) return `folga de ${t}`;
  return i.limite.op.startsWith(">") ? `faltam ${t}` : `${t} acima do limite`;
}

/* barra valor × meta: o traço vertical é o limite */
function plBarraMeta(i){
  if (typeof i.valor !== "number" || !i.limite) return "";
  const lim = i.limite.valor, maior = i.limite.op.startsWith(">");
  let ini = 0, fim;
  if (maior && i.formato === "percentual"){ ini = Math.max(0, Math.min(i.valor, lim - (1 - lim) * 1.5)); fim = 1; }
  else fim = Math.max(lim * (maior ? 1.5 : 2), i.valor * 1.1) || 1;
  const pos = (v) => Math.max(0, Math.min(100, ((v - ini) / (fim - ini)) * 100));
  return `<div class="pl-meta-bar" aria-hidden="true"><span class="pl-meta-fill" style="width:${pos(i.valor)}%"></span><span class="pl-meta-lim" style="left:${pos(lim)}%"></span></div>`;
}

function plImrHTML(q){
  const itens = q.secoes.flatMap(s => s.itens);
  const conta = (st) => itens.filter(i => i.status === st).length;
  const perto = itens.filter(i => i.perto).length;
  const total = (re) => q.totais.find(t => re.test(t.rotulo.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()));
  const pontTotal = total(/^pontuacao total/) ?? total(/^pontuacao/);
  const abat = total(/^abatimento/);
  const filtros = [["todos", "Todos", itens.length], ["perto", "Perto do limite", perto], ["Fora da meta", "Fora da meta", conta("Fora da meta")],
    ["Atenção", "Atenção", conta("Atenção")], ["Sem dados", "Sem dados", conta("Sem dados")]];
  const passa = (i) => PL.imrFiltro === "todos" || (PL.imrFiltro === "perto" ? i.perto : i.status === PL.imrFiltro);
  const hist = q.historico || [];
  const mesTitulo = q.mes ? ` · ${plMesLongo(q.mes)}` : "";

  return `
    <div class="kpi-row">
      <div class="kpi accent-green"><div class="value">${conta("Na meta")}<small class="pl-de"> / ${itens.length}</small></div><div class="label">Na meta</div></div>
      <div class="kpi accent-amber" title="Na meta, mas com menos de 25% da margem até o limite"><div class="value">${perto}</div><div class="label">Perto do limite</div></div>
      <div class="kpi accent-orange"><div class="value">${conta("Atenção")}</div><div class="label">Atenção (1ª faixa)</div></div>
      <div class="kpi accent-red"><div class="value">${conta("Fora da meta")}</div><div class="label">Fora da meta</div></div>
      ${pontTotal ? `<div class="kpi ${pontTotal.valor > 0 ? "accent-red" : "accent-green"}"><div class="value">${plNum(pontTotal.valor, 0)}</div><div class="label">Pontuação total</div></div>` : ""}
      ${abat ? `<div class="kpi ${abat.valor > 0 ? "accent-red" : "accent-green"}"><div class="value">${plFmt(abat.valor, abat.formato === "percentual" ? "percentual" : "numero") || "0"}</div><div class="label">Abatimento</div></div>` : ""}
    </div>
    ${hist.length >= 2 ? plEvolucaoHTML(hist) : ""}
    <div class="panel">
      <div class="panel-head">
        <div><h2>Indicadores do contrato${esc(mesTitulo)}</h2><p>Aba ${esc(q.aba)} · valor atingido, meta, folga e pontuação de cada indicador${hist.length >= 2 ? " · a linha mostra os últimos meses" : ""}</p></div>
        <div class="panel-actions">
          <button class="btn btn-sm" data-relatorio="pdf">${iconSVG("download")}Relatório PDF</button>
          <button class="btn btn-sm" data-relatorio="excel">${iconSVG("download")}Excel</button>
        </div>
      </div>
      <div class="chip-tabs" role="group" aria-label="Filtrar indicadores">
        ${filtros.map(([k, rot, n]) => `<button class="chip-tab ${PL.imrFiltro === k ? "active" : ""}" data-imr-filtro="${esc(k)}">${esc(rot)} <span>${n}</span></button>`).join("")}
      </div>
      ${q.secoes.map(s => {
        const vis = s.itens.filter(passa);
        if (!vis.length) return "";
        return `<section class="pl-secao">
          <h3>${esc(s.titulo)}</h3>
          <div class="pl-imr-grid">${vis.map(i => plImrCard(i, hist)).join("")}</div>
        </section>`;
      }).join("") || `<div class="empty-state" style="padding:28px">Nenhum indicador nessa situação.</div>`}
      ${q.totais.length ? `<div class="pl-totais">${q.totais.map(t => `<span>${esc(t.rotulo)}: <strong>${plFmt(t.valor, t.formato === "percentual" ? "percentual" : "numero") || "0"}</strong></span>`).join("")}</div>` : ""}
    </div>`;
}

function plEvolucaoHTML(hist){
  const fmtAbat = (v) => `${plNum((v || 0) * 100, 1)}%`;
  const meses = hist.map(h => h.mes);
  return `
    <div class="panel">
      <div class="panel-head"><div><h2>Evolução mensal</h2><p>${hist.length} meses recebidos · passe o mouse nas barras para ver os valores</p></div></div>
      <div class="pl-graficos">
        <figure class="pl-grafico">
          <figcaption>Pontuação total</figcaption>
          ${plBarras(hist.map(h => ({ rotulo: plMesCurto(h.mes), v: h.pontuacao, tip: `${plMesLongo(h.mes)}: ${plNum(h.pontuacao ?? 0, 0)} pontos` })), { fmt: (v) => plNum(v, 0), largura: 360 })}
        </figure>
        <figure class="pl-grafico">
          <figcaption>Abatimento aplicado</figcaption>
          ${plBarras(hist.map(h => ({ rotulo: plMesCurto(h.mes), v: h.abatimento, tip: `${plMesLongo(h.mes)}: ${fmtAbat(h.abatimento)} de abatimento` })), { fmt: fmtAbat, largura: 360 })}
        </figure>
        <figure class="pl-grafico">
          <figcaption>Situação dos indicadores</figcaption>
          ${plEmpilhadas(hist)}
          <div class="pl-legenda">${PL_SITUACOES.map(([, rot, tom]) => `<span><i class="plc-chave ${tom}"></i>${rot}</span>`).join("")}</div>
        </figure>
      </div>
      <details class="pl-tabela-hist">
        <summary>Ver os números em tabela</summary>
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>Mês</th><th>Pontuação</th><th>Abatimento</th><th>Na meta</th><th>Atenção</th><th>Fora da meta</th><th>Sem dados</th></tr></thead>
          <tbody>${hist.slice().reverse().map(h => `<tr><td>${esc(plMesLongo(h.mes))}</td><td class="mono">${plNum(h.pontuacao ?? 0, 0)}</td><td class="mono">${fmtAbat(h.abatimento)}</td>
            <td class="mono">${h.naMeta}</td><td class="mono">${h.atencao}</td><td class="mono">${h.fora}</td><td class="mono">${h.semDados}</td></tr>`).join("")}</tbody>
        </table></div>
      </details>
    </div>`;
}

function plImrCard(i, hist){
  const tom = PL_STATUS[i.status] || "neutral";
  const faixas = i.faixas.map(f => `${f.texto ? f.texto.replace(/\s+/g, " ") : "demais casos"} → ${f.pontos ?? "—"} pts`).join("\n");
  const folga = plFolgaTexto(i);
  const meses = (hist || []).map(h => h.mes);
  const spark = meses.length >= 2 ? plSpark(hist.map(h => h.valores[i.n]?.valor ?? null), i.limite?.valor, (v) => plFmt(v, i.formato), meses) : "";
  return `
    <article class="pl-imr tone-${i.perto ? "near" : tom}" title="${esc(`${i.n}. ${i.nome}\n\nFaixas:\n${faixas}`)}">
      <header><span class="pl-imr-n">Nº ${esc(i.n)}</span><span class="badge ${tom}">${esc(i.status)}</span></header>
      <h4>${esc(i.nome)}</h4>
      <div class="pl-imr-linha">
        <div class="pl-imr-valor">${i.valor === null ? "—" : esc(plFmt(i.valor, i.formato))}</div>
        ${spark}
      </div>
      ${plBarraMeta(i)}
      <footer>
        <span>Meta <strong>${esc(i.meta || "—")}</strong>${folga ? ` · <span class="${i.perto ? "t-perto" : i.folga < 0 ? "t-bad" : ""}">${esc(folga)}</span>` : ""}</span>
        <span class="pl-imr-pts ${i.pontos ? "has-pts" : ""}">${i.pontos === null ? "—" : `${plNum(i.pontos, 0)} pts`}</span>
      </footer>
      ${i.perto ? `<div class="pl-perto">${iconSVG("alert")}Perto do limite</div>` : ""}
    </article>`;
}

/* relatório próprio do IMR: uma linha por indicador */
function plRelatorioImr(d, tipo){
  const q = d.indicadores;
  const itens = q.secoes.flatMap(s => s.itens.map(i => ({ ...i, secao: s.titulo })));
  const conta = (st) => itens.filter(i => i.status === st).length;
  const dados = {
    arquivo: `relatorio-imr${q.mes ? `-${q.mes}` : ""}`,
    grupo: "Planilha ao vivo",
    titulo: `Relatório de IMR${q.mes ? ` · ${plMesLongo(q.mes)}` : ""}`,
    subtitulo: `${d.fonte?.nome || "Planilha"} · versão de ${fmtDateTime(d.atualizadoEm)}`,
    resumo: [
      ["Indicadores", itens.length, "number"], ["Na meta", conta("Na meta"), "number"],
      ["Perto do limite", itens.filter(i => i.perto).length, "number"], ["Atenção (1ª faixa)", conta("Atenção"), "number"],
      ["Fora da meta", conta("Fora da meta"), "number"], ["Sem dados", conta("Sem dados"), "number"],
      ...q.totais.map(t => [t.rotulo, plFmt(t.valor, t.formato === "percentual" ? "percentual" : "numero") || "0", "text"]),
    ],
    colunas: [
      { label: "Nº", type: "number" }, { label: "Serviço", type: "text" }, { label: "Indicador", type: "text" },
      { label: "Valor atingido", type: "text" }, { label: "Meta", type: "text" }, { label: "Folga", type: "text" },
      { label: "Pontos", type: "number" }, { label: "Situação", type: "text" },
    ],
    linhas: itens.map(i => [i.n, i.secao, i.nome, i.valor === null ? "—" : plFmt(i.valor, i.formato), i.meta || "—",
      plFolgaTexto(i) || "—", i.pontos, i.perto ? "Na meta (perto do limite)" : i.status]),
  };
  return tipo === "pdf" ? Exporter.pdf(dados) : Exporter.excel(dados);
}

/* gráficos do dia a dia de uma aba: data + colunas numéricas; "Meta" vira linha de referência */
function plEvolucaoDiariaHTML(d){
  const cols = d.colunas || [];
  const iData = cols.findIndex(c => c.tipo === "data");
  if (iData < 0) return "";
  const linhas = (d.linhas || []).filter(l => l[iData]).sort((a, b) => String(a[iData]).localeCompare(String(b[iData])));
  if (linhas.length < 3) return "";
  const ehMeta = (c) => /\bmeta\b/i.test(c.nome);
  const numericas = cols.map((c, i) => ({ ...c, i })).filter(c => ["numero", "percentual", "duracao"].includes(c.tipo));
  const metas = numericas.filter(ehMeta);
  const series = numericas.filter(c => !ehMeta(c) && !/^(id|n[ºo°]?|item|coluna [a-z]+)$/i.test(c.nome)).slice(0, 6);
  if (!series.length) return "";
  const dia = (v) => String(v).slice(8, 10);
  return `
    <div class="pl-diario">
      <h3>Evolução diária</h3>
      <div class="pl-graficos">${series.map(c => {
        const meta = metas.filter(m => m.tipo === c.tipo);
        const ref = meta.length === 1 ? linhas.map(l => l[meta[0].i]) : null;
        const f = (v) => plFmt(v, c.tipo) || "0";
        const pontos = linhas.map(l => ({ rotulo: dia(l[iData]), v: l[c.i],
          tip: `${plData(l[iData])}\n${c.nome}: ${typeof l[c.i] === "number" ? f(l[c.i]) : "sem valor"}${ref && typeof l[meta[0].i] === "number" ? `\nMeta: ${f(l[meta[0].i])}` : ""}` }));
        const vals = linhas.map(l => l[c.i]).filter(v => typeof v === "number");
        const media = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
        return `<figure class="pl-grafico">
          <figcaption>${esc(c.nome)}<span>${media === null ? "" : `média ${esc(f(media))}`}${ref ? ` · <i class="plc-chave ref"></i>meta` : ""}</span></figcaption>
          ${plBarras(pontos, { fmt: f, ref, altura: 170 })}
        </figure>`;
      }).join("")}</div>
    </div>`;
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
