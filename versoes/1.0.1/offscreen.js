/*
 * Documento invisível: o service worker não consegue criar um endereço
 * blob: para o download, então ele pede aqui. O arquivo é montado com os
 * pedaços do banco e fica na memória só até o download terminar (o service
 * worker fecha este documento quando não há mais download nosso em andamento).
 */
import { arquivoDaReuniao } from './lib/db.js';

chrome.runtime.onMessage.addListener((msg, _remetente, responder) => {
  if (msg?.alvo !== 'offscreen') return false;
  if (msg.tipo === 'montar') {
    arquivoDaReuniao(msg.id, msg.mime)
      .then((blob) => responder(blob ? { url: URL.createObjectURL(blob), tamanho: blob.size } : { erro: 'Gravação sem arquivo.' }))
      .catch((e) => responder({ erro: String(e?.message || e) }));
    return true;
  }
  return false;
});
