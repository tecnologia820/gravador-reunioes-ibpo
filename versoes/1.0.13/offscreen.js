/*
 * Documento invisível, para o que o service worker não consegue fazer:
 *  - montar o arquivo da cópia (ele não cria o endereço blob: do download);
 *  - transcrever e resumir com o Gemini (demora mais do que o Chrome deixa o service worker viver).
 * O pedido é confirmado na hora e o resultado volta numa mensagem à parte, porque em computador
 * lento pode demorar. O service worker fecha este documento quando não há mais nada em andamento.
 */
import * as db from './lib/db.js';
import { resumirReuniao, transcreverReuniao } from './lib/transcrever-reuniao.js';

const avisar = (msg) => chrome.runtime.sendMessage(msg).catch(() => {});

async function montar({ id, parte, mime }) {
  const aviso = { tipo: 'copia-montada', id, parte };
  try {
    const blob = await (parte === 'leve' ? db.arquivoLeve : db.arquivoDaReuniao)(id, mime);
    if (blob) aviso.url = URL.createObjectURL(blob);
  } catch (e) {
    aviso.erro = String(e?.message || e);
  }
  await avisar(aviso);
}

// Sinal de vida (o service worker recomeça o que ficar sem sinal) e a etapa que a tela mostra.
async function marcarEtapa(id, etapa) {
  if (fazendo.has(id)) fazendo.set(id, etapa);
  await db.atualizarReuniao(id, (x) => (x.automatico ? { ...x, automatico: { ...x.automatico, etapa, em: Date.now() } } : x));
  await avisar({ tipo: 'automatico-andou', id });
}

async function transcreverEResumir(id) {
  const chave = await db.lerAjuste('chave-do-gemini');
  if (!chave) throw Object.assign(new Error('a chave do Gemini não está mais nos Ajustes'), { chave: true });
  const r = await db.lerReuniao(id);
  if (!r) return;
  let semAudio = null;
  if (!r.semMidia && r.transcricaoDe !== 'audio') {
    try {
      await transcreverReuniao(id, chave, { aoProgredir: () => marcarEtapa(id, 'transcrevendo') });
    } catch (e) {
      // sem resposta, fora do ar, limite ou chave: tenta de novo (ou avisa). O resto (sem fala, sem
      // áudio) não muda se repetir: resume o que as legendas trouxeram.
      if (e?.name === 'ErroDoGemini') throw e;
      semAudio = e;
    }
  }
  if (!(await db.lerFalas(id)).length) throw Object.assign(semAudio || new Error('a reunião ficou sem transcrição'), { definitivo: true });
  await marcarEtapa(id, 'resumindo');
  await resumirReuniao(id, chave);
}

const fazendo = new Map(); // reunião → etapa

async function automatico({ id }) {
  // Se o computador dormiu no meio, o service worker achou que parou e pediu de novo: continua o que já está andando.
  if (fazendo.has(id)) return marcarEtapa(id, fazendo.get(id));
  fazendo.set(id, 'transcrevendo');
  const batida = setInterval(() => marcarEtapa(id, fazendo.get(id)).catch(() => {}), 60_000);
  const aviso = { tipo: 'automatico-acabou', id };
  try {
    await transcreverEResumir(id);
  } catch (e) {
    Object.assign(aviso, { erro: String(e?.message || e), definitivo: Boolean(e?.definitivo), chave: Boolean(e?.chave) });
  }
  clearInterval(batida);
  fazendo.delete(id);
  await avisar(aviso);
}

chrome.runtime.onMessage.addListener((msg, _remetente, responder) => {
  if (msg?.alvo !== 'offscreen') return false;
  if (msg.tipo === 'montar') {
    responder({ recebido: true });
    montar(msg);
  }
  if (msg.tipo === 'automatico') {
    responder({ recebido: true });
    automatico(msg);
  }
  if (msg.tipo === 'soltar') URL.revokeObjectURL(msg.url);
  return false;
});
