/* =========================================================
   PLANILHA AO VIVO — fonte dos dados
   Guarda a planilha SÓ EM MEMÓRIA (nada vai para o banco) e avisa as telas
   abertas assim que ela muda (eventos SSE em routes/planilha.js).

   Três modos, escolhidos pelas variáveis de ambiente:
     arquivo  PLANILHA_ARQUIVO=caminho.xlsx — lê um arquivo local (desenvolvimento)
     graph    MS_TENANT_ID + MS_CLIENT_ID + MS_CLIENT_SECRET e PLANILHA_URL
              (ou PLANILHA_SITE + PLANILHA_CAMINHO) — busca no SharePoint pelo
              Microsoft Graph a cada PLANILHA_INTERVALO segundos (padrão 60)
     envio    (padrão) um computador com a pasta do SharePoint sincronizada pelo
              OneDrive envia o arquivo sempre que ele muda
              (scripts/enviar-planilha.js, autenticado por PLANILHA_TOKEN);
              admins também podem enviar o .xlsx pela própria tela
   PLANILHA_ABA escolhe a aba aberta por padrão.
   ========================================================= */
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";
import { lerAba, lerIndicadores, mesDoNome } from "./lib/planilha.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
export const TAMANHO_MAX = 30 * 1024 * 1024;

const env = (k) => process.env[k]?.trim() || "";

export function configPlanilha() {
  const intervalo = Math.max(15, Number(env("PLANILHA_INTERVALO")) || 60);
  if (env("PLANILHA_ARQUIVO")) return { modo: "arquivo", arquivo: env("PLANILHA_ARQUIVO"), intervalo, faltando: [] };
  const credenciais = ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET"].filter((k) => env(k));
  if (credenciais.length) {
    const faltando = ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET"].filter((k) => !env(k));
    if (!env("PLANILHA_URL") && !(env("PLANILHA_SITE") && env("PLANILHA_CAMINHO"))) faltando.push("PLANILHA_URL (ou PLANILHA_SITE + PLANILHA_CAMINHO)");
    return { modo: "graph", intervalo, faltando };
  }
  return { modo: "envio", intervalo, faltando: [], tokenConfigurado: !!env("PLANILHA_TOKEN") };
}

export class ErroPlanilha extends Error {}

/* ---------------- estado compartilhado ---------------- */

export const eventos = new EventEmitter();
eventos.setMaxListeners(0);

export const estado = {
  abas: null,          // Map(nome → { colunas, formatos, linhas })
  indicadores: null,   // { aba, secoes, totais } quando o arquivo tem um quadro de IMR
  hash: null,          // sha256 (envio/arquivo) ou eTag (graph) da versão carregada
  versao: 0,           // sobe a cada planilha nova: as telas recarregam quando muda
  atualizadoEm: null,  // quando a versão atual foi carregada
  verificadoEm: null,  // última verificação/contato bem-sucedido
  fonte: null,         // { nome, modificadoEm, modificadoPor, webUrl, origem }
  erro: null,
  historico: new Map(), // nome do arquivo → { mes, hash, recebidoEm, indicadores } (meses anteriores e o atual)
};

const MAX_HISTORICO = 12;

/* Guarda só o quadro de indicadores de cada mês (o resto da planilha não é necessário no histórico). */
function guardarHistorico(nome, hash, indicadores) {
  if (!indicadores) return;
  const mes = indicadores.mes ?? mesDoNome(nome);
  if (!mes) return;
  for (const [k, v] of estado.historico) if (v.mes === mes && k !== nome) estado.historico.delete(k); // um arquivo por mês
  estado.historico.set(nome, { mes, hash, recebidoEm: new Date(), indicadores });
  const ordem = [...estado.historico.entries()].sort((a, b) => b[1].mes.localeCompare(a[1].mes));
  for (const [k] of ordem.slice(MAX_HISTORICO)) estado.historico.delete(k);
}

/* Evolução mês a mês para a tela: totais, contagem por situação e o valor de cada indicador. */
export function resumoHistorico() {
  const norm = (t) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return [...estado.historico.values()]
    .sort((a, b) => a.mes.localeCompare(b.mes))
    .map(({ mes, indicadores: q }) => {
      const itens = q.secoes.flatMap((s) => s.itens);
      const total = (re) => q.totais.find((t) => re.test(norm(t.rotulo)))?.valor ?? null;
      const conta = (st) => itens.filter((i) => i.status === st).length;
      return {
        mes,
        pontuacao: total(/^pontuacao total/) ?? total(/^pontuacao/),
        abatimento: total(/^abatimento/),
        naMeta: conta("Na meta"), atencao: conta("Atenção"), fora: conta("Fora da meta"), semDados: conta("Sem dados"),
        valores: Object.fromEntries(itens.map((i) => [i.n, { valor: i.valor, pontos: i.pontos, status: i.status }])),
      };
    });
}

