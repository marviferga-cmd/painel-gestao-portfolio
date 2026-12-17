import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { analisar, folgaMeta, inferirTipo, lerAba, lerIndicadores, lerLimites, lerMeta, mesDoNome, valorCelula } from "../src/lib/planilha.js";
import { atualizarSeNecessario, configPlanilha, estado, eventos, idCompartilhamento, receberArquivo, resumoHistorico } from "../src/planilha.js";

/* planilha parecida com uma exportação do Microsoft Forms */
function montarPlanilha() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Respostas");
  ws.addRow(["ID", "Data", "Setor", "Satisfação", "Ferramentas", "Horas", "Comentário", null]);
  const linhas = [
    [1, new Date(Date.UTC(2026, 10, 3)), "STI", 5, "Teams;Outlook", 2.5, "Tudo certo"],
    [2, new Date(Date.UTC(2026, 10, 18)), "STI", 4, "Teams", 1, "Poderia ser mais rápido"],
    [3, new Date(Date.UTC(2026, 11, 2)), "Gabinete", 5, "Outlook;SEI", 4, null],
    [4, new Date(Date.UTC(2026, 11, 9)), "Secretaria", 3, "SEI;Teams;Outlook", { formula: "A5*2", result: 8 }, "Ótimo"],
    [5, new Date(Date.UTC(2026, 11, 15)), "STI", 5, "Teams", 3, { richText: [{ text: "Sem " }, { text: "observações" }] }],
    [6, new Date(Date.UTC(2026, 11, 16)), null, 4, "SEI", 2, "  "],
  ];
  for (const l of linhas) ws.addRow(l);
  ws.addRow([]); // linha vazia no fim
  wb.addWorksheet("Oculta").state = "hidden";
  return { wb, ws };
}

/* aba de relatório: título mesclado, cabeçalho em duas linhas, % e h:mm:ss, tabela auxiliar ao lado */
function montarRelatorio() {
  const ws = new ExcelJS.Workbook().addWorksheet("IMR_03");
  ws.getCell("B1").value = "Relatório de ligações";
  ws.mergeCells("B1:F1");
  ws.getCell("B3").value = "Dia";
  ws.mergeCells("B3:B4");
  ws.getCell("C3").value = "Ligações atendidas";
  ws.mergeCells("C3:D3");
  ws.getCell("C4").value = "até 20 segundos";
  ws.getCell("D4").value = "até 30 segundos";
  ws.getCell("E3").value = "Alcançado";
  ws.getCell("F3").value = "Tempo médio";
  ws.getCell("H5").value = "Meta";          // tabela auxiliar, fora do cabeçalho
  const dias = [[82, 80, 0.9756, 278], [99, 98, 0.9899, 215], [89, 86, "--", 301]];
  dias.forEach(([a, b, pct, seg], i) => {
    const r = 5 + i;
    ws.getCell(`B${r}`).value = new Date(Date.UTC(2026, 11, 1 + i));
    ws.getCell(`C${r}`).value = a;
    ws.getCell(`D${r}`).value = b;
    ws.getCell(`E${r}`).value = pct;
    ws.getCell(`E${r}`).numFmt = "0.00%";
    ws.getCell(`F${r}`).value = seg / 86400;
    ws.getCell(`F${r}`).numFmt = "h:mm:ss";
  });
  ws.getCell("H6").value = 0.95;
  return ws;
}

