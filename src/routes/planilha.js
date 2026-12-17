/* =========================================================
   PLANILHA AO VIVO — rotas
     planilhaApi (com login e permissão da tela)
       GET  /api/planilha            dados da aba + métricas + quadro de indicadores
       GET  /api/planilha/eventos    SSE: avisa a tela quando a planilha muda
       POST /api/planilha/arquivo    admin envia o .xlsx pela tela
     planilhaEnvioApi (sem sessão: Authorization: Bearer PLANILHA_TOKEN)
       GET  /api/planilha/envio      versão que o painel tem (o computador compara com a dele)
       POST /api/planilha/envio      computador envia o .xlsx (corpo binário)
   ========================================================= */
import { createHash, timingSafeEqual } from "node:crypto";
import express, { Router } from "express";
import { exigirAdmin } from "../auth.js";
import { registrar } from "../config.js";
import { analisar } from "../lib/planilha.js";
import { ValidationError } from "../lib/format.js";
import { httpError } from "../lib/http.js";
import {
  TAMANHO_MAX, acompanhar, atualizarSeNecessario, configPlanilha, contato, ErroPlanilha, estado, eventos, receberArquivo, resumoHistorico,
} from "../planilha.js";

export const planilhaApi = Router();
export const planilhaEnvioApi = Router();

const MAX_LINHAS_TELA = 2000; // as métricas usam todas; a tabela mostra até aqui
const corpoBinario = express.raw({ type: () => true, limit: TAMANHO_MAX });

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

/* cabeçalhos com nome de arquivo chegam com encodeURIComponent (acentos) */
const cabecalho = (req, nome, max = 200) => {
  const v = req.get(nome);
  if (!v) return null;
  try { return decodeURIComponent(v).slice(0, max); } catch { return v.slice(0, max); }
};

async function guardar(req, res, origem) {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ValidationError("Envie o arquivo .xlsx no corpo da requisição");
  try {
    const r = await receberArquivo(req.body, {
      nome: cabecalho(req, "X-Arquivo-Nome"),
      modificadoEm: cabecalho(req, "X-Arquivo-Modificado", 40),
      origem,
      papel: req.get("X-Papel") === "historico" ? "historico" : "atual",
    });
    res.json({ ok: true, ...r });
  } catch (err) {
    if (err instanceof ErroPlanilha) throw new ValidationError(err.message);
    throw err;
  }
}

/* ---------------- tela ---------------- */

planilhaApi.get("/", async (req, res) => {
  const filtros = lerFiltros(req.query.filtros);
  const cfg = await atualizarSeNecessario({ forcar: req.query.atualizar === "1" });
  if (cfg.faltando.length) return res.json({ configurado: false, modo: cfg.modo, faltando: cfg.faltando });

  const base = {
    configurado: true,
    modo: cfg.modo,
    intervalo: cfg.intervalo,
    tokenConfigurado: cfg.tokenConfigurado,
    versao: estado.versao,
    fonte: estado.fonte,
    atualizadoEm: estado.atualizadoEm,
    verificadoEm: estado.verificadoEm,
    erro: estado.erro,
    indicadores: estado.indicadores && { ...estado.indicadores, historico: resumoHistorico() },
  };
  if (!estado.abas) return res.json({ ...base, abas: [] });

  const abas = [...estado.abas.keys()];
  const pedida = String(req.query.aba ?? "");
  const padrao = process.env.PLANILHA_ABA?.trim();
  // sem escolha, abre a primeira aba que não seja o quadro de indicadores (ele já aparece no topo)
  const aba = abas.includes(pedida) ? pedida : abas.includes(padrao) ? padrao
    : abas.find((a) => a !== estado.indicadores?.aba) ?? abas[0];
  const r = analisar(estado.abas.get(aba), filtros);

  res.json({
    ...base, abas, aba, filtros,
    colunas: r.colunas, metricas: r.metricas, total: r.total, totalGeral: r.totalGeral,
    linhas: r.linhas.slice(0, MAX_LINHAS_TELA), linhasCortadas: Math.max(0, r.linhas.length - MAX_LINHAS_TELA),
  });
});

/* Server-Sent Events: "versao" quando chega planilha nova, "status" quando muda erro/contato.
   Comentário a cada 25 s mantém a conexão viva atrás de proxies. */
let abertos = 0;
planilhaApi.get("/eventos", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  const enviar = (texto) => { res.write(texto); res.flush?.(); }; // flush: o compression segura o texto sem isso
  enviar(`retry: 5000\nevent: versao\ndata: ${estado.versao}\n\n`);
  const onVersao = (v) => enviar(`event: versao\ndata: ${v}\n\n`);
  const onStatus = () => enviar(`event: status\ndata: ${Date.now()}\n\n`);
  const batida = setInterval(() => enviar(": ok\n\n"), 25e3);
  eventos.on("versao", onVersao);
  eventos.on("status", onStatus);
  if (++abertos === 1) acompanhar(true);
  req.on("close", () => {
    clearInterval(batida);
    eventos.off("versao", onVersao);
    eventos.off("status", onStatus);
    if (--abertos === 0) acompanhar(false);
  });
});

planilhaApi.post("/arquivo", exigirAdmin, corpoBinario, async (req, res) => {
  if (configPlanilha().modo !== "envio") throw httpError(409, "O envio manual só vale no modo de envio (sem Microsoft Graph nem arquivo local configurado)");
  await guardar(req, res, `Envio manual por ${req.user.nome}`);
  registrar(req, "admin", "planilha-ao-vivo", `Enviou a planilha ${cabecalho(req, "X-Arquivo-Nome") ?? ""}`.trim());
});

/* ---------------- computador de envio ---------------- */

const resumo = (s) => createHash("sha256").update(String(s)).digest();

function exigirToken(req, res, next) {
  const esperado = process.env.PLANILHA_TOKEN?.trim();
  if (!esperado) return res.status(503).json({ error: "PLANILHA_TOKEN não configurado no servidor" });
  if (configPlanilha().modo !== "envio") return res.status(409).json({ error: "O painel está lendo a planilha de outra fonte (Graph ou arquivo local)" });
  const recebido = (req.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!recebido || !timingSafeEqual(resumo(recebido), resumo(esperado))) return res.status(401).json({ error: "Chave de envio inválida" });
  next();
}

planilhaEnvioApi.use(exigirToken);

planilhaEnvioApi.get("/", (req, res) => {
  contato(cabecalho(req, "X-Origem", 80));
  res.json({
    hash: estado.hash, versao: estado.versao, temDados: !!estado.abas,
    historico: Object.fromEntries([...estado.historico.entries()].map(([nome, h]) => [nome, h.hash])),
  });
});

planilhaEnvioApi.post("/", corpoBinario, async (req, res) => {
  await guardar(req, res, cabecalho(req, "X-Origem", 80));
});