function publicar(novo) {
  Object.assign(estado, novo, { versao: estado.versao + 1, atualizadoEm: new Date(), verificadoEm: new Date(), erro: null });
  if (novo.fonte?.nome) guardarHistorico(novo.fonte.nome, novo.hash, novo.indicadores);
  eventos.emit("versao", estado.versao);
}

/* qualquer mudança visível (erro, contato do computador de envio) também avisa as telas */
function avisar() { eventos.emit("status"); }

/* ---------------- leitura do .xlsx ---------------- */

export async function lerWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); }
  catch { throw new ErroPlanilha("O arquivo não pôde ser lido como planilha .xlsx."); }
  const visiveis = wb.worksheets.filter((ws) => ws.state !== "hidden" && ws.state !== "veryHidden");
  const abas = new Map();
  let indicadores = null;
  for (const ws of visiveis) {
    abas.set(ws.name, lerAba(ws));
    if (!indicadores) {
      const q = lerIndicadores(ws);
      if (q) indicadores = { aba: ws.name, ...q };
    }
  }
  if (!abas.size) throw new ErroPlanilha("A planilha não tem abas visíveis.");
  return { abas, indicadores };
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/* ---------------- modo envio ---------------- */

/* Recebe o arquivo enviado pelo computador (ou por um admin). Mesmo conteúdo = só registra o contato.
   papel "historico": planilha de um mês anterior; entra só na evolução mensal. */
export async function receberArquivo(buffer, { nome, modificadoEm, origem, papel = "atual" }) {
  if (!buffer?.length) throw new ErroPlanilha("Arquivo vazio.");
  if (buffer.length > TAMANHO_MAX) throw new ErroPlanilha("A planilha passa de 30 MB.");
  const hash = sha256(buffer);
  if (papel === "historico") {
    const nomeArq = nome || "planilha.xlsx";
    if (estado.historico.get(nomeArq)?.hash === hash) { contato(origem); return { mudou: false, versao: estado.versao, hash }; }
    const { indicadores } = await lerWorkbook(buffer);
    if (!indicadores) throw new ErroPlanilha("Essa planilha não tem quadro de indicadores para o histórico.");
    guardarHistorico(nomeArq, hash, indicadores);
    estado.versao++;
    eventos.emit("versao", estado.versao);
    return { mudou: true, versao: estado.versao, hash };
  }
  if (hash === estado.hash) { contato(origem); return { mudou: false, versao: estado.versao, hash }; }
  const lido = await lerWorkbook(buffer);
  const data = modificadoEm && !Number.isNaN(new Date(modificadoEm).getTime()) ? new Date(modificadoEm) : new Date();
  publicar({ ...lido, hash, fonte: { nome: nome || "planilha.xlsx", modificadoEm: data, origem: origem || null } });
  return { mudou: true, versao: estado.versao, hash };
}

/* O computador de envio confere a cada poucos segundos se o painel tem a versão dele. */
export function contato(origem) {
  const antes = estado.verificadoEm;
  estado.verificadoEm = new Date();
  if (estado.fonte && origem) estado.fonte.origem = origem;
  // avisa as telas só quando o contato volta depois de um tempo sem notícias
  if (!antes || Date.now() - antes > 120e3) avisar();
}

/* ---------------- modo graph ---------------- */

let token = null;

async function obterToken() {
  if (token && Date.now() < token.expira) return token.valor;
  const r = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(env("MS_TENANT_ID"))}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("MS_CLIENT_ID"),
      client_secret: env("MS_CLIENT_SECRET"),
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const codigo = String(j.error_description ?? "").match(/AADSTS\d+/)?.[0];
    throw new ErroPlanilha(`O Azure recusou as credenciais do aplicativo${codigo ? ` (${codigo})` : ""}. Confira MS_TENANT_ID, MS_CLIENT_ID e MS_CLIENT_SECRET.`);
  }
  token = { valor: j.access_token, expira: Date.now() + (Number(j.expires_in) - 120) * 1000 };
  return token.valor;
}

