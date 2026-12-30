/*
 * A conversa com o projeto do Supabase da iBPO (pasta reunioes-ibpo-nuvem):
 *  - o link de uma reunião, que só existe se a pessoa compartilhar: vídeo leve, transcrição e resumo;
 *  - a transcrição e o resumo que vão sozinhos ao terminar, sem o vídeo (regras em lib/na-nuvem.js).
 *
 * A pessoa entra com e-mail e senha; aqui fica só o código da sessão, que o servidor pode cancelar.
 *
 * Com SERVIDOR vazio, nada disso aparece nem acontece.
 */
import './comum.js';
import * as db from './db.js';
import { salaParaMandar, segurarAsDeAntes } from './na-nuvem.js';
import { resumoEmBlocos } from './resumo.js';

const C = globalThis.GravadorComum;

export const SERVIDOR = 'https://obfoufqityflqtevtftz.supabase.co/functions/v1/api';
// Perto do banco e dos vídeos: sem isto o Supabase roda perto de quem envia, e cada consulta atravessa o mundo.
const REGIAO = 'forceFunctionRegion=us-west-2';
/** O perfil, os links da pessoa e os que mandaram para ela. */
export const MINHA_AREA = 'https://crm.ibpo.com.br/reunioes/meus.html';
/** Quem usa o CRM abre a conta por lá, sem outra senha (a página fala com o background.js). O Gestão entra aqui depois. */
export const CONECTAR = Object.freeze({ crm: 'https://crm.ibpo.com.br/gravador' });
const SESSAO = 'sessao-da-nuvem';
const SAIU = 'saiu-da-nuvem'; // a pessoa clicou em sair: ninguém entra por ela
const ULTIMA = 'ultima-conta-da-nuvem';
const TENTATIVAS = 3;

export class ErroDaNuvem extends Error {
  constructor(mensagem, status = 0) {
    super(mensagem);
    this.name = 'ErroDaNuvem';
    this.status = status; // 0: nem chegou no servidor
  }
}

export const lerSessao = () => db.lerAjuste(SESSAO);

/** Entra na conta (`{ email, senha }`) ou cria uma (`{ nome, email, senha, codigo }`) e guarda a sessão. */
export async function entrar(dados, { nova = false } = {}) {
  const { sessao, email, nome } = await pedir(nova ? '/contas' : '/entrar', { metodo: 'POST', json: dados });
  await abrir({ codigo: sessao, email, nome });
}

async function abrir(sessao) {
  await db.salvarAjuste(SAIU, false);
  await db.salvarAjuste(ULTIMA, sessao.email);
  await db.salvarAjuste(SESSAO, sessao);
}

/** Sem conta aberta, e sem a pessoa ter saído dela: o CRM pode conectar sozinho. */
export const podeConectarSozinho = async () => Boolean(SERVIDOR) && !(await lerSessao()) && !(await db.lerAjuste(SAIU));

/**
 * A sessão que a página do CRM pediu para quem está logado lá. No `automatico`, sem clique, as
 * reuniões que já estavam aqui não vão sozinhas, a não ser que a conta seja a mesma de antes: ninguém avisou a
 * pessoa quando ela gravou. Devolve quantas ficaram.
 */
export async function entrarDeFora(p, { automatico = false } = {}) {
  const antes = await lerSessao();
  if (!/^[\w-]{43}$/.test(p?.codigo || '') || !p.email || !p.nome) throw new Error('A conta veio incompleta. Recarregue a página e tente de novo.');
  if (antes && antes.email !== p.email) throw new Error(`O gravador já está com a conta ${antes.email}. Saia dela em Minhas reuniões antes de trocar.`);
  const paradas = automatico && (await db.lerAjuste(ULTIMA)) !== p.email ? segurarAsDeAntes(await db.listarReunioes()) : [];
  for (const { id, nuvem } of paradas) await db.atualizarReuniao(id, (r) => ({ ...r, nuvem }));
  await abrir({ codigo: p.codigo, email: String(p.email), nome: String(p.nome) });
  return paradas.length;
}

