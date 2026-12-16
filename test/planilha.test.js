import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { analisar, inferirTipo, lerAba, valorCelula } from "../src/lib/planilha.js";
import { dadosPlanilha, idCompartilhamento } from "../src/planilha.js";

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

test("valorCelula normaliza fórmulas, rich text, hiperlinks, erros e vazios", () => {
  assert.equal(valorCelula({ formula: "1+1", result: 2 }), 2);
  assert.equal(valorCelula({ richText: [{ text: "a" }, { text: "b" }] }), "ab");
  assert.equal(valorCelula({ text: "site", hyperlink: "https://x" }), "site");
  assert.equal(valorCelula({ error: "#N/A" }), null);
  assert.equal(valorCelula("   "), null);
  assert.equal(valorCelula(true), "Sim");
});

test("lerAba usa a primeira linha como cabeçalho e ignora linhas/colunas vazias", () => {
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
  ws.addRow(["Nome", "Nome", null]);
  ws.addRow(["a", "b", "c"]);
  assert.deepEqual(lerAba(ws).colunas, ["Nome", "Nome (2)", "Coluna C"]);
});

test("inferirTipo reconhece cada tipo de questão", () => {
  assert.equal(inferirTipo([new Date(), new Date(), null]), "data");
  assert.equal(inferirTipo([10.5, 200, 3.2, 45]), "numero");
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

test("dadosPlanilha lê um arquivo local e ignora abas ocultas", async () => {
  const pasta = await mkdtemp(path.join(tmpdir(), "planilha-"));
  const arquivo = path.join(pasta, "relatorio.xlsx");
  const antes = { ...process.env };
  try {
    await montarPlanilha().wb.xlsx.writeFile(arquivo);
    process.env.PLANILHA_ARQUIVO = arquivo;
    const { cfg, estado } = await dadosPlanilha({ forcar: true });
    assert.equal(cfg.modo, "arquivo");
    assert.equal(estado.erro, null);
    assert.deepEqual([...estado.abas.keys()], ["Respostas"]);
    assert.equal(estado.abas.get("Respostas").linhas.length, 6);
    assert.equal(estado.fonte.nome, "relatorio.xlsx");
  } finally {
    process.env = antes;
    await rm(pasta, { recursive: true, force: true });
  }
});

test("sem credenciais, informa o que falta configurar", async () => {
  const antes = { ...process.env };
  try {
    for (const k of ["PLANILHA_ARQUIVO", "MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "PLANILHA_URL", "PLANILHA_SITE", "PLANILHA_CAMINHO"]) delete process.env[k];
    const { cfg, estado } = await dadosPlanilha();
    assert.equal(estado, null);
    assert.equal(cfg.faltando.length, 4);
  } finally {
    process.env = antes;
  }
});
