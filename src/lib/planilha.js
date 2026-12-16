/* =========================================================
   PLANILHA AO VIVO — leitura e métricas (funções puras)
   Recebe uma aba já carregada pelo ExcelJS e devolve:
     colunas  cabeçalhos da primeira linha preenchida
     linhas   valores normalizados (texto, número, Date ou null)
   Cada coluna é tratada como uma "questão" e recebe um tipo:
     numero    soma, média, mediana, mínimo e máximo
     data      primeira, última e quantidade por mês
     categoria contagem e % de cada resposta
     multipla  respostas separadas por ";" (ex.: Microsoft Forms), contadas uma a uma
     texto     respostas livres: preenchidas e únicas
   ========================================================= */

const MAX_CATEGORIAS = 12;   // além disso, o resto vira "Outros"
const MAX_DISTINTOS = 30;    // mais respostas diferentes que isso = texto livre

/* ---------------- células ---------------- */

/* Valor de uma célula do ExcelJS → texto, número, boolean, Date ou null. */
export function valorCelula(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === "string") return v.trim() === "" ? null : v.trim();
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? "Sim" : "Não";
  if (typeof v === "object") {
    if ("result" in v) return valorCelula(v.result);                     // fórmula
    if (Array.isArray(v.richText)) return valorCelula(v.richText.map((p) => p.text).join(""));
    if ("text" in v) return valorCelula(v.text);                         // hiperlink
    if ("error" in v) return null;                                       // #N/D, #DIV/0!…
  }
  return valorCelula(String(v));
}

const letraColuna = (n) => {
  let s = "";
  for (let i = n; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};

/* Aba do ExcelJS → { colunas, linhas }. Ignora linhas totalmente vazias. */
export function lerAba(ws) {
  const brutas = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const valores = [];
    row.eachCell({ includeEmpty: false }, (cell, col) => { valores[col - 1] = valorCelula(cell.value); });
    if (valores.some((v) => v !== null && v !== undefined)) brutas.push(valores);
  });
  if (!brutas.length) return { colunas: [], linhas: [] };

  const [cab, ...resto] = brutas;
  const largura = Math.max(...brutas.map((r) => r.length));
  const vistos = new Map();
  const colunas = Array.from({ length: largura }, (_, i) => {
    let nome = cab[i] === null || cab[i] === undefined ? `Coluna ${letraColuna(i + 1)}` : String(cab[i] instanceof Date ? cab[i].toISOString().slice(0, 10) : cab[i]);
    const n = (vistos.get(nome) ?? 0) + 1;
    vistos.set(nome, n);
    if (n > 1) nome = `${nome} (${n})`;
    return nome;
  });
  // descarta colunas sem cabeçalho e sem nenhum valor (sobras de formatação)
  const uteis = colunas.map((_, i) => (cab[i] !== null && cab[i] !== undefined) || resto.some((r) => r[i] !== null && r[i] !== undefined));
  return {
    colunas: colunas.filter((_, i) => uteis[i]),
    linhas: resto.map((r) => colunas.map((_, i) => r[i] ?? null).filter((_, i) => uteis[i])),
  };
}

/* ---------------- tipos ---------------- */

const opcoesMultipla = (v) => String(v).split(";").map((s) => s.trim()).filter(Boolean);

export function inferirTipo(valores) {
  const cheios = valores.filter((v) => v !== null);
  if (!cheios.length) return "texto";
  const parte = (fn) => cheios.filter(fn).length / cheios.length;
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

  if (tipo === "numero") {
    const nums = cheios.filter((v) => typeof v === "number").sort((a, b) => a - b);
    if (!nums.length) return m;
    const soma = nums.reduce((s, n) => s + n, 0);
    const meio = Math.floor(nums.length / 2);
    Object.assign(m, {
      soma: arred(soma), media: arred(soma / nums.length), min: nums[0], max: nums[nums.length - 1],
      mediana: nums.length % 2 ? nums[meio] : arred((nums[meio - 1] + nums[meio]) / 2),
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
  const tipos = dados.colunas.map((_, i) => inferirTipo(dados.linhas.map((l) => l[i])));
  const linhas = aplicarFiltros(dados, tipos, filtros);
  return {
    colunas: dados.colunas.map((nome, i) => ({ nome, tipo: tipos[i] })),
    totalGeral: dados.linhas.length,
    total: linhas.length,
    metricas: dados.colunas.map((nome, i) => metricasColuna(nome, tipos[i], linhas.map((l) => l[i]))),
    linhas,
  };
}
