/*
 * Regras da transcrição e do resumo que vão sozinhos para a nuvem da iBPO quando a reunião termina,
 * para o Claude achar depois. O vídeo não vai. Veem a própria pessoa e a Matriz; reunião de um lead
 * aparece também na ficha dele, para quem atende o lead no CRM. Sem chrome.* nem banco, para testar no Node; quem envia é o background.js, com lib/nuvem.js.
 *
 * Cada reunião guarda em `nuvem` a situação, que recomeça sozinha se o navegador fechar no meio:
 *
 *   pendente → guardada → vai de novo se o título, a transcrição ou o resumo mudar
 *      └─────→ falhou (só o que não adianta repetir)
 *   fora: a pessoa escolheu não enviar, ou tirou depois; com `tirar`, falta apagar o que já foi
 *
 * `escolha` é a hora em que a reunião terminou ou a pessoa escolheu. Vai em cada pedido: o servidor
 * só aceita o que ela escolheu por último, e um envio atrasado não desfaz um "não enviar".
 * `conta` diz que algo pode ter ido com ela, mesmo que a resposta não tenha chegado.
 *
 * Sem `nuvem`: começou a ser gravada antes da 1.0.13, ou foi importada. Só vai se a pessoa pedir.
 */
import { esperaATranscricao } from './automatico.js';

export const ESPERA_AO_TERMINAR_MS = 5 * 60_000; // dá tempo de escolher "Não enviar"
/** Espera antes de cada nova tentativa. A última vale daí em diante: não desiste. */
const ESPERAS_MS = Object.freeze([2 * 60_000, 10 * 60_000, 3_600_000, 6 * 3_600_000]);

/** O que marcar na reunião que começa a ser gravada. */
export const nuvemAoComecar = () => ({ estado: 'pendente' });

/** E quando ela termina. Quem já escolheu não enviar, durante a gravação, fica assim. */
export const nuvemAoTerminar = (r, agora = Date.now()) => (r.nuvem?.estado === 'pendente' && !r.nuvem.conta ? { estado: 'pendente', escolha: agora, naoAntesDe: agora + ESPERA_AO_TERMINAR_MS } : r.nuvem);

/** A pessoa escolheu enviar, ou não. */
export function escolher(n, enviar, agora = Date.now()) {
  const nova = { escolha: Math.max(agora, (n?.escolha || 0) + 1), ...(n?.conta ? { conta: n.conta } : {}) };
  return enviar ? { estado: 'pendente', ...nova } : { estado: 'fora', ...nova, ...(n?.conta ? { tirar: true } : {}) };
}

/** A reunião foi apagada deste computador. O que ainda precisa sair da nuvem fica anotado à parte, e a fila insiste. */
export function restoDaApagada(r) {
  const nuvem = r.nuvem && escolher(r.nuvem, false);
  return nuvem?.tirar ? { id: r.id, inicio: r.inicio, apagada: true, nuvem } : null;
}

/** O que identifica o conteúdo enviado: mudou, vai de novo. */
export const marcaDoConteudo = (r) => [r.titulo, r.totalFalas || 0, r.transcritaEm || 0, r.transcricaoDe || '', r.resumo?.em || 0].join('|');

const temTexto = (r) => r.totalFalas > 0 || Boolean(r.resumo);

/** Quantas só esperam a pessoa abrir a conta para ir. */
export const esperandoConta = (reunioes) => reunioes.filter((r) => r.nuvem?.estado === 'pendente' && r.status === 'pronta' && temTexto(r)).length;

/**
 * A conta foi conectada sozinha: as que terminaram antes disso ficam só no computador, até a pessoa mandar.
 * Menos a que ela mesma já tinha mandado enviar (sem `naoAntesDe`). Devolve `{ id, nuvem }` de cada uma.
 */
export const segurarAsDeAntes = (reunioes) =>
  reunioes.filter(({ nuvem: n, status }) => n?.estado === 'pendente' && !n.conta && n.naoAntesDe && status !== 'gravando').map((r) => ({ id: r.id, nuvem: escolher(r.nuvem, false) }));

/** O que falta fazer com esta reunião, com a conta que está aberta: 'guardar', 'tirar' ou null. */
export function oQueFalta(r, conta) {
  const n = r.nuvem;
  if (!conta || !n) return null;
  if (n.estado === 'fora') return n.tirar && n.conta === conta ? 'tirar' : null;
  if (r.status !== 'pronta' || !temTexto(r) || esperaATranscricao(r)) return null;
  // com outra conta, criaria uma segunda cópia, que ninguém saberia tirar
  if (n.conta && n.conta !== conta) return null;
  if (n.estado === 'pendente') return 'guardar';
  return n.estado === 'guardada' && n.marca !== marcaDoConteudo(r) ? 'guardar' : null;
}