async function graph(caminho, { binario = false } = {}) {
  const r = await fetch(`${GRAPH}${caminho}`, { headers: { Authorization: `Bearer ${await obterToken()}` } });
  if (r.status === 401) token = null;
  if (!r.ok) {
    if (r.status === 401 || r.status === 403) {
      throw new ErroPlanilha("O aplicativo não tem permissão para ler essa planilha. Peça à TI para liberar o acesso de leitura ao site (Sites.Selected) ou ao arquivo.");
    }
    if (r.status === 404) throw new ErroPlanilha("Planilha não encontrada. Confira o link ou o caminho configurado.");
    if (r.status === 429 || r.status === 503) throw new ErroPlanilha("O Microsoft Graph pediu para esperar (limite de requisições). Nova tentativa na próxima atualização.");
    throw new ErroPlanilha(`O Microsoft Graph respondeu ${r.status} ao ler a planilha.`);
  }
  return binario ? Buffer.from(await r.arrayBuffer()) : r.json();
}

/* link de compartilhamento → id usado em /shares (base64url com prefixo "u!") */
export const idCompartilhamento = (url) =>
  "u!" + Buffer.from(url, "utf8").toString("base64").replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-");

const CAMPOS = "id,name,eTag,lastModifiedDateTime,lastModifiedBy,webUrl,size,parentReference";
let localizado = null; // { drive, item }

async function metadadosGraph() {
  if (localizado) return graph(`/drives/${localizado.drive}/items/${localizado.item}?$select=${CAMPOS}`);
  let meta;
  if (env("PLANILHA_SITE") && env("PLANILHA_CAMINHO")) {
    const caminho = env("PLANILHA_CAMINHO").replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
    meta = await graph(`/sites/${env("PLANILHA_SITE")}/drive/root:/${caminho}?$select=${CAMPOS}`);
  } else {
    meta = await graph(`/shares/${idCompartilhamento(env("PLANILHA_URL"))}/driveItem?$select=${CAMPOS}`);
  }
  localizado = { drive: meta.parentReference?.driveId, item: meta.id };
  return meta;
}

/* ---------------- verificação periódica (arquivo / graph) ---------------- */

async function verificar(cfg) {
  if (cfg.modo === "arquivo") {
    const st = await stat(cfg.arquivo).catch(() => { throw new ErroPlanilha(`Arquivo não encontrado: ${cfg.arquivo}`); });
    const marca = `${st.size}-${st.mtimeMs}`;
    if (estado.hash === marca) { estado.verificadoEm = new Date(); return; }
    const lido = await lerWorkbook(await readFile(cfg.arquivo));
    publicar({ ...lido, hash: marca, fonte: { nome: path.basename(cfg.arquivo), modificadoEm: st.mtime } });
    return;
  }
  const meta = await metadadosGraph();
  if (estado.hash === meta.eTag) { estado.verificadoEm = new Date(); return; }
  if (meta.size > TAMANHO_MAX) throw new ErroPlanilha("A planilha passa de 30 MB; reduza o arquivo ou separe as abas.");
  const lido = await lerWorkbook(await graph(`/drives/${localizado.drive}/items/${localizado.item}/content`, { binario: true }));
  publicar({
    ...lido, hash: meta.eTag,
    fonte: { nome: meta.name, webUrl: meta.webUrl, modificadoEm: meta.lastModifiedDateTime, modificadoPor: meta.lastModifiedBy?.user?.displayName ?? null },
  });
}

let emAndamento = null;
let ultimaTentativa = 0;

/* Uma verificação por intervalo para todos os usuários, não uma por tela aberta.
   forcar: "Atualizar agora" (ainda assim, no máximo uma vez a cada 10 s). */
export async function atualizarSeNecessario({ forcar = false } = {}) {
  const cfg = configPlanilha();
  if (cfg.modo === "envio" || cfg.faltando.length) return cfg;
  const idade = Date.now() - ultimaTentativa;
  if (idade > (forcar ? 10e3 : cfg.intervalo * 1000)) {
    emAndamento ??= (async () => {
      ultimaTentativa = Date.now();
      const erroAntes = estado.erro;
      try { await verificar(cfg); estado.erro = null; }
      catch (err) {
        if (!(err instanceof ErroPlanilha)) console.error("Planilha ao vivo:", err);
        estado.erro = err instanceof ErroPlanilha ? err.message : "Falha inesperada ao ler a planilha.";
      }
      if (estado.erro !== erroAntes) avisar();
    })().finally(() => { emAndamento = null; });
    await emAndamento;
  }
  return cfg;
}

/* Com alguém olhando a tela (eventos abertos), arquivo/graph são verificados sozinhos. */
let relogio = null;
export function acompanhar(ligado) {
  const cfg = configPlanilha();
  if (ligado && !relogio && cfg.modo !== "envio") {
    relogio = setInterval(() => atualizarSeNecessario().catch(() => {}), cfg.intervalo * 1000);
    relogio.unref();
  } else if (!ligado && relogio) {
    clearInterval(relogio);
    relogio = null;
  }
}