/* quadro de indicadores no formato da aba IMR */
function montarImr({ mes = new Date(Date.UTC(2026, 11, 1)), abandono = 0.0073 } = {}) {
  const ws = new ExcelJS.Workbook().addWorksheet("IMR");
  ws.getCell("C5").value = "Mês de referência:"; ws.mergeCells("C5:E5");
  ws.getCell("F5").value = mes; ws.getCell("F5").numFmt = "mmmm, yyyy;@";
  ws.getCell("C7").value = "Serviço de atendimento de 1º nível";
  ws.mergeCells("C7:K7");
  ws.getCell("C8").value = "Nº"; ws.mergeCells("C8:C9");
  ws.getCell("D8").value = "Indicador de nível de serviço"; ws.mergeCells("D8:F9");
  ws.getCell("G8").value = "Níveis de Serviço estabelecidos"; ws.mergeCells("G8:I8");
  ws.getCell("G9").value = "Meta exigida";
  ws.getCell("I9").value = "Pontuação";
  ws.getCell("J8").value = "Valor atingido"; ws.mergeCells("J8:J9");
  ws.getCell("K8").value = "Pontuação aplicada"; ws.mergeCells("K8:K9");
  const ind = [
    [10, 1, "Índice de abandono de chamadas em 20 segundos", ["<= 5%", "> 5% e <= 7%", "> 7%"], abandono, "0.00%", { formula: "I10" }],
    [13, 2, "Tempo médio na fila de espera", ["<=30 segundos", ">30 e <=35 segundos", "> 35 segundos"], 40 / 86400, "h:mm:ss", { formula: "60", result: 60 }],
    [16, 3, "Índice de chamados com reabertura", ["<=2%", ">2% e <=3%", ">3%"], "--", "0.00%", { formula: "60", result: 60 }],
  ];
  for (const [r, n, nome, faixas, valor, fmt, aplicada] of ind) {
    ws.getCell(`C${r}`).value = n; ws.mergeCells(`C${r}:C${r + 2}`);
    ws.getCell(`D${r}`).value = nome; ws.mergeCells(`D${r}:F${r + 2}`);
    faixas.forEach((f, k) => { ws.getCell(`G${r + k}`).value = f; ws.getCell(`I${r + k}`).value = [0, 30, 60][k]; });
    ws.getCell(`J${r}`).value = valor; ws.getCell(`J${r}`).numFmt = fmt; ws.mergeCells(`J${r}:J${r + 2}`);
    ws.getCell(`K${r}`).value = aplicada; ws.mergeCells(`K${r}:K${r + 2}`);
  }
  ws.getCell("C22").value = "Critérios Gerais e Avaliação";
  ws.getCell("D22").value = "Critérios Gerais e Avaliação";
  ws.getCell("C24").value = "Pontuação Total"; ws.getCell("I24").value = { formula: "K10+K13+K16", result: 120 };
  ws.getCell("C25").value = "Abatimento a ser aplicado"; ws.getCell("I25").value = { formula: "I24/2000", result: 0.06 };
  ws.getCell("I25").numFmt = "0.0%";
  return ws;
}

/* ida e volta por um .xlsx de verdade (o ExcelJS some com o resultado 0 de fórmulas ao ler) */
async function relido(ws) {
  const buf = await ws.workbook.xlsx.writeBuffer();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  return wb.getWorksheet(ws.name);
}

test("valorCelula normaliza fórmulas, rich text, hiperlinks, erros, marcadores e vazios", () => {
  assert.equal(valorCelula({ formula: "1+1", result: 2 }), 2);
  assert.equal(valorCelula({ formula: "I10" }), 0);       // fórmula sem resultado gravado = 0
  assert.equal(valorCelula({ richText: [{ text: "a" }, { text: "b" }] }), "ab");
  assert.equal(valorCelula({ text: "site", hyperlink: "https://x" }), "site");
  assert.equal(valorCelula({ error: "#N/A" }), null);
  assert.equal(valorCelula("   "), null);
  assert.equal(valorCelula("--"), null);
  assert.equal(valorCelula(true), "Sim");
});

test("lerAba usa a primeira linha como cabeçalho numa tabela simples", () => {
  const { ws } = montarPlanilha();
  const d = lerAba(ws);
  assert.deepEqual(d.colunas, ["ID", "Data", "Setor", "Satisfação", "Ferramentas", "Horas", "Comentário"]);
  assert.equal(d.linhas.length, 6);
  assert.equal(d.linhas[3][5], 8);              // resultado da fórmula
  assert.equal(d.linhas[4][6], "Sem observações");
  assert.equal(d.linhas[5][6], null);           // só espaços = vazio
});

test("cabeçalhos repetidos ou vazios ganham nomes únicos", () => {
  const ws = new ExcelJS.Workbook().addWorksheet("x");
  ws.addRow(["Nome", null, "Nome"]);
  ws.addRow(["a", "b", "c"]);
  assert.deepEqual(lerAba(ws).colunas, ["Nome", "Coluna B", "Nome (2)"]);
});

test("lerAba acha cabeçalho mesclado em duas linhas, % e h:mm:ss, e ignora tabela ao lado", async () => {
  const d = lerAba(await relido(montarRelatorio()));
  assert.deepEqual(d.colunas, ["Dia", "Ligações atendidas · até 20 segundos", "Ligações atendidas · até 30 segundos", "Alcançado", "Tempo médio"]);
  assert.deepEqual(d.formatos, ["data", "numero", "numero", "percentual", "duracao"]);
  assert.equal(d.linhas.length, 3);
  assert.equal(d.linhas[0][4], 278);            // segundos
  assert.equal(d.linhas[2][3], null);           // "--" = sem dado

  const r = analisar(d);
  const tempo = r.metricas.find((m) => m.nome === "Tempo médio");
  assert.equal(tempo.tipo, "duracao");
  assert.equal(tempo.media, 264.67);
  assert.equal(r.metricas.find((m) => m.nome === "Alcançado").tipo, "percentual");
});

