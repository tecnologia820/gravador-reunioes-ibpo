/*
 * Regras das cópias em Downloads › Reuniões iBPO. Sem chrome.* nem banco, para testar no Node.
 *
 * Cada reunião guarda em `copias` a situação de cada arquivo (transcrição, vídeo leve, vídeo
 * completo). Quem copia é o background.js, um arquivo por vez. Como a situação fica no banco,
 * a cópia que parar no meio (navegador fechado, notebook que travou) recomeça sozinha.
 *
 *   pendente → montando → baixando → pronta
 *                 └──────────┴────→ pendente de novo, ou falhou / cancelada
 */

import { esperaATranscricao } from './automatico.js';

/** Na ordem em que são salvas: o que é pequeno fica pronto em segundos. */
export const PARTES = Object.freeze(['transcricao', 'leve', 'completo']);
export const MAX_TENTATIVAS = 6;
export const MONTANDO_NO_MAXIMO_MS = 5 * 60_000;
export const ESPERA_AO_ABRIR_MS = 60_000;
const ATIVAS = ['pendente', 'montando', 'baixando'];

export function copiaNova(extra = {}) {
  return { estado: 'pendente', tentativas: 0, ...extra };
}

/** A reunião ainda tem de onde tirar este arquivo? */
export function temFonte(r, parte) {
  if (!r) return false;
  if (parte === 'transcricao') return r.totalFalas > 0;
  if (r.semMidia) return false;
  if (parte === 'leve') return r.tamanhoLeve > 0;
  return !r.soLeve && r.tamanho > 0;
}

/** O que salvar quando a reunião termina, conforme os ajustes (undefined = nada). */
export function copiasAoTerminar(r, config = {}) {
  if (config.salvarNoPc === false) return undefined;
  const copias = {};
  for (const parte of PARTES) {
    if (!temFonte(r, parte)) continue;
    // sem a versão leve, o completo vai de qualquer jeito: é o único vídeo que existe
    if (parte === 'completo' && config.copiaCompleta === false && copias.leve) continue;
    copias[parte] = copiaNova();
  }
  return Object.keys(copias).length ? copias : undefined;
}

export function copiaAtiva(r, parte) {
  return ATIVAS.includes(r?.copias?.[parte]?.estado);
}

export function algumaAtiva(r) {
  return PARTES.some((p) => copiaAtiva(r, p));
}

/** O arquivo está mesmo em Downloads? (reuniões de antes da 1.0.7 só têm `arquivoNoPc`) */
export function temCopia(r, parte) {
  const c = r?.copias?.[parte];
  if (c) return c.estado === 'pronta';
  if (!r?.arquivoNoPc || parte === 'transcricao') return false;
  return / \(versão leve\)( \(\d+\))?\.webm$/.test(r.arquivoNoPc) === (parte === 'leve');
}

/** A próxima cópia a fazer: a pedida na tela, depois as pequenas, depois as mais novas. */
export function proximaCopia(reunioes, { agora = Date.now(), gravando = false } = {}) {
  let melhor = null;
  for (const r of reunioes || []) {
    for (const parte of PARTES) {
      const c = r.copias?.[parte];
      if (c?.estado !== 'pendente' || (c.naoAntesDe || 0) > agora) continue;
      // a transcrição espera a do áudio, para não salvar a das legendas e depois outra
      if (parte === 'transcricao' && esperaATranscricao(r)) continue;
      // o vídeo completo espera a gravação em andamento, para não pesar no meio da reunião
      if (parte === 'completo' && gravando && !c.pedida) continue;
      const peso = [c.pedida ? 0 : 1, PARTES.indexOf(parte), -(r.inicio || 0)];
      const i = melhor ? peso.findIndex((v, k) => v !== melhor.peso[k]) : 0;
      if (!melhor || (i >= 0 && peso[i] < melhor.peso[i])) melhor = { id: r.id, parte, peso };
    }
  }
  return melhor && { id: melhor.id, parte: melhor.parte };
}

export function motivoDoErro(erro) {
  const e = String(erro || '');
  if (/NO_SPACE|quota/i.test(e)) return 'sem-espaco';
  if (/^FILE_/.test(e)) return 'bloqueado';
  return 'interrompida';
}

/** A cópia parou antes do fim: tenta de novo, com um intervalo que cresce, até o limite. */
export function depoisDeParar(c, erro, agora = Date.now()) {
  const tentativas = (c.tentativas || 0) + 1;
  const motivo = motivoDoErro(erro);
  const base = { tentativas, motivo, ...(c.pedida ? { pedida: true } : {}) };
  if (motivo === 'sem-espaco' || tentativas >= MAX_TENTATIVAS) return { ...base, estado: 'falhou' };
  return { ...base, estado: 'pendente', naoAntesDe: Math.max(c.naoAntesDe || 0, tentativas === 1 ? 0 : agora + 30_000 * 2 ** (tentativas - 1)) };
}

const NOMES = { transcricao: 'a transcrição', leve: 'o vídeo leve', completo: 'o vídeo completo' };

/**
 * O que a tela mostra sobre uma cópia. `fracao` (0 a 1) vem do download em andamento; o navegador
 * fica um bom tempo em zero antes de informar, e aí é melhor mostrar o tamanho do que "0%".
 */
export function textoDaCopia(parte, c, { fracao = 0, soUmVideo = false, tamanho = '' } = {}) {
  const nome = soUmVideo && parte !== 'transcricao' ? 'o vídeo' : NOMES[parte];
  if (c.estado === 'pronta') return `Cópia salva em Downloads/${c.nome}`;
  if (c.estado === 'baixando') return `Salvando ${nome} em Downloads${tamanho ? ` (${tamanho})` : ''}…${fracao > 0 ? ` ${Math.floor(fracao * 100)}%` : ''}`;
  if (c.estado === 'montando') return `Preparando ${nome} para salvar em Downloads…`;
  if (c.estado === 'pendente') return c.tentativas ? `A cópia parou no meio e vai recomeçar sozinha: ${nome}.` : `Na fila para salvar em Downloads: ${nome}.`;
  if (c.estado === 'cancelada') return `Você cancelou a cópia: ${nome}.`;
  const porque = {
    'sem-espaco': 'falta espaço no disco',
    bloqueado: 'o computador não deixou gravar o arquivo (confira o antivírus e a pasta de Downloads)',
  };
  return `Não consegui salvar ${nome} em Downloads: ${porque[c.motivo] || 'a cópia parou várias vezes'}.`;
}