export async function sair() {
  const s = await lerSessao();
  await db.salvarAjuste(SESSAO, null);
  await db.salvarAjuste(SAIU, true);
  if (s) await pedir('/sair', { codigo: s.codigo, metodo: 'POST' }).catch(() => {});
}

async function pedir(caminho, { codigo, metodo = 'GET', json, corpo, sinal } = {}) {
  let r;
  try {
    r = await fetch(`${SERVIDOR}${caminho}?${REGIAO}`, {
      method: metodo,
      headers: { ...(codigo ? { Authorization: `Bearer ${codigo}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}) },
      body: json ? JSON.stringify(json) : corpo,
      credentials: 'omit',
      cache: 'no-store',
      signal: sinal,
    });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ErroDaNuvem('sem resposta do servidor. Confira a internet');
  }
  const dados = await r.json().catch(() => null);
  if (!r.ok) throw new ErroDaNuvem(dados?.erro || `o servidor respondeu ${r.status}`, r.status);
  return dados;
}

/** Pede com a sessão guardada. Sem ela, ou com ela vencida, o erro tem status 401: a tela pede para entrar. */
async function comSessao(trabalho) {
  const s = await lerSessao();
  try {
    if (!s) throw new ErroDaNuvem('entre com a sua conta da iBPO', 401);
    return await trabalho(s);
  } catch (e) {
    if (e?.status === 401) await db.salvarAjuste(SESSAO, null);
    throw e;
  }
}

/** Uma sessão para a página do link: quem já entrou aqui não digita a senha de novo lá. Vazio se ninguém entrou. */
export async function emprestarSessao() {
  if (!(await lerSessao())) return '';
  return (await comSessao((s) => pedir('/sessao', { codigo: s.codigo, metodo: 'POST', sinal: AbortSignal.timeout(8000) }))).sessao;
}

/** Os links que a pessoa criou (`minhas`) e os de outras pessoas que ela já abriu (`comigo`). */
export const meusLinks = () => comSessao((s) => pedir('/area', { codigo: s.codigo, sinal: AbortSignal.timeout(15000) }));

/** De qual lead do CRM é cada reunião, na mesma ordem: `{ id, nome, link }` ou null. `noCrm`: a pessoa atende leads lá. */
export const leadsDasReunioes = (reunioes) =>
  comSessao((s) => pedir('/leads', { codigo: s.codigo, metodo: 'POST', sinal: AbortSignal.timeout(12000), json: { salas: reunioes.map((r) => ({ sala: r.codigo, inicio: Math.round(r.inicio) || 0 })) } }));

async function insistir(trabalho, sinal) {
  for (let n = 1; ; n++) {
    try {
      return await trabalho();
    } catch (e) {
      const passageiro = e instanceof ErroDaNuvem && (e.status === 0 || e.status >= 500) && e.status !== 507;
      if (!passageiro || n >= TENTATIVAS || sinal?.aborted) throw e;
      await new Promise((ok) => setTimeout(ok, 1500 * n));
    }
  }
}

/** O que a página do link mostra além do vídeo. Puro. */
export function dadosDaPagina(r, falas, nome) {
  return {
    falas: (falas || []).map((f) => ({ quem: f.quem === 'Você' && nome ? nome : f.quem, texto: f.texto, ms: Math.round(f.inicioMs) || 0 })),
    resumo: resumoEmBlocos(r.resumo),
  };
}

/** Guarda, ou atualiza, a transcrição e o resumo. A sala é o que leva a reunião à ficha do lead no CRM. */
export const guardarTranscricao = (r, falas, { titulo, conta }) =>
  comSessao((s) => {
    if (s.email !== conta) throw Object.assign(new ErroDaNuvem('a conta aberta mudou'), { outraConta: true });
    return pedir('/guardadas', {
      codigo: s.codigo,
      metodo: 'POST',
      sinal: AbortSignal.timeout(25000), // o Chrome encerra o service worker que espera 30 segundos
      json: { chaveLocal: r.id, sala: salaParaMandar(r), escolha: r.nuvem.escolha, titulo, inicio: Math.round(r.inicio) || 0, duracaoMs: Math.round(r.duracaoMs) || 0, ...dadosDaPagina(r, falas, s.nome) },
    });
  });

/** Tira da nuvem, e deixa dito lá que não é para aceitar um envio que ainda esteja a caminho. */
export const tirarTranscricao = (r) =>
  comSessao((s) => {
    if (s.email !== r.nuvem?.conta) throw new ErroDaNuvem(`a transcrição foi guardada com a conta ${r.nuvem?.conta}`, 403);
    return pedir('/guardadas/tirar', { codigo: s.codigo, metodo: 'POST', sinal: AbortSignal.timeout(25000), json: { chaveLocal: r.id, escolha: r.nuvem.escolha } });
  });

/** Título, transcrição ou resumo mudaram depois do envio? */
export function mudouDepoisDeEnviar(r) {
  const c = r?.compartilhada;
  return Boolean(c) && (c.titulo !== r.titulo || (r.resumo?.em || 0) > c.em || (r.transcritaEm || 0) > c.em);
}

/** O arquivo que vai para o link: a versão leve; sem ela, o que houver. `null` quando não há mais mídia. */
async function midiaDaReuniao(r) {
  if (r.semMidia) return null;
  const blob = r.modo === 'audio' ? null : await db.arquivoLeve(r.id, r.mimeLeve);
  return blob || (await db.arquivoDaReuniao(r.id, r.mime));
}

/**
 * Envia (ou atualiza) a reunião e guarda o link nela. Reenviar não manda o vídeo de novo.
 * `titulo` é o que aparece na lista.
 */
export async function compartilhar(id, { titulo, acesso, aoProgredir = () => {}, sinal } = {}) {
  const em = Date.now(); // antes de ler: o que mudar daqui em diante ainda não foi
  const r = await db.lerReuniao(id);
  if (!r) throw new Error('a reunião não está mais na lista');
  const falas = await db.lerFalas(id);
  const antes = r.compartilhada;
  return comSessao(async (s) => {
    if (antes) exigirMesmaConta(antes, s);
    const midia = await midiaDaReuniao(r);
    if (!antes && !midia && !falas.length) throw new Error('esta reunião não tem gravação nem transcrição para compartilhar');
    // O vídeo que já está lá continua valendo, mesmo que o daqui tenha sido apagado.
    const quer = antes || { modo: midia ? (r.modo === 'audio' ? 'audio' : 'video') : 'texto', tamanho: midia?.size || 0 };
    // No link, a transcrição anda junto com o vídeo, que pode ter começado depois dela.
    const doVideo = (modo) => (modo === 'texto' ? { duracaoMs: r.duracaoMs, falas } : { duracaoMs: C.duracaoDoVideo(r), falas: C.falasNoTempoDoVideo(r, falas) });
    const comecar = ({ modo, tamanho }) =>
      pedir('/envios', { codigo: s.codigo, metodo: 'POST', sinal, json: { chaveLocal: id, sala: r.codigo, acesso: antes ? 'manter' : acesso, modo, tamanho, titulo, inicio: Math.round(r.inicio) || 0, duracaoMs: Math.round(doVideo(modo).duracaoMs) || 0 } });
    aoProgredir(0.01, 'falando com o servidor');
    let vai = quer;
    let envio = await comecar(vai).catch(async (e) => {
      if (!antes || e?.status !== 404) throw e;
      await esquecerLink(id); // foi desligado pela página: não religa sozinho
      throw new ErroDaNuvem('este link foi desligado. Para criar outro, clique em Compartilhar', 404);
    });
    if (envio.enviarVideo && midia?.size !== vai.tamanho) {
      // o servidor não tem mais aquele vídeo: vale o que há aqui agora
      vai = { modo: midia ? (r.modo === 'audio' ? 'audio' : 'video') : 'texto', tamanho: midia?.size || 0 };
      envio = await comecar(vai);
    }
    const base = `/envios/${envio.id}`;
    try {
      const pronto = await enviarConteudo({ base, envio, midia, pagina: dadosDaPagina({ ...r, titulo }, doVideo(vai.modo).falas, s.nome), codigo: s.codigo, aoProgredir, sinal });
      const compartilhada = { id: pronto.id, link: pronto.link, acesso: pronto.acesso, conta: s.email, em, titulo, modo: vai.modo, tamanho: vai.tamanho };
      if (!(await db.atualizarReuniao(id, (x) => ({ ...x, compartilhada })))) throw new Error('a reunião foi apagada enquanto era enviada');
      return compartilhada;
    } catch (e) {
      // Parado ou sem internet no primeiro envio: nada pela metade fica no servidor.
      if (!antes) await pedir(base, { codigo: s.codigo, metodo: 'DELETE' }).catch(() => {});
      throw e;
    }
  });
}

async function enviarConteudo({ base, envio, midia, pagina, codigo, aoProgredir, sinal }) {
  const mandar = (caminho, op) => insistir(() => pedir(`${base}/${caminho}`, { codigo, sinal, ...op }), sinal);
  await mandar('dados', { metodo: 'PUT', corpo: new Blob([JSON.stringify(pagina)]) });
  for (let i = 0; envio.enviarVideo && i < midia.size; i += envio.tamanhoDaParte) {
    aoProgredir(0.03 + 0.94 * (i / midia.size), `enviando ${C.formatarTamanho(i || 1)} de ${C.formatarTamanho(midia.size)}`);
    await mandar(`partes/${i / envio.tamanhoDaParte + 1}`, { metodo: 'PUT', corpo: midia.slice(i, i + envio.tamanhoDaParte) });
  }
  return mandar('concluir', { metodo: 'POST' });
}

// Outra conta criaria um segundo link, e o primeiro ficaria ligado sem ninguém ver.
function exigirMesmaConta(c, s) {
  if (s.email !== c.conta) throw new ErroDaNuvem(`este link foi criado com a conta ${c.conta}. Troque de conta para mexer nele`, 403);
}

/** Muda ou apaga o que já está no link. Devolve null quando o link não existe mais. */
async function noLink(id, metodo, json) {
  const c = (await db.lerReuniao(id))?.compartilhada;
  if (!c) return null;
  return comSessao(async (s) => {
    exigirMesmaConta(c, s);
    return pedir(`/envios/${c.id}`, { codigo: s.codigo, metodo, json }).catch((e) => {
      if (e?.status === 404) return null; // já foi desligado, pela página do link por exemplo
      throw e;
    });
  });
}

const esquecerLink = (id) => db.atualizarReuniao(id, ({ compartilhada: _, ...x }) => x);

/** O link pode ter sido mudado ou desligado pela página dele: atualiza o que está guardado aqui, sem abrir login. */
export async function conferirLink(id) {
  const c = (await db.lerReuniao(id))?.compartilhada;
  const s = c && (await lerSessao());
  if (!s || s.email !== c.conta) return;
  try {
    const { acesso } = await pedir(`/envios/${c.id}`, { codigo: s.codigo, sinal: AbortSignal.timeout(6000) });
    if (acesso !== c.acesso) await db.atualizarReuniao(id, (x) => (x.compartilhada ? { ...x, compartilhada: { ...x.compartilhada, acesso } } : x));
  } catch (e) {
    if (e?.status === 404) await esquecerLink(id);
  }
}

/** Devolve false se o link não existe mais. */
export async function mudarAcesso(id, acesso) {
  const res = await noLink(id, 'PATCH', { acesso });
  await (res ? db.atualizarReuniao(id, (x) => (x.compartilhada ? { ...x, compartilhada: { ...x.compartilhada, acesso } } : x)) : esquecerLink(id));
  return Boolean(res);
}

export async function desligarLink(id) {
  await noLink(id, 'DELETE');
  await esquecerLink(id);
}