test("lerIndicadores lê o quadro de IMR com seções, faixas, valores e totais", async () => {
  const q = lerIndicadores(await relido(montarImr()));
  assert.equal(q.secoes.length, 1);
  assert.equal(q.secoes[0].titulo, "Serviço de atendimento de 1º nível");
  const [a, b, c] = q.secoes[0].itens;

  assert.equal(a.n, 1);
  assert.equal(a.formato, "percentual");
  assert.equal(a.valor, 0.0073);
  assert.equal(a.meta, "<= 5%");
  assert.equal(a.pontos, 0);                    // fórmula sem resultado gravado
  assert.equal(a.status, "Na meta");
  assert.deepEqual(a.faixas.map((f) => f.pontos), [0, 30, 60]);

  assert.equal(b.formato, "duracao");
  assert.equal(b.valor, 40);
  assert.equal(b.status, "Fora da meta");

  assert.equal(c.valor, null);
  assert.equal(c.status, "Sem dados");

  assert.deepEqual(q.totais.map((t) => [t.rotulo, t.valor, t.formato]), [["Pontuação Total", 120, "numero"], ["Abatimento a ser aplicado", 0.06, "percentual"]]);
});

test("lerMeta entende %, segundos, minutos, números e espaços soltos", () => {
  assert.deepEqual(lerMeta("<= 5%", "percentual"), { op: "<=", limite: 0.05 });
  assert.deepEqual(lerMeta(">=90%", "percentual"), { op: ">=", limite: 0.9 });
  assert.deepEqual(lerMeta("> 3% e < = 5%", "percentual"), { op: ">", limite: 0.03 });
  assert.deepEqual(lerMeta("<=30 segundos", "duracao"), { op: "<=", limite: 30 });
  assert.deepEqual(lerMeta("<= 5 minutos", "duracao"), { op: "<=", limite: 300 });
  assert.deepEqual(lerMeta("<95 e >=90%", "percentual"), { op: "<", limite: 0.95 });
  assert.deepEqual(lerMeta(">=150", "numero"), { op: ">=", limite: 150 });
  assert.equal(lerMeta("Meta exigida", "numero"), null);
  assert.deepEqual(lerLimites("<95 e >=90%", "percentual").map((x) => x.limite), [0.95, 0.9]);
  assert.deepEqual(lerLimites(">30 segundos e <= 35segundos", "duracao").map((x) => x.limite), [30, 35]);
});

test("folgaMeta mede a margem até o limite nos dois sentidos", () => {
  const perto = folgaMeta(0.9692, { op: ">=", limite: 0.95 }, "percentual", 0.05);
  assert.ok(Math.abs(perto.folga - 0.0192) < 1e-9);
  assert.ok(Math.abs(perto.proximidade - 0.384) < 1e-9);           // 1,92 p.p. de uma faixa de 5 p.p.
  assert.ok(Math.abs(folgaMeta(0.0154, { op: "<=", limite: 0.02 }, "percentual", 0.02).proximidade - 0.23) < 1e-9);
  assert.ok(folgaMeta(0.6272, { op: ">=", limite: 0.55 }, "percentual", 0.05).proximidade > 1); // longe: 7,7 p.p.
  assert.equal(folgaMeta(40, { op: "<=", limite: 30 }, "duracao").folga, -10);
  assert.equal(folgaMeta(null, { op: "<=", limite: 30 }, "duracao"), null);
});

test("lerIndicadores marca quem está perto do limite e lê o mês de referência", async () => {
  const q = lerIndicadores(await relido(montarImr({ abandono: 0.045 })));
  assert.equal(q.mes, "2026-12");
  const [a, b] = q.secoes[0].itens;
  assert.equal(a.status, "Na meta");
  assert.equal(a.perto, true);                                       // 4,5% com meta de 5%
  assert.deepEqual(a.limite, { op: "<=", valor: 0.05 });
  assert.ok(Math.abs(a.folga - 0.005) < 1e-9);
  assert.equal(b.perto, false);                                      // fora da meta não é "perto"
  assert.equal(b.folga, -10);
});

