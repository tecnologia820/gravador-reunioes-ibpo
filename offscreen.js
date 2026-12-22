/*
 * Documento invisível: o service worker não consegue criar um endereço
 * blob: para o download, então ele pede aqui. O arquivo é montado com os
 * pedaços do banco. O pedido é confirmado na hora e o arquivo pronto volta
 * numa mensagem à parte, porque em computador lento a montagem pode demorar.
 * O service worker fecha este documento quando não há mais cópia em andamento.
 */
import { arquivoDaReuniao, arquivoLeve } from './lib/db.js';

async function montar({ id, parte, mime }) {
  const aviso = { tipo: 'copia-montada', id, parte };
  try {
    const blob = await (parte === 'leve' ? arquivoLeve : arquivoDaReuniao)(id, mime);
    if (blob) aviso.url = URL.createObjectURL(blob);
  } catch (e) {
    aviso.erro = String(e?.message || e);
  }
  await chrome.runtime.sendMessage(aviso).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, _remetente, responder) => {
  if (msg?.alvo !== 'offscreen') return false;
  if (msg.tipo === 'montar') {
    responder({ recebido: true });
    montar(msg);
  }
  if (msg.tipo === 'soltar') URL.revokeObjectURL(msg.url);
  return false;
});
