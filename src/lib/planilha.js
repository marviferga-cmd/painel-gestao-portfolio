/* =========================================================
   PLANILHA AO VIVO — leitura e métricas (funções puras)
   Recebe abas já carregadas pelo ExcelJS.

   lerAba(ws)        tabela da aba: acha o cabeçalho (que pode não estar na
                     linha 1, ter células mescladas ou ocupar duas linhas) e
                     devolve { colunas, formatos, linhas }
   lerIndicadores(ws) quadro de indicadores (IMR) com "Indicador", faixas de
                     meta/pontuação, "Valor atingido" e "Pontuação aplicada"
   analisar(dados)   métricas de cada coluna ("questão"), com filtros

   Tipos de coluna:
     numero     soma, média, mediana, mínimo e máximo
     percentual igual a número; valores guardados como fração (0,95 = 95%)
     duracao    igual a número; valores em segundos (células h:mm:ss)
     data       primeira, última e quantidade por mês
     categoria  contagem e % de cada resposta
     multipla   respostas separadas por ";" (ex.: Microsoft Forms)
     texto      respostas livres: preenchidas e únicas
   ========================================================= */

const MAX_CATEGORIAS = 12;   // além disso, o resto vira "Outros"
const MAX_DISTINTOS = 30;    // mais respostas diferentes que isso = texto livre
const NUMERICOS = new Set(["numero", "percentual", "duracao"]);
const VAZIOS = new Set(["--", "-", "—", "–", "#N/D", "#N/A", "N/A"]);
const DIAS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];

/* ---------------- células ---------------- */

/* Valor de uma célula do ExcelJS → texto, número, Date ou null.
   O ExcelJS não devolve o resultado de fórmulas que valem 0 (o arquivo guarda
   <v>0</v>, mas `result` vem vazio): fórmula sem resultado conta como 0. */
export function valorCelula(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === "string") {
    const s = v.trim();
    return s === "" || VAZIOS.has(s) ? null : s;
  }
  if (typeof v === "number") return Number.isFinite(v) && Math.abs(v) < 1e15 ? v : null;
  if (typeof v === "boolean") return v ? "Sim" : "Não";
  if (typeof v === "object") {
    if ("formula" in v || "sharedFormula" in v) return v.result === undefined ? 0 : valorCelula(v.result);
    if ("result" in v) return valorCelula(v.result);
    if (Array.isArray(v.richText)) return valorCelula(v.richText.map((p) => p.text).join(""));
    if ("text" in v) return valorCelula(v.text);                         // hiperlink
    if ("error" in v) return null;                                       // #N/D, #DIV/0!…
  }
  return valorCelula(String(v));
}

const ehHora = (fmt) => /(\[h+\]|h+:mm|mm:ss)/i.test(fmt) && !/[yd]/i.test(fmt.replace(/\[[^\]]*\]/g, ""));

/* Célula → { v, tipo }: aplica o formato do Excel (%, h:mm:ss, dia da semana). */
export function lerCelula(cell) {
  const fmt = String(cell.numFmt ?? "");
  const v = valorCelula(cell.value);
  if (v instanceof Date) {
    if (v.getUTCFullYear() <= 1900) {                        // hora sem data (base 1899-12-30) = duração
      return { v: Math.round((v.getTime() - Date.UTC(1899, 11, 30)) / 1000), tipo: "duracao" };
    }
    if (/^\s*d{4}\s*;?@?\s*$/i.test(fmt)) return { v: DIAS[v.getUTCDay()], tipo: "texto" };
    return { v, tipo: "data" };
  }
  if (typeof v === "number") {
    if (fmt.includes("%")) return { v, tipo: "percentual" };
    if (ehHora(fmt)) return { v: Math.round(v * 86400), tipo: "duracao" };
    return { v, tipo: "numero" };
  }
  return { v, tipo: v === null ? null : "texto" };
}