test("mesDoNome lê o mês do nome do arquivo", () => {
  assert.equal(mesDoNome("RGS  e TANS_N1_N2 dezembro2026.xlsx"), "2026-12");
  assert.equal(mesDoNome("relatório Março 2027.xlsx"), "2027-03");
  assert.equal(mesDoNome("relatorio.xlsx"), null);
});

test("aba comum não é confundida com quadro de indicadores", () => {
  assert.equal(lerIndicadores(montarPlanilha().ws), null);
});

test("inferirTipo reconhece cada tipo de questão", () => {
  assert.equal(inferirTipo([new Date(), new Date(), null]), "data");
  assert.equal(inferirTipo([10.5, 200, 3.2, 45]), "numero");
  assert.equal(inferirTipo([0.95, 0.9, 1], "percentual"), "percentual");
  assert.equal(inferirTipo([5, 4, 5, 3, 5, 4]), "categoria");        // escala de notas
  assert.equal(inferirTipo(["A;B", "B", "A;C", "C"]), "multipla");
  assert.equal(inferirTipo(["Sim", "Não", "Sim", "Sim"]), "categoria");
  assert.equal(inferirTipo(Array.from({ length: 40 }, (_, i) => `resposta ${i}`)), "texto");
});

test("analisar calcula as métricas de cada questão", () => {
  const { ws } = montarPlanilha();
  const r = analisar(lerAba(ws));
  const m = Object.fromEntries(r.metricas.map((x) => [x.nome, x]));

  assert.equal(r.total, 6);
  assert.equal(m.Setor.tipo, "categoria");
  assert.deepEqual(m.Setor.distribuicao[0], { valor: "STI", qtd: 3, pct: 60 });
  assert.equal(m.Setor.vazias, 1);

  assert.equal(m["Satisfação"].tipo, "categoria");
  assert.deepEqual(m["Satisfação"].distribuicao.map((o) => [o.valor, o.qtd]), [["5", 3], ["4", 2], ["3", 1]]); // ordem da escala

  assert.equal(m.Ferramentas.tipo, "multipla");
  assert.equal(m.Ferramentas.distribuicao.find((o) => o.valor === "Teams").qtd, 4);

  assert.equal(m.Horas.tipo, "numero");
  assert.equal(m.Horas.soma, 20.5);
  assert.equal(m.Horas.max, 8);
  assert.equal(m.Horas.mediana, 2.75);

  assert.equal(m.Data.tipo, "data");
  assert.deepEqual(m.Data.porMes, [{ mes: "2026-11", qtd: 2 }, { mes: "2026-12", qtd: 4 }]);
});

test("filtros recalculam as métricas das outras questões", () => {
  const { ws } = montarPlanilha();
  const dados = lerAba(ws);
  const sti = analisar(dados, { Setor: "STI" });
  assert.equal(sti.total, 3);
  assert.equal(sti.totalGeral, 6);
  assert.equal(sti.metricas.find((x) => x.nome === "Horas").soma, 6.5);

  const teams = analisar(dados, { Ferramentas: "Teams" });     // opção de múltipla escolha
  assert.equal(teams.total, 4);
  assert.equal(analisar(dados, { Setor: "(vazio)" }).total, 1);
  assert.equal(analisar(dados, { Inexistente: "x" }).total, 6); // coluna desconhecida é ignorada
});

test("link de compartilhamento vira o id do /shares do Graph", () => {
  assert.equal(
    idCompartilhamento("https://onedrive.live.com/redir?resid=1231244193912!12&authKey=1201919!12921!1"),
    "u!aHR0cHM6Ly9vbmVkcml2ZS5saXZlLmNvbS9yZWRpcj9yZXNpZD0xMjMxMjQ0MTkzOTEyITEyJmF1dGhLZXk9MTIwMTkxOSExMjkyMSEx",
  );
});

/* ---------------- fonte dos dados ---------------- */