/** A próxima: uma por vez, a mais nova primeiro. */
export function proximaDaNuvem(reunioes, conta, agora = Date.now()) {
  const prontas = (reunioes || []).filter((r) => oQueFalta(r, conta) && !(r.nuvem.naoAntesDe > agora));
  return prontas.sort((a, b) => (b.inicio || 0) - (a.inicio || 0))[0] || null;
}

/** Quando a fila precisa andar de novo, ou null se não falta nada. */
export function quandoVoltar(reunioes, conta) {
  const horas = (reunioes || []).filter((r) => oQueFalta(r, conta)).map((r) => r.nuvem.naoAntesDe || 0);
  return horas.length ? Math.min(...horas) : null;
}

/** Não foi. `definitivo`: repetir o mesmo pedido não resolve. */
export function depoisDeNaoIr(n, erro, { definitivo = false } = {}, agora = Date.now()) {
  const tentativas = (n.tentativas || 0) + 1;
  const base = { ...n, tentativas, erro: String(erro || 'erro desconhecido').slice(0, 300) };
  return definitivo ? { ...base, estado: 'falhou' } : { ...base, naoAntesDe: agora + ESPERAS_MS[Math.min(tentativas, ESPERAS_MS.length) - 1] };
}

/**
 * A sala do Meet que vai junto: é por ela que a reunião chega à ficha do lead. A que foi guardada antes da
 * 1.0.14, com a promessa de que só a pessoa e a Matriz veriam, continua assim, mesmo se for de novo.
 */
export const salaParaMandar = (r) => (r.nuvem?.marca && !r.nuvem.sala ? '' : r.codigo || '');

/** Quem vê o que está na nuvem. Sem o lead ainda, ele pode aparecer depois: basta registrar o compromisso com o link. */
function quemVe(r) {
  if (!salaParaMandar(r)) return 'Só você e a Matriz veem.';
  return r.lead ? `Quem atende ${r.lead.nome} no CRM também vê, na ficha do lead.` : 'Só você e a Matriz veem. Se for de um lead do CRM, ela aparece na ficha dele.';
}

/**
 * O que a tela diz sobre a nuvem e os botões: 'entrar', 'enviar', 'nao-enviar' e 'tirar'.
 * null quando não há o que dizer (reunião sem transcrição).
 */
export function situacaoNaNuvem(r, conta, agora = Date.now()) {
  const n = r.nuvem;
  if (n?.estado === 'fora') {
    if (!n.tirar) return { tipo: 'fora', texto: 'Esta reunião não vai para a nuvem: fica só neste computador.', acoes: ['enviar'] };
    if (n.conta !== conta) return { tipo: 'alerta', texto: `Para tirar a transcrição da nuvem, entre com a conta ${n.conta}.`, acoes: ['entrar'] };
    return n.tentativas ? { tipo: 'alerta', texto: `A transcrição ainda não saiu da nuvem: ${n.erro}. Vou tentar de novo sozinho.`, acoes: [] } : { tipo: 'andando', texto: 'Tirando a transcrição da nuvem…', acoes: [] };
  }
  const gravando = r.status === 'gravando';
  if (gravando && !n) return null;
  if (!gravando && (r.status !== 'pronta' || !temTexto(r))) return null;
  if (n?.estado === 'guardada') return { tipo: 'certo', texto: `Transcrição guardada na nuvem. ${quemVe(r)}`, acoes: ['tirar'] };
  if (n?.estado === 'falhou') return { tipo: 'alerta', texto: `A transcrição não foi para a nuvem: ${n.erro}.`, acoes: ['enviar'] };
  if (!gravando && !n) return { tipo: 'fora', texto: 'A transcrição está só neste computador. Na nuvem, o Claude também acha esta reunião.', acoes: ['enviar'] };
  if (n.conta && conta && n.conta !== conta) return { tipo: 'alerta', texto: `A transcrição começou a ir com a conta ${n.conta}. Entre com ela para terminar.`, acoes: ['entrar', 'nao-enviar'] };
  if (!conta) return { tipo: 'fora', texto: `Entre com a sua conta da iBPO: a transcrição vai para a nuvem, e o Claude acha esta reunião depois. ${quemVe(r)}`, acoes: ['entrar', 'nao-enviar'] };
  if (gravando) return { tipo: 'fora', texto: `Quando a reunião terminar, a transcrição vai para a nuvem. ${quemVe(r)}`, acoes: ['nao-enviar'] };
  if (n.tentativas) return { tipo: 'alerta', texto: `A transcrição ainda não foi para a nuvem: ${n.erro}. Vou tentar de novo sozinho.`, acoes: ['nao-enviar'] };
  if (n.naoAntesDe > agora || esperaATranscricao(r)) return { tipo: 'fora', texto: `A transcrição vai para a nuvem em alguns minutos. ${quemVe(r)}`, acoes: ['nao-enviar'] };
  return { tipo: 'andando', texto: 'Enviando a transcrição para a nuvem…', acoes: ['nao-enviar'] };
}