export const letraColuna = (n) => {
  let s = "";
  for (let i = n; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};

/* Aba → grade { r, cels: Map(coluna → { v, tipo, rotulo }) }.
   Em células mescladas só a principal tem valor; as demais guardam o rótulo
   (texto da principal), usado apenas no cabeçalho. */
function grade(ws) {
  const linhas = [];
  ws.eachRow({ includeEmpty: false }, (row, r) => {
    const cels = new Map();
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const escrava = cell.isMerged && cell.master && cell.master.address !== cell.address;
      const lida = lerCelula(escrava ? cell.master : cell);
      const rotulo = lida.tipo === "texto" ? lida.v : null;
      if (escrava) { if (rotulo) cels.set(col, { v: null, tipo: null, rotulo }); return; }
      if (lida.v !== null) cels.set(col, { ...lida, rotulo });
    });
    if (cels.size) linhas.push({ r, cels });
  });
  return linhas;
}

const textosPrincipais = (l) => [...l.cels.values()].filter((c) => c.tipo === "texto");
const valoresNumericos = (l) => [...l.cels.values()].filter((c) => c.tipo && c.tipo !== "texto").length;

/* Escolhe o cabeçalho: a linha de texto logo acima da primeira linha com dados
   numéricos/datas. Se a linha anterior também for de rótulos, os dois níveis se juntam. */
function acharCabecalho(g) {
  for (let i = 1; i < g.length; i++) {
    if (valoresNumericos(g[i]) < 2) continue;
    for (let h = i - 1; h >= Math.max(0, i - 3); h--) {
      if (textosPrincipais(g[h]).length < 2) continue;
      const cima = g[h - 1];
      const doisNiveis = cima && cima.r === g[h].r - 1
        && new Set(textosPrincipais(cima).map((c) => c.v)).size >= 2 && valoresNumericos(cima) === 0;
      return { h, cima: doisNiveis ? h - 1 : null, dados: h + 1 };
    }
  }
  const h = g.findIndex((l) => textosPrincipais(l).length >= 1);
  return { h: Math.max(0, h), cima: null, dados: Math.max(0, h) + 1 };
}

const nomeColuna = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).replace(/\s+/g, " ").trim());