const VARS = ["PLANILHA_ARQUIVO", "MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "PLANILHA_URL", "PLANILHA_SITE", "PLANILHA_CAMINHO", "PLANILHA_TOKEN"];
async function comAmbiente(vars, fn) {
  const antes = { ...process.env };
  try {
    for (const k of VARS) delete process.env[k];
    Object.assign(process.env, vars);
    return await fn();
  } finally {
    process.env = antes;
  }
}

test("modo é escolhido pelas variáveis: envio por padrão, graph com MS_*, arquivo local", () => comAmbiente({}, () => {
  assert.equal(configPlanilha().modo, "envio");
  process.env.MS_TENANT_ID = "x";
  const g = configPlanilha();
  assert.equal(g.modo, "graph");
  assert.equal(g.faltando.length, 3);            // client id, secret e local do arquivo
  process.env.PLANILHA_ARQUIVO = "a.xlsx";
  assert.equal(configPlanilha().modo, "arquivo");
}));

test("receberArquivo publica versão nova, avisa as telas e ignora o mesmo conteúdo", async () => {
  const { wb } = montarPlanilha();
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const avisos = [];
  const ouvir = (v) => avisos.push(v);
  eventos.on("versao", ouvir);
  try {
    const r1 = await receberArquivo(buf, { nome: "relatorio.xlsx", modificadoEm: "2026-12-16T17:01:00Z", origem: "PC-TESTE" });
    assert.equal(r1.mudou, true);
    assert.equal(estado.fonte.nome, "relatorio.xlsx");
    assert.equal(estado.fonte.origem, "PC-TESTE");
    assert.ok(estado.abas.has("Respostas"));
    assert.deepEqual(avisos, [r1.versao]);

    const r2 = await receberArquivo(buf, { nome: "relatorio.xlsx" });
    assert.equal(r2.mudou, false);
    assert.equal(r2.versao, r1.versao);
    assert.equal(avisos.length, 1);

    await assert.rejects(receberArquivo(Buffer.from("não é xlsx"), {}), /não pôde ser lido/);
  } finally {
    eventos.off("versao", ouvir);
  }
});

test("receberArquivo detecta o quadro de indicadores do arquivo", async () => {
  const ws = montarImr();
  const buf = Buffer.from(await ws.workbook.xlsx.writeBuffer());
  await receberArquivo(buf, { nome: "imr.xlsx" });
  assert.equal(estado.indicadores.aba, "IMR");
  assert.equal(estado.indicadores.secoes[0].itens.length, 3);
});

test("histórico guarda um quadro por mês e resume a evolução", async () => {
  estado.historico.clear();
  const nov = montarImr({ mes: new Date(Date.UTC(2026, 10, 1)), abandono: 0.08 });
  const dez = montarImr({ mes: new Date(Date.UTC(2026, 11, 1)), abandono: 0.01 });
  const r = await receberArquivo(Buffer.from(await nov.workbook.xlsx.writeBuffer()), { nome: "RGS novembro2026.xlsx", papel: "historico" });
  assert.equal(r.mudou, true);
  await receberArquivo(Buffer.from(await dez.workbook.xlsx.writeBuffer()), { nome: "RGS dezembro2026.xlsx" });
  // reenviar o mesmo conteúdo não muda nada
  assert.equal((await receberArquivo(Buffer.from(await nov.workbook.xlsx.writeBuffer()), { nome: "RGS novembro2026.xlsx", papel: "historico" })).mudou, false);

  const h = resumoHistorico();
  assert.deepEqual(h.map((m) => m.mes), ["2026-11", "2026-12"]);
  assert.equal(h[0].valores[1].valor, 0.08);
  assert.equal(h[1].valores[1].valor, 0.01);
  assert.equal(h[1].pontuacao, 120);
  assert.equal(h[1].abatimento, 0.06);
  assert.equal(estado.fonte.nome, "RGS dezembro2026.xlsx");          // histórico não troca a planilha atual

  await assert.rejects(receberArquivo(Buffer.from(await montarPlanilha().wb.xlsx.writeBuffer()), { nome: "x.xlsx", papel: "historico" }), /quadro de indicadores/);
});

test("modo arquivo lê um .xlsx local e ignora abas ocultas", async () => {
  const pasta = await mkdtemp(path.join(tmpdir(), "planilha-"));
  const arquivo = path.join(pasta, "relatorio.xlsx");
  try {
    await montarPlanilha().wb.xlsx.writeFile(arquivo);
    await comAmbiente({ PLANILHA_ARQUIVO: arquivo }, async () => {
      const cfg = await atualizarSeNecessario({ forcar: true });
      assert.equal(cfg.modo, "arquivo");
      assert.equal(estado.erro, null);
      assert.deepEqual([...estado.abas.keys()], ["Respostas"]);
      assert.equal(estado.abas.get("Respostas").linhas.length, 6);
      assert.equal(estado.fonte.nome, "relatorio.xlsx");
    });
  } finally {
    await rm(pasta, { recursive: true, force: true });
  }
});
