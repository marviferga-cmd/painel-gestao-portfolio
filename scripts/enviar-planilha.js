/* =========================================================
   ENVIO AO VIVO DA PLANILHA (roda no computador com o OneDrive sincronizado)
   Acompanha o .xlsx sincronizado do SharePoint e envia ao painel assim que
   ele muda. Sem dependências: só Node 22+.

     npm run planilha:enviar        (lê as variáveis de .env.agente)

   Variáveis
     PAINEL_URL        endereço do painel, ex.: https://painel.up.railway.app
     PLANILHA_TOKEN    a mesma chave configurada no servidor
     PLANILHA_LOCAL    caminho do .xlsx — ou de uma PASTA: aí vale o .xlsx mais
                       recente dela e das subpastas (útil quando sai um arquivo por mês)
     PLANILHA_PADRAO   com pasta: só arquivos cujo nome contém este texto (ex.: RGS)
     PLANILHA_LOG      arquivo de log (padrão: painel-planilha.log na pasta temporária)

   Como fica ao vivo
     - avisos do sistema de arquivos (fs.watch) disparam o envio na hora;
     - a cada 5 s confere data/tamanho do arquivo (caso algum aviso se perca);
     - a cada 30 s pergunta ao painel qual versão ele tem: se o servidor
       reiniciou e perdeu a planilha da memória, ela é reenviada sozinha.
   ========================================================= */
import { createHash } from "node:crypto";
import { appendFileSync, watch } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const env = (k) => process.env[k]?.trim() || "";
const PAINEL = env("PAINEL_URL").replace(/\/+$/, "");
const TOKEN = env("PLANILHA_TOKEN");
const LOCAL = env("PLANILHA_LOCAL");
const PADRAO = env("PLANILHA_PADRAO").toLowerCase();
const LOG = env("PLANILHA_LOG") || path.join(os.tmpdir(), "painel-planilha.log");
const ORIGEM = os.hostname();

function log(msg) {
  const linha = `[${new Date().toLocaleString("pt-BR")}] ${msg}`;
  console.log(linha);
  try { appendFileSync(LOG, linha + "\n"); } catch { /* log é só conveniência */ }
}

const faltando = [["PAINEL_URL", PAINEL], ["PLANILHA_TOKEN", TOKEN], ["PLANILHA_LOCAL", LOCAL]].filter(([, v]) => !v).map(([k]) => k);
if (faltando.length) {
  console.error(`Faltam variáveis: ${faltando.join(", ")} (veja .env.example → "Envio ao vivo").`);
  process.exit(1);
}

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const ehPlanilha = (nome) => /\.xlsx$/i.test(nome) && !nome.startsWith("~$") && (!PADRAO || nome.toLowerCase().includes(PADRAO));

/* arquivo ou pasta → o .xlsx a enviar */
async function localizar() {
  const st = await stat(LOCAL);
  if (st.isFile()) return LOCAL;
  let melhor = null;
  async function varrer(pasta, nivel) {
    for (const e of await readdir(pasta, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(pasta, e.name);
      if (e.isDirectory() && nivel < 4) await varrer(p, nivel + 1);
      else if (e.isFile() && ehPlanilha(e.name)) {
        const s = await stat(p).catch(() => null);
        if (s && (!melhor || s.mtimeMs > melhor.mtimeMs)) melhor = { p, mtimeMs: s.mtimeMs };
      }
    }
  }
  await varrer(LOCAL, 0);
  if (!melhor) throw new Error(`Nenhuma planilha .xlsx${PADRAO ? ` com "${PADRAO}" no nome` : ""} em ${LOCAL}`);
  return melhor.p;
}

/* Excel/OneDrive podem segurar o arquivo por um instante enquanto gravam */
async function lerComPaciencia(arquivo) {
  for (let i = 0; ; i++) {
    try { return await readFile(arquivo); }
    catch (err) {
      if (i >= 5 || !["EBUSY", "EPERM", "EACCES"].includes(err.code)) throw err;
      await espera(1500);
    }
  }
}

async function painel(metodo, corpo, cabecalhos = {}) {
  const r = await fetch(`${PAINEL}/api/planilha/envio`, {
    method: metodo,
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Origem": encodeURIComponent(ORIGEM), ...cabecalhos },
    body: corpo,
    signal: AbortSignal.timeout(60e3),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `painel respondeu ${r.status}`);
  return j;
}

let marcaLocal = null;    // "caminho|tamanho|mtime" da última leitura
let hashLocal = null;
let hashServidor = null;
let ocupado = false, deNovo = false;
let ultimoErro = null;

async function ciclo({ consultarServidor = false } = {}) {
  if (ocupado) { deNovo = true; return; }
  ocupado = true;
  try {
    const arquivo = await localizar();
    const st = await stat(arquivo);
    const marca = `${arquivo}|${st.size}|${st.mtimeMs}`;
    if (marca !== marcaLocal) {
      const buf = await lerComPaciencia(arquivo);
      hashLocal = createHash("sha256").update(buf).digest("hex");
      marcaLocal = marca;
      ciclo.buffer = buf;
      ciclo.arquivo = arquivo;
      ciclo.mtime = st.mtime;
    }
    if (consultarServidor) hashServidor = (await painel("GET")).hash;
    if (hashLocal !== hashServidor) {
      const r = await painel("POST", ciclo.buffer, {
        "Content-Type": "application/octet-stream",
        "X-Arquivo-Nome": encodeURIComponent(path.basename(ciclo.arquivo)),
        "X-Arquivo-Modificado": ciclo.mtime.toISOString(),
      });
      hashServidor = r.hash;
      log(`${r.mudou ? "Enviada" : "Já estava no painel"}: ${path.basename(ciclo.arquivo)} (versão ${r.versao})`);
    }
    if (ultimoErro) { log("Conexão normalizada."); ultimoErro = null; }
  } catch (err) {
    const msg = err.name === "TimeoutError" ? "o painel não respondeu a tempo" : err.message;
    if (msg !== ultimoErro) log(`Falha: ${msg}`);   // não repete a mesma mensagem a cada 5 s
    ultimoErro = msg;
  } finally {
    ocupado = false;
    if (deNovo) { deNovo = false; setTimeout(() => ciclo(), 500); }
  }
}

/* avisos do sistema de arquivos, agrupados (o Excel grava em várias etapas) */
let atraso = null;
const mudou = (_, nome) => {
  if (nome && !/\.xlsx$/i.test(String(nome))) return;
  clearTimeout(atraso);
  atraso = setTimeout(() => ciclo(), 1500);
};
try {
  const st = await stat(LOCAL);
  watch(st.isFile() ? path.dirname(LOCAL) : LOCAL, { recursive: !st.isFile() }, mudou);
} catch (err) {
  log(`Aviso: não deu para acompanhar a pasta (${err.message}); seguindo só com a verificação a cada 5 s.`);
}

log(`Acompanhando ${LOCAL}${PADRAO ? ` (arquivos com "${PADRAO}")` : ""} → ${PAINEL}`);
await ciclo({ consultarServidor: true });
setInterval(() => ciclo(), 5e3);
setInterval(() => ciclo({ consultarServidor: true }), 30e3);
