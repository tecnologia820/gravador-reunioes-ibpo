/*
 * Regras da transcrição e do resumo que saem sozinhos quando a reunião termina, para quem tem a
 * chave do Gemini nos Ajustes. Sem chrome.* nem banco, para testar no Node.
 *
 * Cada reunião guarda em `automatico` a situação. Quem faz é o documento invisível (offscreen.js),
 * a pedido do background.js; como a situação fica no banco, o que parar no meio (navegador
 * fechado, sem internet) recomeça sozinho.
 *
 *   pendente → fazendo → pronto
 *                 └────→ pendente de novo, ou falhou
 */

/** Espera antes de cada nova tentativa: queda de internet, limite por minuto, limite do dia. */
const ESPERAS_MS = Object.freeze([2 * 60_000, 30 * 60_000, 6 * 3_600_000]);
/** Sem sinal por mais que isto, o trabalho parou (o documento invisível avisa a cada passo). */
export const SEM_SINAL_MS = 10 * 60_000;

const temAudio = (r) => !r.semMidia && ((r.tamanhoLeve || 0) > 0 || (!r.soLeve && (r.tamanho || 0) > 0));

/** O que marcar na reunião que terminou (undefined = nada a fazer). */
export function automaticoAoTerminar(r, config = {}, temChave = false) {
  if (!temChave || config.automatico === false) return undefined;
  if (!temAudio(r) && !(r.totalFalas > 0)) return undefined;
  return { estado: 'pendente', tentativas: 0 };
}

export function automaticoAtivo(r) {
  return ['pendente', 'fazendo'].includes(r?.automatico?.estado);
}

/** A cópia da transcrição em Downloads espera a do áudio, mas só a primeira tentativa. */
export function esperaATranscricao(r) {
  return automaticoAtivo(r) && !(r.automatico.tentativas > 0);
}

/** A próxima reunião a fazer: uma por vez, a mais nova primeiro. */
export function proximaAutomatica(reunioes, agora = Date.now()) {
  if ((reunioes || []).some((r) => r.automatico?.estado === 'fazendo')) return null;
  const prontas = (reunioes || []).filter((r) => r.automatico?.estado === 'pendente' && !((r.automatico.naoAntesDe || 0) > agora));
  return prontas.sort((a, b) => (b.inicio || 0) - (a.inicio || 0))[0]?.id ?? null;
}

/**
 * Parou antes do fim. `definitivo`: tentar de novo não resolve (chave recusada, sem fala).
 * `cortado`: o navegador fechou no meio, então a primeira nova tentativa não precisa esperar.
 */
export function depoisDeFalhar(a, erro, { definitivo = false, chave = false, cortado = false } = {}, agora = Date.now()) {
  const tentativas = (a?.tentativas || 0) + 1;
  const base = { tentativas, erro: String(erro || 'erro desconhecido').slice(0, 300), ...(chave ? { chave: true } : {}) };
  const espera = ESPERAS_MS[tentativas - 1];
  if (definitivo || chave || espera == null) return { ...base, estado: 'falhou' };
  return { ...base, estado: 'pendente', naoAntesDe: cortado && tentativas === 1 ? agora : agora + espera };
}

/** O que a tela mostra enquanto (ou se) o resumo não está pronto. */
export function textoDoAutomatico(a) {
  if (a?.estado === 'fazendo') return a.etapa === 'resumindo' ? 'O Gemini está escrevendo o resumo…' : 'O Gemini está ouvindo a reunião para transcrever…';
  if (a?.estado === 'pendente') return a.tentativas ? `Vou tentar de novo sozinho: ${a.erro}.` : 'Na fila para transcrever e resumir com o Gemini.';
  if (a?.estado === 'falhou') return `Não consegui resumir: ${a.erro}.`;
  return '';
}
