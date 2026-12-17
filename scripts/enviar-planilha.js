/* =========================================================
   ENVIO AO VIVO DA PLANILHA (roda no computador com o OneDrive sincronizado)
   Acompanha o .xlsx sincronizado do SharePoint e envia ao painel assim que
   ele muda. Sem dependências: só Node 22+.

     npm run planilha:enviar        (lê as variáveis de .env.agente)

   Variáveis
     PAINEL_URL        endereço do painel, ex.: https://painel.up.railway.app
     PLANILHA_TOKEN    a mesma chave configurada no servidor
     PLANILHA_LOCAL    caminho do .xlsx — ou de uma PASTA (e subpastas): aí a planilha
                       atual é a do mês mais recente no nome ("…dezembro2026.xlsx"; sem
                       mês no nome, a alterada por último) e as dos meses anteriores
                       vão para a evolução mensal do painel
     PLANILHA_PADRAO   com pasta: só arquivos cujo nome contém este texto (ex.: RGS)
     PLANILHA_HISTORICO com pasta: quantos meses anteriores enviar (padrão 11; 0 desliga)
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
const HISTORICO = Math.max(0, Math.min(11, Number(env("PLANILHA_HISTORICO") || 11)));

const MESES = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
/* "RGS e TANS dezembro2026.xlsx" → "2026-12" (mesma regra do servidor) */
function mesDoNome(nome) {
  const t = nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const i = MESES.findIndex((m) => t.includes(m));
  const ano = t.match(/(20\d{2})/)?.[1];
  return i >= 0 && ano ? `${ano}-${String(i + 1).padStart(2, "0")}` : null;
}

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

/* arquivo ou pasta → { atual, anteriores } (caminhos), do mês mais recente para o mais antigo */
async function localizar() {
  const st = await stat(LOCAL);
  if (st.isFile()) return { atual: LOCAL, anteriores: [] };
  const achados = [];
  async function varrer(pasta, nivel) {
    for (const e of await readdir(pasta, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(pasta, e.name);
      if (e.isDirectory() && nivel < 4) await varrer(p, nivel + 1);
      else if (e.isFile() && ehPlanilha(e.name)) {
        const s = await stat(p).catch(() => null);
        if (s) achados.push({ p, mes: mesDoNome(e.name) ?? "", mtimeMs: s.mtimeMs });
      }
    }
  }
  await varrer(LOCAL, 0);
  if (!achados.length) throw new Error(`Nenhuma planilha .xlsx${PADRAO ? ` com "${PADRAO}" no nome` : ""} em ${LOCAL}`);
  achados.sort((a, b) => b.mes.localeCompare(a.mes) || b.mtimeMs - a.mtimeMs);
  // um arquivo por mês no histórico (o alterado por último, se houver dois)
  const vistos = new Set([achados[0].mes]);
  const anteriores = achados.slice(1).filter((a) => a.mes && !vistos.has(a.mes) && vistos.add(a.mes)).slice(0, HISTORICO).map((a) => a.p);
  return { atual: achados[0].p, anteriores };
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
  if (!r.ok) throw Object.assign(new Error(j.error || `painel respondeu ${r.status}`), { status: r.status });
  return j;
}

let marcaLocal = null;    // "caminho|tamanho|mtime" da última leitura
let hashLocal = null;
let hashServidor = null;
const marcasHist = new Map();   // caminho → { marca, hash }
let histServidor = {};          // nome do arquivo → hash que o painel tem
const recusados = new Set();    // hashes que o painel não aceitou no histórico (sem quadro de IMR)
let ocupado = false, deNovo = false;
let ultimoErro = null;

async function ciclo({ consultarServidor = false } = {}) {
  if (ocupado) { deNovo = true; return; }
  ocupado = true;
  try {
    const { atual: arquivo, anteriores } = await localizar();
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
    if (consultarServidor) {
      const r = await painel("GET");
      hashServidor = r.hash;
      histServidor = r.historico ?? {};
    }
    if (hashLocal !== hashServidor) {
      const r = await painel("POST", ciclo.buffer, {
        "Content-Type": "application/octet-stream",
        "X-Arquivo-Nome": encodeURIComponent(path.basename(ciclo.arquivo)),
        "X-Arquivo-Modificado": ciclo.mtime.toISOString(),
      });
      hashServidor = r.hash;
      log(`${r.mudou ? "Enviada" : "Já estava no painel"}: ${path.basename(ciclo.arquivo)} (versão ${r.versao})`);
    }
    // meses anteriores: só quando o painel não tem aquela versão (depois de reiniciar, ou se alguém corrigiu o mês)
    for (const p of anteriores) {
      const s = await stat(p);
      const marca = `${s.size}|${s.mtimeMs}`;
      let h = marcasHist.get(p);
      if (h?.marca !== marca) {
        const buf = await lerComPaciencia(p);
        h = { marca, hash: createHash("sha256").update(buf).digest("hex"), buf };
        marcasHist.set(p, h);
      }
      const nome = path.basename(p);
      if (histServidor[nome] === h.hash || recusados.has(h.hash)) { delete h.buf; continue; }
      const buf = h.buf ?? await lerComPaciencia(p);
      try {
        await painel("POST", buf, {
          "Content-Type": "application/octet-stream", "X-Papel": "historico",
          "X-Arquivo-Nome": encodeURIComponent(nome), "X-Arquivo-Modificado": s.mtime.toISOString(),
        });
        histServidor[nome] = h.hash;
        log(`Histórico enviado: ${nome}`);
      } catch (err) {
        if (err.status !== 400) throw err;   // falha de conexão: o log geral (sem repetir) cuida
        recusados.add(h.hash);               // planilha sem IMR: não insiste com o mesmo conteúdo
        log(`Histórico recusado (${nome}): ${err.message}`);
      }
      delete h.buf;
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
