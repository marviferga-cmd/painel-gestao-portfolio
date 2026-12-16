/* =========================================================
   PLANILHA AO VIVO — fonte dos dados
   Lê um .xlsx do SharePoint/OneDrive pelo Microsoft Graph (ou de um
   arquivo local, para testes) e guarda o resultado SÓ EM MEMÓRIA:
   nada da planilha é gravado no banco.

   A cada PLANILHA_INTERVALO segundos (no máximo) o servidor consulta
   o eTag do arquivo; só baixa de novo quando a planilha mudou.

   Variáveis de ambiente
     MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET   aplicativo do Azure AD (Entra ID)
     Onde está o arquivo (use UMA das formas):
       PLANILHA_URL                     link de compartilhamento do SharePoint
       PLANILHA_SITE + PLANILHA_CAMINHO site ("tenant.sharepoint.com:/sites/STI") e caminho
                                        dentro da biblioteca padrão ("Pasta/Relatorio.xlsx")
       PLANILHA_ARQUIVO                 caminho de um .xlsx local (desenvolvimento)
     PLANILHA_ABA        aba aberta por padrão (senão, a primeira)
     PLANILHA_INTERVALO  segundos entre verificações (padrão 60, mínimo 15)
   ========================================================= */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";
import { lerAba } from "./lib/planilha.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const TAMANHO_MAX = 30 * 1024 * 1024;

const env = (k) => process.env[k]?.trim() || "";

export function configPlanilha() {
  const intervalo = Math.max(15, Number(env("PLANILHA_INTERVALO")) || 60);
  const arquivo = env("PLANILHA_ARQUIVO");
  if (arquivo) return { modo: "arquivo", arquivo, intervalo, faltando: [] };

  const faltando = ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET"].filter((k) => !env(k));
  const temLocal = env("PLANILHA_URL") || (env("PLANILHA_SITE") && env("PLANILHA_CAMINHO"));
  if (!temLocal) faltando.push("PLANILHA_URL (ou PLANILHA_SITE + PLANILHA_CAMINHO)");
  return { modo: "graph", intervalo, faltando };
}

class ErroPlanilha extends Error {}

/* ---------------- Microsoft Graph ---------------- */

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
  if (localizado) {
    return graph(`/drives/${localizado.drive}/items/${localizado.item}?$select=${CAMPOS}`);
  }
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

/* ---------------- leitura ---------------- */

async function lerWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); }
  catch { throw new ErroPlanilha("O arquivo não pôde ser lido como planilha .xlsx."); }
  const abas = wb.worksheets.filter((ws) => ws.state !== "hidden" && ws.state !== "veryHidden");
  return new Map(abas.map((ws) => [ws.name, lerAba(ws)]));
}

async function verificar(cfg) {
  if (cfg.modo === "arquivo") {
    const st = await stat(cfg.arquivo).catch(() => { throw new ErroPlanilha(`Arquivo não encontrado: ${cfg.arquivo}`); });
    const etag = `${st.size}-${st.mtimeMs}`;
    if (estado.etag === etag) return;
    estado.abas = await lerWorkbook(await readFile(cfg.arquivo));
    Object.assign(estado, { etag, atualizadoEm: new Date(), fonte: { nome: path.basename(cfg.arquivo), modificadoEm: st.mtime } });
    return;
  }
  const meta = await metadadosGraph();
  if (estado.etag === meta.eTag) return;
  if (meta.size > TAMANHO_MAX) throw new ErroPlanilha("A planilha passa de 30 MB; reduza o arquivo ou separe as abas.");
  const buffer = await graph(`/drives/${localizado.drive}/items/${localizado.item}/content`, { binario: true });
  estado.abas = await lerWorkbook(buffer);
  Object.assign(estado, {
    etag: meta.eTag,
    atualizadoEm: new Date(),
    fonte: { nome: meta.name, webUrl: meta.webUrl, modificadoEm: meta.lastModifiedDateTime, modificadoPor: meta.lastModifiedBy?.user?.displayName ?? null },
  });
}

/* Estado compartilhado por todos os usuários: uma verificação por intervalo, não uma por tela aberta. */
const estado = { abas: null, etag: null, atualizadoEm: null, verificadoEm: null, fonte: null, erro: null };
let emAndamento = null;

/* forcar: o usuário clicou em "Atualizar agora" (ainda assim, no máximo uma vez a cada 10 s) */
export async function dadosPlanilha({ forcar = false } = {}) {
  const cfg = configPlanilha();
  if (cfg.faltando.length) return { cfg, estado: null };
  const idade = estado.verificadoEm ? Date.now() - estado.verificadoEm : Infinity;
  if (idade > (forcar ? 10e3 : cfg.intervalo * 1000)) {
    emAndamento ??= verificar(cfg)
      .then(() => { estado.erro = null; })
      .catch((err) => {
        if (!(err instanceof ErroPlanilha)) console.error("Planilha ao vivo:", err);
        estado.erro = err instanceof ErroPlanilha ? err.message : "Falha inesperada ao ler a planilha.";
      })
      .finally(() => { estado.verificadoEm = Date.now(); emAndamento = null; });
    await emAndamento;
  }
  return { cfg, estado };
}