export function lerAba(ws) {
  const g = grade(ws);
  if (!g.length) return { colunas: [], formatos: [], linhas: [] };
  const { h, cima, dados } = acharCabecalho(g);
  const cab = g[h].cels;
  const sup = cima !== null ? g[cima].cels : new Map();

  // colunas: do primeiro ao último rótulo do cabeçalho (tabelas auxiliares ao lado ficam de fora)
  const rotulos = [...new Set([...cab.keys(), ...sup.keys()])].filter((c) => cab.get(c)?.rotulo || sup.get(c)?.rotulo);
  if (!rotulos.length) return { colunas: [], formatos: [], linhas: [] };
  const ini = Math.min(...rotulos), fim = Math.max(...rotulos);
  const indices = [];
  for (let c = ini; c <= fim; c++) indices.push(c);

  const corpo = g.slice(dados).map((l) => indices.map((c) => l.cels.get(c) ?? null));
  // descarta colunas sem rótulo e sem nenhum valor (sobras de formatação)
  const uteis = indices.map((c, k) => cab.get(c)?.rotulo || sup.get(c)?.rotulo || corpo.some((l) => l[k]?.v != null));

  const vistos = new Map();
  const colunas = [], formatos = [], pos = [];
  indices.forEach((c, k) => {
    if (!uteis[k]) return;
    const a = sup.get(c)?.rotulo, b = cab.get(c)?.rotulo;
    let nome = a && b && nomeColuna(a) !== nomeColuna(b) ? `${nomeColuna(a)} · ${nomeColuna(b)}` : nomeColuna(b ?? a ?? `Coluna ${letraColuna(c)}`);
    const n = (vistos.get(nome) ?? 0) + 1;
    vistos.set(nome, n);
    if (n > 1) nome = `${nome} (${n})`;
    // formato = o tipo mais comum entre as células preenchidas
    const cont = new Map();
    for (const l of corpo) if (l[k]?.tipo) cont.set(l[k].tipo, (cont.get(l[k].tipo) ?? 0) + 1);
    colunas.push(nome);
    formatos.push([...cont.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? "texto");
    pos.push(k);
  });
  const linhas = corpo
    .map((l) => pos.map((k) => l[k]?.v ?? null))
    .filter((l) => l.some((v) => v !== null));
  return { colunas, formatos, linhas };
}

/* ---------------- quadro de indicadores (IMR) ---------------- */

const norm = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/* ---------------- meta e folga ----------------
   "<= 5%", ">=90%", "<=30 segundos", "<= 5 minutos", ">=150" → { op, limite } na unidade
   do valor (fração para %, segundos para tempo). A folga diz quanto falta para estourar. */

const UNIDADES = [[/^%/, (n) => n / 100], [/^(min|minutos?)/, (n) => n * 60], [/^(h|horas?)\b/, (n) => n * 3600], [/^(s|seg|segundos?)\b/, (n) => n]];

/* todas as comparações de uma faixa: "> 5% e <= 7%" → [{ op: ">", limite: 0.05 }, { op: "<=", limite: 0.07 }] */
export function lerLimites(texto, formato) {
  const t = norm(texto).replace(/<\s*=/g, "<=").replace(/>\s*=/g, ">=").replace(/=\s*</g, "<=").replace(/=\s*>/g, ">=");
  const achados = [...t.matchAll(/(<=|>=|<|>)\s*([\d.,]+)\s*([a-z%]*)/g)];
  // unidade escrita só no último número ("<95 e >=90%") vale para todos
  const unidadeGeral = [...achados].reverse().map((m) => m[3]).find((u) => UNIDADES.some(([re]) => re.test(u)));
  return achados.map((m) => {
    let n = Number(m[2].replace(/\.(?=\d{3}\b)/g, "").replace(",", "."));
    const conv = UNIDADES.find(([re]) => re.test(m[3] || unidadeGeral || ""))?.[1];
    if (conv) n = conv(n);
    else if (formato === "percentual" && n > 1) n /= 100;
    return { op: m[1], limite: n };
  }).filter((x) => Number.isFinite(x.limite));
}

export function lerMeta(texto, formato) {
  return lerLimites(texto, formato)[0] ?? null;
}

/* folga > 0: dentro da meta por essa margem; < 0: estourou.
   proximidade: folga medida em larguras da 1ª faixa de penalidade ("> 5% e <= 7%" = 2 p.p.);
   sem essa faixa, em fração do espaço até o extremo (0% ou 100%). */
export function folgaMeta(valor, meta, formato, faixa = null) {
  if (typeof valor !== "number" || !meta) return null;
  const maior = meta.op.startsWith(">");
  const folga = maior ? valor - meta.limite : meta.limite - valor;
  if (faixa > 0) return { folga, proximidade: folga / faixa, base: "faixa" };
  const espaco = maior ? (formato === "percentual" ? 1 - meta.limite : meta.limite) : meta.limite;
  return { folga, proximidade: espaco > 0 ? folga / espaco : null, base: "espaco" };
}

const MESES = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/* "RGS e TANS dezembro2026.xlsx" → "2026-12" */
export function mesDoNome(nome) {
  const t = norm(nome);
  const i = MESES.findIndex((m) => t.includes(m));
  const ano = t.match(/(20\d{2})/)?.[1];
  return i >= 0 && ano ? `${ano}-${String(i + 1).padStart(2, "0")}` : null;
}

/* Encontra o quadro de indicadores e devolve { mes, secoes, totais } ou null. */
export function lerIndicadores(ws) {
  const g = grade(ws);
  const txt = (l, c) => l?.cels.get(c)?.rotulo ?? null;
  const acha = (l, re) => [...l.cels.entries()].find(([, c]) => c.tipo === "texto" && re.test(norm(c.v)))?.[0];

  const h = g.findIndex((l) => acha(l, /indicador/) && acha(l, /valor atingido/));
  if (h < 0) return null;
  const cab = g[h], sub = g[h + 1];
  const col = {
    n: acha(cab, /^n[oº°.]?\s*$|^n[uú]mero$|^item$/) ?? Math.min(...cab.cels.keys()),
    nome: acha(cab, /indicador/),
    faixa: acha(cab, /niveis|meta/),
    valor: acha(cab, /valor atingido/),
    aplicada: acha(cab, /pontuacao aplicada|pontos aplicados/),
  };
  col.pontos = (sub && acha(sub, /^pontuacao$|^pontos$/)) ?? null;

  // "Mês de referência:" no cabeçalho do relatório
  let mes = null;
  for (const l of g.slice(0, h)) {
    const c = acha(l, /mes de referencia/);
    if (c === undefined) continue;
    const v = [...l.cels.entries()].find(([k, x]) => k > c && x.v !== null)?.[1]?.v;
    if (v instanceof Date) mes = v.toISOString().slice(0, 7);
  }

  const secoes = [];
  let secao = null, item = null;
  // título da primeira seção costuma vir logo acima do cabeçalho ("Serviço de atendimento de 1º nível")
  const acima = g[h - 1];
  const titulos = acima && acima.r >= cab.r - 2 && valoresNumericos(acima) === 0 ? [...new Set(textosPrincipais(acima).map((c) => c.v))] : [];
  if (titulos.length === 1) { secao = { titulo: String(titulos[0]).replace(/\s+/g, " ").trim(), itens: [] }; secoes.push(secao); }
  const totais = [];
  let fimQuadro = false;
  for (const l of g.slice(h + 1)) {
    const n = l.cels.get(col.n);
    const nomeCel = l.cels.get(col.nome);
    const rotuloLinha = n?.tipo === "texto" ? n.v : null;
    if (nomeCel?.tipo === "texto" && /criterios gerais/.test(norm(nomeCel.v))) { fimQuadro = true; item = null; continue; }
    // linhas de total: "Pontuação - Níveis de Serviço", "Pontuação Total", "Abatimento…"
    if (rotuloLinha && /^(pontuacao|abatimento|total)/.test(norm(rotuloLinha))) {
      const val = [...l.cels.entries()].find(([c, x]) => c !== col.n && x.tipo && x.tipo !== "texto")?.[1];
      totais.push({ rotulo: rotuloLinha.replace(/\s+/g, " ").trim(), valor: val?.v ?? 0, formato: val?.tipo ?? "numero" });
      continue;
    }
    if (fimQuadro) continue;
    if (rotuloLinha && !nomeCel?.tipo && !/^(meta|pontuacao)/.test(norm(rotuloLinha))) {   // título de seção
      secao = { titulo: rotuloLinha.replace(/\s+/g, " ").trim(), itens: [] };
      secoes.push(secao);
      item = null;
      continue;
    }
    const faixa = { texto: txt(l, col.faixa), pontos: col.pontos ? l.cels.get(col.pontos)?.v ?? null : null };
    if (n && n.tipo === "numero" && nomeCel?.tipo === "texto") {
      if (!secao) { secao = { titulo: "Indicadores", itens: [] }; secoes.push(secao); }
      const valor = l.cels.get(col.valor);
      const aplicada = col.aplicada ? l.cels.get(col.aplicada) : null;
      item = {
        n: n.v,
        nome: String(nomeCel.v).replace(/\s+/g, " ").trim(),
        valor: valor && valor.tipo !== "texto" ? valor.v : null,
        formato: valor?.tipo && valor.tipo !== "texto" ? valor.tipo : "percentual",
        pontos: typeof aplicada?.v === "number" ? aplicada.v : null,
        faixas: [],
      };
      secao.itens.push(item);
      if (faixa.texto || typeof faixa.pontos === "number") item.faixas.push(faixa);
    } else if (item && !n?.tipo && (faixa.texto || typeof faixa.pontos === "number")) {
      item.faixas.push(faixa);
    }
  }
  if (!secoes.some((s) => s.itens.length)) return null;

  for (const s of secoes) {
    for (const it of s.itens) {
      const max = Math.max(0, ...it.faixas.map((f) => (typeof f.pontos === "number" ? f.pontos : 0)));
      it.meta = it.faixas[0]?.texto ? String(it.faixas[0].texto).replace(/\s+/g, " ").trim() : null;
      it.status = it.valor === null ? "Sem dados"
        : it.pontos === null ? "Sem pontuação"
        : it.pontos === 0 ? "Na meta"
        : it.pontos >= max ? "Fora da meta" : "Atenção";
      const meta = it.meta ? lerMeta(it.meta, it.formato) : null;
      const lim2 = it.faixas[1]?.texto ? lerLimites(it.faixas[1].texto, it.formato) : [];
      const faixa = lim2.length >= 2 ? Math.abs(lim2[1].limite - lim2[0].limite) : null;
      const f = folgaMeta(it.valor, meta, it.formato, faixa);
      it.limite = meta ? { op: meta.op, valor: meta.limite } : null;
      it.folga = f ? f.folga : null;
      it.faixaPenalidade = faixa;
      // na meta, mas a menos de meia faixa de penalidade do limite (ou de 25% da sobra, sem faixa)
      it.perto = it.status === "Na meta" && typeof f?.proximidade === "number" && f.folga >= 0
        && f.proximidade < (f.base === "faixa" ? 0.5 : 0.25);
    }
  }
  return { mes, secoes: secoes.filter((s) => s.itens.length), totais };
}

/* ---------------- tipos ---------------- */

const opcoesMultipla = (v) => String(v).split(";").map((s) => s.trim()).filter(Boolean);

export function inferirTipo(valores, formato) {
  const cheios = valores.filter((v) => v !== null);
  if (!cheios.length) return "texto";
  const parte = (fn) => cheios.filter(fn).length / cheios.length;
  if ((formato === "duracao" || formato === "percentual") && parte((v) => typeof v === "number") >= 0.8) return formato;
  if (parte((v) => v instanceof Date) >= 0.8) return "data";
  if (parte((v) => typeof v === "number") >= 0.8) {
    // poucos valores inteiros repetidos (ex.: notas 1 a 5) funcionam melhor como categoria
    const distintos = new Set(cheios).size;
    const inteirosPequenos = cheios.every((v) => typeof v !== "number" || (Number.isInteger(v) && Math.abs(v) <= 10));
    return inteirosPequenos && distintos <= 11 && cheios.length >= distintos * 2 ? "categoria" : "numero";
  }
  const textos = cheios.map(String);
  const distintos = new Set(textos).size;
  if (parte((v) => String(v).includes(";")) >= 0.3) {
    const opcoes = new Set(textos.flatMap(opcoesMultipla));
    if (opcoes.size <= MAX_DISTINTOS) return "multipla";
  }
  if (distintos <= MAX_DISTINTOS && (distintos <= 12 || distintos / cheios.length <= 0.5)) return "categoria";
  return "texto";
}

/* ---------------- métricas ---------------- */

const chave = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v));
const arred = (n, casas = 2) => Math.round(n * 10 ** casas) / 10 ** casas;

