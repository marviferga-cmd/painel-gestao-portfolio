/* Planilha ao vivo: dados da aba escolhida + métricas de cada coluna (questão). */
import { Router } from "express";
import { dadosPlanilha } from "../planilha.js";
import { analisar } from "../lib/planilha.js";
import { ValidationError } from "../lib/format.js";

export const planilhaApi = Router();

const MAX_LINHAS_TELA = 2000; // as métricas usam todas; a tabela mostra até aqui

function lerFiltros(q) {
  if (!q) return {};
  try {
    const f = JSON.parse(String(q));
    if (f && typeof f === "object" && !Array.isArray(f)) {
      return Object.fromEntries(Object.entries(f).filter(([, v]) => typeof v === "string").slice(0, 10));
    }
  } catch { /* cai no erro abaixo */ }
  throw new ValidationError("Filtros inválidos");
}

planilhaApi.get("/", async (req, res) => {
  const filtros = lerFiltros(req.query.filtros);
  const { cfg, estado } = await dadosPlanilha({ forcar: req.query.atualizar === "1" });
  if (!estado) return res.json({ configurado: false, faltando: cfg.faltando });

  const base = {
    configurado: true,
    modo: cfg.modo,
    intervalo: cfg.intervalo,
    fonte: estado.fonte,
    atualizadoEm: estado.atualizadoEm,
    verificadoEm: estado.verificadoEm ? new Date(estado.verificadoEm) : null,
    erro: estado.erro,
  };
  if (!estado.abas) return res.json({ ...base, abas: [] });

  const abas = [...estado.abas.keys()];
  const pedida = String(req.query.aba ?? "");
  const padrao = process.env.PLANILHA_ABA?.trim();
  const aba = abas.includes(pedida) ? pedida : abas.includes(padrao) ? padrao : abas[0];
  const r = aba ? analisar(estado.abas.get(aba), filtros) : null;

  res.json({
    ...base, abas, aba, filtros,
    ...(r && {
      colunas: r.colunas, metricas: r.metricas, total: r.total, totalGeral: r.totalGeral,
      linhas: r.linhas.slice(0, MAX_LINHAS_TELA), linhasCortadas: Math.max(0, r.linhas.length - MAX_LINHAS_TELA),
    }),
  });
});