function distribuicao(contagem, base) {
  // escalas numéricas (notas 1 a 5, 0 a 10) seguem a ordem da escala; o resto, da mais frequente para a menos
  const escala = [...contagem.keys()].every((k) => k !== "" && Number.isFinite(Number(k)));
  const ordenado = [...contagem.entries()].sort(escala
    ? (a, b) => Number(b[0]) - Number(a[0])
    : (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR", { numeric: true }));
  const topo = ordenado.slice(0, MAX_CATEGORIAS);
  const outros = ordenado.slice(MAX_CATEGORIAS).reduce((s, [, q]) => s + q, 0);
  const itens = topo.map(([valor, qtd]) => ({ valor, qtd, pct: base ? arred((qtd / base) * 100, 1) : 0 }));
  if (outros) itens.push({ valor: "Outros", qtd: outros, pct: base ? arred((outros / base) * 100, 1) : 0, outros: true });
  return itens;
}

export function metricasColuna(nome, tipo, valores) {
  const cheios = valores.filter((v) => v !== null);
  const m = { nome, tipo, total: valores.length, preenchidas: cheios.length, vazias: valores.length - cheios.length };

  if (NUMERICOS.has(tipo)) {
    const nums = cheios.filter((v) => typeof v === "number").sort((a, b) => a - b);
    if (!nums.length) return m;
    const casas = tipo === "percentual" ? 6 : 2;
    const soma = nums.reduce((s, n) => s + n, 0);
    const meio = Math.floor(nums.length / 2);
    Object.assign(m, {
      soma: arred(soma, casas), media: arred(soma / nums.length, casas), min: nums[0], max: nums[nums.length - 1],
      mediana: nums.length % 2 ? nums[meio] : arred((nums[meio - 1] + nums[meio]) / 2, casas),
    });
  } else if (tipo === "data") {
    const datas = cheios.filter((v) => v instanceof Date).sort((a, b) => a - b);
    if (!datas.length) return m;
    const porMes = new Map();
    for (const d of datas) { const k = d.toISOString().slice(0, 7); porMes.set(k, (porMes.get(k) ?? 0) + 1); }
    Object.assign(m, {
      min: datas[0].toISOString(), max: datas[datas.length - 1].toISOString(),
      porMes: [...porMes.entries()].sort().slice(-12).map(([mes, qtd]) => ({ mes, qtd })),
    });
  } else if (tipo === "categoria") {
    const contagem = new Map();
    for (const v of cheios) contagem.set(chave(v), (contagem.get(chave(v)) ?? 0) + 1);
    m.distintos = contagem.size;
    m.distribuicao = distribuicao(contagem, cheios.length);
  } else if (tipo === "multipla") {
    // % sobre quem respondeu: a soma pode passar de 100%
    const contagem = new Map();
    for (const v of cheios) for (const o of new Set(opcoesMultipla(v))) contagem.set(o, (contagem.get(o) ?? 0) + 1);
    m.distintos = contagem.size;
    m.distribuicao = distribuicao(contagem, cheios.length);
  } else {
    m.distintos = new Set(cheios.map(chave)).size;
  }
  return m;
}

/* ---------------- filtros ---------------- */

/* filtros: { "Nome da coluna": "valor" }. Categoria compara igual; múltipla procura a opção. */
export function aplicarFiltros(dados, tipos, filtros) {
  const ativos = Object.entries(filtros ?? {})
    .map(([col, valor]) => ({ i: dados.colunas.indexOf(col), valor: String(valor) }))
    .filter((f) => f.i >= 0);
  if (!ativos.length) return dados.linhas;
  return dados.linhas.filter((linha) => ativos.every(({ i, valor }) => {
    const v = linha[i];
    if (v === null) return valor === "(vazio)";
    if (tipos[i] === "multipla") return opcoesMultipla(v).includes(valor);
    return chave(v) === valor;
  }));
}

/* Tudo o que a tela precisa, já filtrado. */
export function analisar(dados, filtros = {}) {
  const tipos = dados.colunas.map((_, i) => inferirTipo(dados.linhas.map((l) => l[i]), dados.formatos?.[i]));
  const linhas = aplicarFiltros(dados, tipos, filtros);
  return {
    colunas: dados.colunas.map((nome, i) => ({ nome, tipo: tipos[i] })),
    totalGeral: dados.linhas.length,
    total: linhas.length,
    metricas: dados.colunas.map((nome, i) => metricasColuna(nome, tipos[i], linhas.map((l) => l[i]))),
    linhas,
  };
}
