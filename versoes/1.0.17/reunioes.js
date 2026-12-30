/*
 * Tela "Minhas reuniões": lista as gravações deste computador, toca o vídeo
 * ou o áudio, mostra a transcrição sincronizada e exporta.
 * Tudo é lido do banco local da extensão (lib/db.js). O que sai do computador:
 *  - a transcrição e o resumo, para a nuvem da iBPO, com a conta da pessoa aberta (lib/na-nuvem.js);
 *  - a reunião que ela compartilhar por link, com o vídeo leve (lib/nuvem.js);
 *  - o áudio, para o Google, se ela puser a chave do Gemini nos Ajustes (lib/transcricao-audio.js).
 */
import './lib/comum.js';
import { automaticoAtivo, textoDoAutomatico } from './lib/automatico.js';
import * as copias from './lib/copias.js';
import * as db from './lib/db.js';
import { atualizacaoConfigurada } from './lib/atualizacao.js';
import { esperandoConta, restoDaApagada, situacaoNaNuvem } from './lib/na-nuvem.js';
import * as nuvem from './lib/nuvem.js';
import { resumoEmBlocos, resumoEmTexto } from './lib/resumo.js';
import { conferirChave, custoEstimado } from './lib/transcricao-audio.js';
import { resumirReuniao, transcreverReuniao } from './lib/transcrever-reuniao.js';
import { converterParaLeve, conferirArquivo, pedacosDoArquivo, pedacosDosBlobs } from './lib/versao-leve.js';
import { medidasDoVideo } from './lib/webm.js';

const C = globalThis.GravadorComum;
const $ = (seletor) => document.querySelector(seletor);
const params = new URLSearchParams(location.search);

const estado = {
  reunioes: [],
  id: null,
  falas: [],
  busca: '',
  filtros: { periodo: '', de: '', ate: '', pessoa: '' },
  buscaNaReuniao: '',
  textos: null, // Map reuniaoId → texto das falas, para a busca geral
  urlMidia: null,
  midia: null,
  midiaDe: null,
  ui: null,
  itensDeFala: [],
  ultimaRolagemManual: 0,
  config: { ...C.CONFIG_PADRAO },
  temChave: false, // chave do Gemini nos Ajustes
  conta: '', // e-mail de quem entrou na conta da iBPO
  noCrm: false, // a pessoa atende leads no CRM
  medidas: new Map(), // "reunião/parte" → { largura, altura } do vídeo guardado
};

// ------------------------------------------------------------ ícones

const SVG = 'http://www.w3.org/2000/svg';
const ICONES = {
  texto: 'M3 18h12v-2H3zM3 6v2h18V6zm0 7h18v-2H3z',
  video: 'M17 10.5V7a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11z',
  lead: 'M20 6h-4V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm-10-2h4v2h-4zm10 15H4V8h16z',
  mic: 'M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11z',
  data: 'M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 16H5V10h14zM5 8V6h14v2z',
  relogio: 'M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z',
  disco: 'M20 6h-8l-2-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm0 12H4V8h16z',
  pessoas: 'M16 11a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm-8 0a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5C15 14.17 10.33 13 8 13zm8 0c-.29 0-.62.02-.97.05A4.22 4.22 0 0 1 17 16.5V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z',
  copiar: 'M16 1H4a2 2 0 0 0-2 2v14h2V3h12zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11z',
  ia: 'M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25z',
  baixar: 'M19 9h-4V3H9v6H5l7 7zM5 18v2h14v-2z',
  pasta: 'M20 6h-8l-2-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm-1 8h-3v3h-2v-3h-3v-2h3V9h2v3h3z',
  mais: 'M12 8a2 2 0 1 0-2-2 2 2 0 0 0 2 2zm0 2a2 2 0 1 0 2 2 2 2 0 0 0-2-2zm0 6a2 2 0 1 0 2 2 2 2 0 0 0-2-2z',
  alerta: 'M1 21h22L12 2zm12-3h-2v-2h2zm0-4h-2v-4h2z',
  certo: 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z',
  dica: 'M9 21a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-1H9zm3-19a7 7 0 0 0-4 12.74V17a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-2.26A7 7 0 0 0 12 2z',
  link: 'M3.9 12A3.1 3.1 0 0 1 7 8.9h4V7H7a5 5 0 0 0 0 10h4v-1.9H7A3.1 3.1 0 0 1 3.9 12zM8 13h8v-2H8zm9-6h-4v1.9h4a3.1 3.1 0 0 1 0 6.2h-4V17h4a5 5 0 0 0 0-10z',
  importar: 'M9 16h6v-6h4l-7-7-7 7h4zm-4 2h14v2H5z',
  nuvem: 'M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM19 18H6c-2.21 0-4-1.79-4-4s1.79-4 4-4h.71C7.37 7.69 9.48 6 12 6c3.04 0 5.5 2.46 5.5 5.5v.5H19c1.66 0 3 1.34 3 3s-1.34 3-3 3z',
  ver: 'M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm0-8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  naoVer: 'M12 7c2.76 0 5 2.24 5 5 0 .65-.13 1.26-.36 1.83l2.92 2.92c1.51-1.26 2.7-2.89 3.43-4.75-1.73-4.39-6-7.5-11-7.5-1.4 0-2.74.25-3.98.7l2.16 2.16C10.74 7.13 11.35 7 12 7zM2 4.27l2.28 2.28.46.46C3.08 8.3 1.78 10.02 1 12c1.73 4.39 6 7.5 11 7.5 1.55 0 3.03-.3 4.38-.84l.42.42L19.73 22 21 20.73 3.27 3zM7.53 9.8l1.55 1.55c-.05.21-.08.43-.08.65 0 1.66 1.34 3 3 3 .22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53-2.76 0-5-2.24-5-5 0-.79.2-1.53.53-2.2zm4.31-.78 3.15 3.15.02-.16c0-1.66-1.34-3-3-3z',
};

function icone(nome) {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', ICONES[nome]);
  s.appendChild(p);
  return s;
}

function el(tag, props = {}, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === false || v == null) continue;
    if (k === 'class') e.className = v;
    else if (k === 'texto') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const f of filhos.flat()) if (f != null && f !== false) e.append(f);
  return e;
}

// ----------------------------------------------------- avisos e diálogos

let timerDoAviso = null;
function aviso(texto, ms = 4000) {
  const a = $('#aviso');
  a.textContent = texto;
  a.hidden = false;
  clearTimeout(timerDoAviso);
  timerDoAviso = setTimeout(() => (a.hidden = true), ms);
}

function confirmar(titulo, texto, rotuloSim, { perigo = true } = {}) {
  const d = $('#confirmar');
  $('#confirmar-titulo').textContent = titulo;
  $('#confirmar-texto').textContent = texto;
  $('#confirmar-sim').textContent = rotuloSim;
  $('#confirmar-sim').className = `botao ${perigo ? 'botao-perigo' : 'botao-primario'}`;
  d.returnValue = '';
  d.showModal();
  return new Promise((ok) => d.addEventListener('close', () => ok(d.returnValue === 'sim'), { once: true }));
}

async function copiar(texto, mensagem) {
  try {
    await navigator.clipboard.writeText(texto);
    aviso(mensagem);
  } catch {
    aviso('Não consegui copiar. Tente de novo com a janela em foco.');
  }
}

// --------------------------------------------------------- reuniões

// Reuniões sem nome do evento aparecem com o nome de quem estava (ou a hora), não com o código da sala.
async function lerReunioes() {
  const reunioes = await db.listarReunioes();
  return reunioes.map((r) => ({ ...r, titulo: C.tituloParaMostrar(r, estado.config.seuNome) }));
}

// ------------------------------------------------------------ busca

// Minúsculas e sem acento, com o MESMO tamanho do texto original
// (para marcar o trecho certo).
function paraBusca(texto) {
  let out = '';
  for (const ch of String(texto || '')) {
    let n = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (n.length !== ch.length) n = ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch;
    out += n;
  }
  return out;
}

function termos(busca) {
  return paraBusca(busca).split(/\s+/).filter(Boolean);
}

function marcar(texto, busca) {
  const frag = document.createDocumentFragment();
  const t = String(texto || '');
  const norm = paraBusca(t);
  const faixas = [];
  for (const termo of termos(busca)) {
    let i = norm.indexOf(termo);
    while (i >= 0) {
      faixas.push([i, i + termo.length]);
      i = norm.indexOf(termo, i + termo.length);
    }
  }
  faixas.sort((a, b) => a[0] - b[0]);
  let pos = 0;
  for (const [ini, fim] of faixas) {
    if (ini < pos) continue;
    frag.append(t.slice(pos, ini), el('mark', { texto: t.slice(ini, fim) }));
    pos = fim;
  }
  frag.append(t.slice(pos));
  return frag;
}

async function garantirTextos() {
  if (estado.textos) return;
  const m = new Map();
  for (const f of await db.lerTodasAsFalas()) {
    m.set(f.reuniaoId, `${m.get(f.reuniaoId) || ''} ${f.quem}: ${f.texto}`);
  }
  estado.textos = m;
}

function textoDaBusca(r) {
  return [r.titulo, r.lead?.nome || '', (r.participantes || []).join(' '), estado.textos?.get(r.id) || ''].join(' ');
}

function trechoDaBusca(r) {
  const texto = estado.textos?.get(r.id) || '';
  const [primeiro] = termos(estado.busca);
  if (!texto || !primeiro) return '';
  const i = paraBusca(texto).indexOf(primeiro);
  if (i < 0) return '';
  const ini = Math.max(0, i - 50);
  return `${ini ? '…' : ''}${texto.slice(ini, i + 110).trim()}…`;
}

// ------------------------------------------------------------ lista

function nomeDoGrupo(ms) {
  const d = new Date(ms);
  const hoje = new Date();
  const dia = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((dia(hoje) - dia(d)) / 86400000);
  if (diff === 0) return 'Hoje';
  if (diff === 1) return 'Ontem';
  return d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() !== hoje.getFullYear() ? { year: 'numeric' } : {}) });
}

const INCOMPLETA = new Set(['aba-fechada', 'interrompida', 'erro']);
// A que tem só o texto não fica pela metade: fechar a aba é um jeito normal de sair, e ela vai até ali.
const ficouIncompleta = (r) => r.modo !== 'texto' && INCOMPLETA.has(r.motivoDoFim);
const iconeDoModo = (r) => icone(r.modo === 'texto' ? 'texto' : r.modo === 'audio' ? 'mic' : 'video');

function itemDaLista(r) {
  let chip = null;
  if (r.status === 'gravando') chip = el('span', { class: 'chip chip-gravando', texto: r.modo === 'texto' ? 'Transcrevendo' : 'Gravando' });
  else if (ficouIncompleta(r)) chip = el('span', { class: 'chip chip-alerta', texto: 'Incompleta' });
  const partes = [new Date(r.inicio).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })];
  if (r.status === 'pronta' && r.duracaoMs) partes.push(C.formatarDuracao(r.duracaoMs));
  const n = (r.participantes || []).length;
  if (n) partes.push(`${n} ${n === 1 ? 'pessoa' : 'pessoas'}`);
  const item = el(
    'button',
    { class: 'item', 'aria-current': String(r.id === estado.id), onclick: () => selecionar(r.id) },
    el('div', { class: 'item-topo' }, el('span', { class: 'item-titulo', texto: r.titulo, title: r.titulo }), chip),
    el('div', { class: 'item-meta' }, iconeDoModo(r), partes.join(' · ')),
    r.lead && el('div', { class: 'item-lead', title: 'Lead no CRM' }, icone('lead'), el('span', { texto: r.lead.nome })),
  );
  if (estado.busca) {
    const trecho = trechoDaBusca(r);
    if (trecho) item.append(el('div', { class: 'item-trecho' }, marcar(trecho, estado.busca)));
  }
  return item;
}

// ----------------------------------------------------------- filtros

function filtrosAtivos() {
  const f = estado.filtros;
  return Boolean(f.pessoa || (f.periodo && (f.periodo !== 'datas' || f.de || f.ate)));
}

function preencherPessoas() {
  const select = $('#filtro-pessoa');
  const pessoas = C.pessoasDasReunioes(estado.reunioes, estado.config.seuNome);
  const escolhida = estado.filtros.pessoa;
  if (escolhida && !pessoas.includes(escolhida)) pessoas.unshift(escolhida);
  const atuais = [...select.options].slice(1).map((o) => o.value);
  if (atuais.join('\n') !== pessoas.join('\n')) {
    select.replaceChildren(el('option', { value: '', texto: 'Todas as pessoas' }), ...pessoas.map((p) => el('option', { value: p, texto: p })));
  }
  select.value = escolhida;
  select.disabled = !pessoas.length;
  select.title = pessoas.length ? 'Só as reuniões com esta pessoa' : 'As pessoas aparecem aqui quando a transcrição traz os nomes';
}

function mostrarFiltros(total, achadas) {
  const f = estado.filtros;
  $('#filtro-periodo').classList.toggle('ativo', Boolean(f.periodo));
  $('#filtro-pessoa').classList.toggle('ativo', Boolean(f.pessoa));
  $('#filtro-datas').hidden = f.periodo !== 'datas';
  const algo = filtrosAtivos() || Boolean(estado.busca);
  $('#filtros-resumo').hidden = !algo || !total;
  $('#filtros-contagem').textContent = `${achadas} de ${total} ${total === 1 ? 'reunião' : 'reuniões'}`;
  $('#limpar-filtros').hidden = !filtrosAtivos();
}

function limparFiltros() {
  estado.filtros = { periodo: '', de: '', ate: '', pessoa: '' };
  $('#filtro-periodo').value = '';
  $('#filtro-de').value = '';
  $('#filtro-ate').value = '';
  renderLista();
}

function renderLista() {
  if (vendoLinks()) renderLinks(); // a busca de cima vale para as duas abas
  const lista = $('#lista');
  lista.replaceChildren();
  preencherPessoas();
  if (!estado.reunioes.length) {
    mostrarFiltros(0, 0);
    lista.append(
      el('div', { class: 'lista-vazia', texto: 'Nenhuma reunião gravada ainda.' }),
      el(
        'div',
        { class: 'lista-vazia-importar' },
        el('span', { texto: 'Reinstalou o gravador? As reuniões salvas em Downloads › Reuniões iBPO voltam para cá.' }),
        el('button', { class: 'botao', type: 'button', onclick: () => importar() }, icone('importar'), 'Importar reuniões'),
      ),
    );
    return;
  }
  const noPeriodo = C.filtrarReunioes(estado.reunioes, estado.filtros);
  const filtradas = estado.busca ? noPeriodo.filter((r) => C.casaBusca(textoDaBusca(r), estado.busca)) : noPeriodo;
  mostrarFiltros(estado.reunioes.length, filtradas.length);
  if (!filtradas.length) {
    const texto = estado.busca ? `Nada encontrado para “${estado.busca}”${filtrosAtivos() ? ' com esses filtros' : ''}.` : 'Nenhuma reunião com esses filtros.';
    lista.append(el('div', { class: 'lista-vazia', texto }));
    if (filtrosAtivos()) lista.append(el('button', { class: 'botao lista-limpar', type: 'button', onclick: limparFiltros }, 'Limpar filtros'));
    return;
  }
  let grupo = '';
  for (const r of filtradas) {
    const g = nomeDoGrupo(r.inicio);
    if (g !== grupo) {
      lista.append(el('div', { class: 'grupo', texto: g }));
      grupo = g;
    }
    lista.append(itemDaLista(r));
  }
}

// ------------------------------------------------------------ links

const vendoLinks = () => !$('#links').hidden;
let links = null; // o que o servidor respondeu por último

function trocarAba(paraLinks) {
  $('#aba-gravadas').setAttribute('aria-pressed', String(!paraLinks));
  $('#aba-links').setAttribute('aria-pressed', String(paraLinks));
  $('#coluna-lista').classList.toggle('vendo-links', paraLinks);
  $('#links').hidden = !paraLinks;
  if (paraLinks) buscarLinks();
}

/** Pede a lista ao servidor. Enquanto não chega, fica na tela a de antes. */
async function buscarLinks() {
  const recado = (texto, rotulo, acao) =>
    $('#links').replaceChildren(el('div', { class: 'lista-vazia-importar' }, el('span', { texto }), rotulo && el('button', { class: 'botao', type: 'button', onclick: acao }, rotulo)));
  if (!links) recado('Buscando os seus links…');
  try {
    links = await nuvem.meusLinks();
    renderLinks();
  } catch (e) {
    links = null;
    if (e?.status === 401) recado('Entre com a sua conta da iBPO para ver os links que você compartilhou e os que mandaram para você.', 'Entrar', () => pedirConta(() => ($('#compartilhar').close(), buscarLinks())));
    else recado(`Não consegui buscar os links: ${e?.message || e}.`, 'Tentar de novo', buscarLinks);
  }
}

function itemDeLink(r) {
  const quando = r.inicio ? new Date(r.inicio).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '';
  const detalhe = r.dono ? `por ${r.dono}` : !r.pronta ? 'envio não terminou' : r.acesso === 'link' ? 'qualquer pessoa com o link' : 'só quem é da iBPO';
  return el(
    'div',
    { class: 'item-de-link' },
    el('a', { class: 'item', href: r.link, target: '_blank', rel: 'noopener' }, el('div', { class: 'item-topo' }, el('span', { class: 'item-titulo', texto: r.titulo, title: r.titulo })), el('div', { class: 'item-meta' }, icone('link'), [quando, detalhe].filter(Boolean).join(' · '))),
    el('button', { class: 'botao-icone', type: 'button', title: 'Copiar o link', 'aria-label': `Copiar o link de ${r.titulo}`, onclick: () => copiar(r.link, 'Link copiado.') }, icone('copiar')),
  );
}

function renderLinks() {
  if (!links) return;
  const grupo = (titulo, todos, vazio) => {
    const achados = estado.busca ? todos.filter((r) => C.casaBusca(`${r.titulo} ${r.dono || ''}`, estado.busca)) : todos;
    return [el('div', { class: 'grupo', texto: `${titulo} (${achados.length})` }), ...(achados.length ? achados.map(itemDeLink) : [el('p', { class: 'links-vazio', texto: todos.length ? 'Nada com essa busca.' : vazio })])];
  };
  $('#links').replaceChildren(
    ...grupo('Compartilhadas comigo', links.comigo, 'Quando alguém mandar o link de uma reunião, abra uma vez e ela fica guardada aqui.'),
    ...grupo('Que eu compartilhei', links.minhas, 'Abra uma reunião e clique em Compartilhar para criar um link.'),
  );
}

// ---------------------------------------------------------- detalhe

function liberarMidia() {
  if (estado.midia) estado.midia.pause();
  if (estado.urlMidia) URL.revokeObjectURL(estado.urlMidia);
  estado.urlMidia = null;
  estado.midia = null;
  estado.midiaDe = null;
}

function renderBoasVindas() {
  liberarMidia();
  estado.ui = null;
  $('#detalhe').replaceChildren(
    el(
      'div',
      { class: 'det-esquerda' },
      el(
        'div',
        { class: 'boas-vindas' },
        el('h2', { texto: 'Grave e transcreva suas reuniões do Meet' }),
        el('p', { texto: 'O vídeo e a transcrição ficam salvos neste computador, com uma cópia em Downloads › Reuniões iBPO.' }),
        nuvem.SERVIDOR && el('p', { texto: 'Com a sua conta da iBPO aberta, a transcrição e o resumo também vão para a nuvem, para o Claude achar a reunião depois. Reunião de um lead do CRM aparece na ficha dele; as outras, só você e a Matriz veem. O vídeo não vai, e dá para não enviar uma reunião.' }),
        nuvem.SERVIDOR && !estado.conta && el('p', {}, el('button', { type: 'button', class: 'botao', onclick: entrarNaConta }, icone('nuvem'), 'Entrar na conta da iBPO')),
        el(
          'ol',
          { class: 'passos' },
          el('li', {}, el('div', {}, el('strong', { texto: 'Entre numa reunião do Google Meet' }), el('span', { texto: 'A transcrição começa sozinha, e um aviso no alto da tela mostra o que está sendo guardado. O botão da iBPO fica no canto de baixo, à esquerda (dá para arrastar).' }))),
          el(
            'li',
            {},
            el(
              'div',
              {},
              el('strong', {}, 'Para ter o vídeo, clique em ', el('span', { class: 'botao-gravar-exemplo', texto: 'Gravar' })),
              el('span', { texto: 'O Chrome pergunta se pode compartilhar esta guia: deixe ligado “Compartilhar áudio da guia” e clique em Compartilhar. As legendas do Meet são ligadas sozinhas, porque a transcrição sai delas.' }),
            ),
          ),
          el('li', {}, el('div', {}, el('strong', { texto: 'Saia da reunião quando terminar' }), el('span', { texto: 'A gravação para sozinha e aparece aqui, com a transcrição, quem falou e em que minuto.' }))),
        ),
        el(
          'div',
          { class: 'dica' },
          icone('dica'),
          el('span', { texto: 'Avise os participantes que a reunião está sendo gravada ou transcrita. O botão “Avisar no chat” escreve esse aviso no Meet para você (dá para deixar automático nos Ajustes). Reunião particular? Clique em “Não transcrever” no aviso do alto da tela.' }),
        ),
      ),
    ),
  );
}

function montarDetalhe(r) {
  const ui = {};
  ui.titulo = el('input', { class: 'det-titulo', value: r.titulo, 'aria-label': 'Título da reunião', maxlength: 120 });
  ui.titulo.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') ui.titulo.blur();
    if (e.key === 'Escape') {
      ui.titulo.value = atual()?.titulo || '';
      ui.titulo.blur();
    }
  });
  ui.titulo.addEventListener('change', () => renomear(ui.titulo.value));
  ui.meta = el('div', { class: 'det-meta' });
  ui.pessoas = el('div', { class: 'pessoas' });
  ui.faixas = el('div');
  ui.midia = el('div', { class: 'midia' });
  ui.acoes = el('div', { class: 'acoes' });
  ui.nuvem = el('div');
  ui.arquivo = el('div');
  ui.resumo = el('section', { class: 'resumo', 'aria-label': 'Resumo da reunião', hidden: true });
  ui.contagem = el('span');
  ui.buscaNaReuniao = el('input', { type: 'search', placeholder: 'Buscar nesta reunião', 'aria-label': 'Buscar nesta reunião' });
  ui.buscaNaReuniao.addEventListener('input', () => {
    estado.buscaNaReuniao = ui.buscaNaReuniao.value.trim();
    renderFalas();
  });
  ui.seguir = el('input', { type: 'checkbox', checked: true });
  ui.falas = el('ol', { class: 'falas' });
  for (const ev of ['wheel', 'touchmove', 'keydown']) ui.falas.addEventListener(ev, () => (estado.ultimaRolagemManual = Date.now()), { passive: true });

  $('#detalhe').replaceChildren(
    el('header', { class: 'det-cabecalho' }, ui.titulo, ui.meta, ui.pessoas),
    el(
      'div',
      { class: 'det-corpo' },
      el('div', { class: 'det-esquerda' }, ui.faixas, ui.midia, ui.acoes, ui.nuvem, ui.arquivo, ui.resumo),
      el(
        'section',
        { class: 'transcricao', 'aria-label': 'Transcrição' },
        el(
          'div',
          { class: 'transcricao-topo' },
          el('h2', { class: 'transcricao-titulo' }, 'Transcrição', ui.contagem),
          el('div', { class: 'transcricao-ferramentas' }, ui.buscaNaReuniao, el('label', { class: 'seguir', title: 'Rolar a transcrição junto com o vídeo' }, ui.seguir, 'Acompanhar')),
        ),
        ui.falas,
      ),
    ),
  );
  estado.ui = ui;
}

const atual = () => estado.reunioes.find((x) => x.id === estado.id) || null;

function preencherCabecalho(r) {
  const ui = estado.ui;
  if (document.activeElement !== ui.titulo) ui.titulo.value = r.titulo;
  const meta = [el('span', {}, icone('data'), C.formatarData(r.inicio))];
  if (r.status === 'gravando') meta.push(el('span', { class: 'chip chip-gravando', texto: r.modo === 'texto' ? 'Transcrevendo agora' : 'Gravando agora' }));
  else meta.push(el('span', {}, icone('relogio'), C.formatarDuracao(r.duracaoMs)));
  const guardado = C.tamanhoGuardado(r);
  if (guardado) meta.push(el('span', { title: 'Espaço que esta reunião ocupa na extensão' }, icone('disco'), C.formatarTamanho(guardado)));
  if (r.soLeve) {
    meta.push(
      el(
        'span',
        { class: 'chip chip-leve', title: `Depois de ${C.DIAS_COM_VIDEO_COMPLETO} dias fica aqui só a versão leve (540p, 3 quadros por segundo). A cópia em Downloads não muda.` },
        icone('video'),
        'Versão leve',
      ),
    );
  } else {
    meta.push(el('span', {}, iconeDoModo(r), { texto: 'Só transcrição', audio: 'Só áudio' }[r.modo] || 'Vídeo e áudio'));
  }
  // O vídeo começou depois da transcrição: sem isto, os tempos das falas não bateriam com os do vídeo.
  if (r.videoDesdeMs >= 1000 && !r.semMidia) meta.push(el('span', { title: 'A transcrição começou sozinha, antes de alguém clicar em Gravar' }, `Vídeo a partir de ${C.formatarTempo(r.videoDesdeMs)}`));
  const comLead = leadDaReuniao(r);
  if (comLead) meta.push(comLead);
  ui.meta.replaceChildren(...meta);
  ui.pessoas.replaceChildren(
    ...(r.participantes || []).map((p) => el('span', { class: `pessoa cor-${C.corDaPessoa(p)}` }, el('span', { class: 'avatar', texto: C.iniciais(p) }), p)),
  );
}

/** O lead do CRM, com o link da ficha. Para quem atende leads, também avisa quando a reunião não é de nenhum. */
function leadDaReuniao(r) {
  if (r.lead) return el('a', { class: 'lead', href: r.lead.link, target: '_blank', rel: 'noreferrer', title: 'Abrir a ficha do lead no CRM' }, icone('lead'), r.lead.nome);
  if (!estado.noCrm || !r.codigo) return null;
  return el('span', { title: `Nenhum compromisso do CRM tem o link desta reunião. Registre o compromisso com meet.google.com/${r.codigo} e ela aparece na ficha do lead.` }, icone('lead'), 'Sem lead no CRM');
}

function preencherFaixas(r) {
  const faixas = [];
  if (ficouIncompleta(r) && r.motivoDoFim !== 'erro') {
    faixas.push('A aba do Meet (ou o Chrome) foi fechada antes de parar a gravação: ela vai até onde chegou.');
  }
  if (r.motivoDoFim === 'erro') faixas.push('A gravação parou por um erro do navegador: ela vai até onde chegou.');
  if ((r.avisos || []).includes('sem-microfone')) faixas.push(`Gravada sem o seu microfone: a sua voz pode não estar no arquivo${r.transcricaoDe === 'audio' ? ', nem na transcrição pelo áudio' : ' (a transcrição das legendas tem todo mundo)'}.`);
  estado.ui.faixas.replaceChildren(...faixas.map((t) => el('div', { class: 'faixa' }, icone('alerta'), el('span', { texto: t }))));
}

function onda() {
  const caixa = el('div', { class: 'onda', 'aria-hidden': 'true' });
  for (let i = 0; i < 48; i++) {
    const h = 8 + Math.round(Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.6)) * 38);
    const barra = el('i');
    barra.style.height = `${h}px`;
    caixa.append(barra);
  }
  return caixa;
}

function avisoDeMidia(titulo, texto) {
  return el('div', { class: 'midia-aviso' }, el('strong', { texto: titulo }), texto);
}

async function carregarMidia(r) {
  liberarMidia();
  const caixa = estado.ui.midia;
  caixa.className = 'midia';
  if (r.status === 'gravando') {
    caixa.replaceChildren(
      r.modo === 'texto'
        ? avisoDeMidia('Transcrevendo, sem vídeo', 'Para gravar também o vídeo, clique em Gravar na aba do Meet. A transcrição ao lado já vai sendo preenchida.')
        : avisoDeMidia('Gravando agora', 'O vídeo aparece aqui quando a reunião terminar. A transcrição ao lado já vai sendo preenchida.'),
    );
    return;
  }
  if (r.semMidia) {
    caixa.replaceChildren(
      avisoDeMidia(
        r.modo === 'texto' ? 'Só a transcrição' : 'Sem vídeo nesta tela',
        r.modo === 'texto' ? 'O vídeo desta reunião não foi gravado: ninguém clicou em Gravar.' : r.arquivoNoPc ? 'O arquivo foi tirado daqui para liberar espaço; a cópia está em Downloads › Reuniões iBPO.' : 'Esta reunião ficou só com a transcrição.',
      ),
    );
    return;
  }
  caixa.replaceChildren(avisoDeMidia('Carregando…', ''));
  const blob = await arquivoParaTocar(r);
  if (estado.id !== r.id || !estado.ui) return;
  estado.midiaSoLeve = Boolean(r.soLeve);
  if (!blob) {
    caixa.replaceChildren(avisoDeMidia('Arquivo não encontrado', 'A gravação não chegou a guardar nenhum trecho.'));
    return;
  }
  estado.urlMidia = URL.createObjectURL(blob);
  const soAudio = r.modo === 'audio' || /^audio\//.test(r.mime || '');
  const m = el(soAudio ? 'audio' : 'video', { controls: true, preload: 'metadata', src: estado.urlMidia });
  if (soAudio) {
    caixa.classList.add('so-audio');
    caixa.replaceChildren(onda(), m);
  } else {
    caixa.replaceChildren(m);
  }
  // Arquivos antigos sem duração no cabeçalho: força o navegador a calcular.
  m.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(m.duration)) return;
    const volta = () => {
      m.removeEventListener('durationchange', volta);
      m.currentTime = 0;
    };
    m.addEventListener('durationchange', volta);
    m.currentTime = 1e101;
  });
  m.addEventListener('timeupdate', destacarFalaAtual);
  estado.midia = m;
  estado.midiaDe = r.id;
  renderFalas();
}

function botao(nomeIcone, texto, acao, desabilitado = false) {
  return el('button', { class: 'botao', type: 'button', onclick: acao, disabled: desabilitado }, icone(nomeIcone), texto);
}

function preencherAcoes(r) {
  const ui = estado.ui;
  const temFalas = estado.falas.length > 0;
  const pronta = r.status === 'pronta';
  const acoes = [pronta && baixarEmQualQualidade(r), botao('copiar', 'Copiar transcrição', () => copiar(C.transcricaoEmTexto(r, estado.falas), 'Transcrição copiada.'), !temFalas)];
  // Com a chave do Gemini o resumo aparece na própria tela; sem ela, a pessoa leva a transcrição para a I.A. dela.
  if (!r.resumo && estado.temChave) acoes.push(botao('ia', 'Resumir com a I.A.', () => resumirAgora(r), !temFalas || !pronta || automaticoAtivo(r)));
  if (!r.resumo && !estado.temChave) {
    acoes.push(botao('ia', 'Copiar para resumir na I.A.', () => copiar(C.pedidoDeResumo(r, estado.falas), 'Copiado com o pedido de resumo. Cole no ChatGPT, Claude ou Gemini.'), !temFalas));
  }
  if (nuvem.SERVIDOR && pronta) acoes.push(botao('link', r.compartilhada ? 'Compartilhada' : 'Compartilhar', () => abrirCompartilhar(r), !temFalas && !temMidia(r)));
  if (downloadPronto(r) != null) acoes.push(botao('pasta', 'Mostrar na pasta', () => mostrarNaPasta(r)));
  if (pronta) acoes.push(menuMais(r));
  // Uma cópia ou a nuvem andou enquanto a pessoa estava com um menu aberto: ele continua aberto.
  const abertos = [...ui.acoes.children].map((x) => x.open);
  ui.acoes.replaceChildren(...acoes.filter(Boolean));
  if (abertos.length === ui.acoes.children.length) abertos.forEach((aberto, i) => aberto && (ui.acoes.children[i].open = true));
  preencherNuvem(r);
  preencherCopias(r);
  preencherResumo(r);
}

// O tamanho da imagem de cada vídeo guardado, lido do começo do arquivo.
async function medirVideos(r) {
  if (r.status !== 'pronta' || r.modo === 'audio') return;
  for (const parte of ['completo', 'leve']) {
    const chave = `${r.id}/${parte}`;
    if (estado.medidas.has(chave) || !copias.temFonte(r, parte)) continue;
    const medidas = await db.primeiroPedaco(r.id, { leve: parte === 'leve' }).then(medidasDoVideo).catch(() => null);
    if (medidas) estado.medidas.set(chave, medidas);
  }
}

/** Um botão só de baixar. Com mais de um vídeo guardado, ele abre as qualidades. */
function baixarEmQualQualidade(r) {
  const audio = r.modo === 'audio';
  const opcoes = ['completo', 'leve']
    .filter((parte) => copias.temFonte(r, parte))
    .map((parte) => {
      const m = estado.medidas.get(`${r.id}/${parte}`);
      return {
        parte,
        qualidade: m ? C.nomeDaQualidade(m.largura, m.altura) : '',
        imagem: m ? `${m.largura} × ${m.altura} · ` : '',
        tamanho: C.formatarTamanho(parte === 'leve' ? r.tamanhoLeve : r.tamanho),
        copiando: copias.copiaAtiva(r, parte),
      };
    });
  if (!opcoes.length) return null;
  if (audio || opcoes.length === 1) {
    const [o] = opcoes;
    const b = botao('baixar', audio ? `Baixar áudio (${o.tamanho})` : `Baixar vídeo (${[o.qualidade, o.tamanho].filter(Boolean).join(', ')})`, () => baixarVideo(r, o.parte), o.copiando);
    if (r.soLeve && !audio) b.title = `Depois de ${C.DIAS_COM_VIDEO_COMPLETO} dias fica guardada só a versão leve. O vídeo original, se foi salvo, está em Downloads › Reuniões iBPO.`;
    return b;
  }
  const detalhes = el('details', { class: 'mais' });
  const textos = { completo: ['original', 'a melhor imagem'], leve: ['leve', 'arquivo pequeno, com o mesmo áudio'] };
  const itens = opcoes.map((o) =>
    el(
      'button',
      { type: 'button', disabled: o.copiando, onclick: () => ((detalhes.open = false), baixarVideo(r, o.parte)) },
      o.qualidade ? `${o.qualidade}, ${textos[o.parte][0]} (${o.tamanho})` : `Vídeo ${textos[o.parte][0]} (${o.tamanho})`,
      el('small', { texto: o.copiando ? 'Já está sendo salvo em Downloads.' : `${o.imagem}${textos[o.parte][1]}.` }),
    ),
  );
  detalhes.append(el('summary', { class: 'botao', title: 'Escolher a qualidade' }, icone('baixar'), 'Baixar vídeo'), el('div', { class: 'menu' }, itens));
  detalhes.addEventListener('toggle', () => detalhes.open && posicionarMenu(detalhes));
  return detalhes;
}

function preencherResumo(r) {
  const caixa = estado.ui.resumo;
  const a = r.automatico;
  const andando = automaticoAtivo(r);
  caixa.hidden = !(r.resumo || andando || a?.estado === 'falhou');
  if (caixa.hidden) return caixa.replaceChildren();
  const topo = el('div', { class: 'resumo-topo' }, el('h2', {}, icone('ia'), 'Resumo'));
  if (r.resumo) topo.append(el('button', { type: 'button', class: 'link', onclick: () => copiar(resumoEmTexto(r, r.resumo), 'Resumo copiado.') }, 'Copiar resumo'));
  const situacao = [];
  if (andando || (a?.estado === 'falhou' && !r.resumo)) {
    situacao.push(
      el(
        'div',
        { class: `resumo-situacao ${a.estado}` },
        a.estado === 'fazendo' ? el('span', { class: 'giro', 'aria-hidden': 'true' }) : icone(a.estado === 'falhou' || a.tentativas ? 'alerta' : 'relogio'),
        el('span', { texto: textoDoAutomatico(a) }),
        a.estado !== 'fazendo' && (a.tentativas || a.estado === 'falhou') && el('button', { type: 'button', class: 'link', onclick: () => tentarResumoDeNovo(r) }, a.chave ? 'Ver a chave' : 'Tentar de novo'),
      ),
    );
    if (andando) situacao.push(el('p', { class: 'resumo-dica', texto: 'O áudio desta reunião vai para o Google, com a sua chave. Pode sair desta tela. Para desligar, abra os Ajustes.' }));
  }
  const blocos = resumoEmBlocos(r.resumo).map((b) => el('div', { class: 'resumo-bloco' }, el('h3', { texto: b.titulo }), b.texto ? el('p', { texto: b.texto }) : el('ul', {}, b.itens.map((i) => el('li', { texto: i })))));
  if (blocos.length) blocos.push(el('p', { class: 'resumo-dica', texto: 'Feito pela I.A. a partir da transcrição. Confira nomes, valores e prazos.' }));
  caixa.replaceChildren(topo, ...situacao, ...blocos);
}

async function tentarResumoDeNovo(r) {
  if (r.automatico?.chave) return abrirAjustes({ avisoDaChave: `${textoDoAutomatico(r.automatico)} Confira a chave, salve e use “Resumir com a I.A.”.` });
  await chrome.runtime.sendMessage({ tipo: 'pedir-automatico', id: r.id }).catch(() => {});
  await recarregar();
}

function menuMais(r) {
  const detalhes = el('details', { class: 'mais' });
  const fechar = () => (detalhes.open = false);
  const itens = [];
  if (podeTranscrever(r)) {
    itens.push(
      el(
        'button',
        { type: 'button', onclick: () => (fechar(), transcrever(r)) },
        r.transcricaoDe === 'audio' ? 'Transcrever pelo áudio de novo' : 'Transcrever pelo áudio',
        el('small', { texto: 'Ouve a gravação com o Gemini, sem depender das legendas do Meet, e refaz o resumo. Usa a chave dos Ajustes.' }),
      ),
    );
  }
  if (r.resumo && estado.temChave && estado.falas.length && !automaticoAtivo(r)) {
    itens.push(el('button', { type: 'button', onclick: () => (fechar(), resumirAgora(r)) }, 'Refazer o resumo', el('small', { texto: 'Resume de novo a transcrição que está na tela. O resumo de agora sai.' })));
  }
  if (r.transcricaoDe === 'audio' && r.temFalasDasLegendas) {
    itens.push(
      el(
        'button',
        { type: 'button', onclick: () => (fechar(), voltarParaAsLegendas(r)) },
        'Voltar para a transcrição das legendas',
        el('small', { texto: 'Traz de volta o que foi lido das legendas do Meet. A do áudio sai.' }),
      ),
    );
  }
  if (C.precisaDaLeve(r)) {
    itens.push(
      el(
        'button',
        { type: 'button', onclick: () => (fechar(), gerarLeve([r.id])) },
        'Gerar versão leve',
        el('small', {
          texto: `Gravada antes da versão leve: cria aqui no computador a cópia em 540p (cerca de 20 vezes menor). ${C.DIAS_COM_VIDEO_COMPLETO} dias depois da reunião, fica só ela.`,
        }),
      ),
    );
  }
  if (!r.semMidia && !r.soLeve && r.tamanhoLeve > 0) {
    itens.push(
      el(
        'button',
        { type: 'button', onclick: () => (fechar(), deixarSoALeve(r)) },
        'Deixar só a versão leve',
        el('small', {
          texto: `Troca o vídeo desta tela pela versão leve (${C.formatarTamanho(r.tamanhoLeve)}, 540p). Acontece sozinho ${C.DIAS_COM_VIDEO_COMPLETO} dias depois da reunião.`,
        }),
      ),
    );
  }
  if (!r.semMidia) {
    itens.push(
      el(
        'button',
        { type: 'button', onclick: () => (fechar(), liberarEspaco(r)) },
        'Liberar espaço',
        el('small', { texto: `Apaga o ${r.modo === 'audio' ? 'áudio' : 'vídeo'} desta tela e mantém a transcrição.` }),
      ),
    );
  }
  itens.push(
    el(
      'button',
      { type: 'button', class: 'perigo', onclick: () => (fechar(), apagar(r)) },
      'Apagar reunião',
      el('small', { texto: 'Some desta lista, com a transcrição. Os arquivos em Downloads continuam.' }),
    ),
  );
  detalhes.append(el('summary', { class: 'botao', title: 'Mais opções' }, icone('mais'), 'Mais'), el('div', { class: 'menu' }, itens));
  detalhes.addEventListener('toggle', () => detalhes.open && posicionarMenu(detalhes));
  return detalhes;
}

// O menu abre preso à janela (position: fixed), embaixo do botão se couber, senão em cima; se
// não couber de jeito nenhum (tela baixa), ocupa a altura que há e rola. Assim nenhum painel com
// rolagem corta "Liberar espaço" ou "Apagar reunião", como acontecia com o "Mais" perto da borda.
function posicionarMenu(detalhes) {
  const menu = detalhes.querySelector('.menu');
  if (!menu) return;
  const margem = 8;
  menu.classList.add('solto');
  Object.assign(menu.style, { left: '0px', top: '0px', maxHeight: '' });
  const botao = detalhes.querySelector('summary').getBoundingClientRect();
  const { width } = menu.getBoundingClientRect();
  let { height } = menu.getBoundingClientRect();
  let left = botao.left;
  if (left + width > innerWidth - margem) left = botao.right - width;
  left = Math.max(margem, Math.min(left, innerWidth - margem - width));
  let top;
  if (botao.bottom + 6 + height <= innerHeight - margem) top = botao.bottom + 6;
  else if (botao.top - 6 - height >= margem) top = botao.top - 6 - height;
  else {
    height = Math.min(height, innerHeight - 2 * margem);
    menu.style.maxHeight = `${height}px`;
    top = Math.max(margem, Math.min(botao.bottom + 6, innerHeight - margem - height));
  }
  Object.assign(menu.style, { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` });
}

// Preso à janela, o menu não acompanha a rolagem: fecha ao rolar ou mudar o tamanho da tela.
function fecharMenus(e) {
  for (const d of document.querySelectorAll('details.mais[open]')) if (!e || !d.contains(e.target)) d.open = false;
}
document.addEventListener('scroll', fecharMenus, true);
window.addEventListener('resize', () => fecharMenus());

function falaAtualIndice(ms) {
  const itens = estado.itensDeFala;
  let ini = 0;
  let fim = itens.length - 1;
  let achado = -1;
  while (ini <= fim) {
    const meio = (ini + fim) >> 1;
    if (itens[meio].ms <= ms) {
      achado = meio;
      ini = meio + 1;
    } else fim = meio - 1;
  }
  return achado;
}

let falaDestacada = null;
function destacarFalaAtual() {
  const m = estado.midia;
  if (!m || !Number.isFinite(m.duration) || m.currentTime > m.duration) return;
  // Antes de dar play não há "fala atual".
  const i = m.paused && m.currentTime === 0 ? -1 : falaAtualIndice((atual()?.videoDesdeMs || 0) + m.currentTime * 1000 + 300);
  const li = i >= 0 ? estado.itensDeFala[i].li : null;
  if (li === falaDestacada) return;
  falaDestacada?.classList.remove('atual');
  falaDestacada = li;
  if (!li) return;
  li.classList.add('atual');
  if (estado.ui?.seguir.checked && !m.paused && Date.now() - estado.ultimaRolagemManual > 4000) {
    li.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

function irPara(ms) {
  const m = estado.midia;
  if (!m) return;
  m.currentTime = Math.max(0, (ms - (atual()?.videoDesdeMs || 0)) / 1000 - 0.5);
  m.play().catch(() => {});
}

function renderFalas() {
  const ui = estado.ui;
  if (!ui) return;
  const r = atual();
  const lista = ui.falas;
  const noFim = lista.scrollHeight - lista.scrollTop - lista.clientHeight < 80;
  const busca = estado.buscaNaReuniao;
  const falas = busca ? estado.falas.filter((f) => C.casaBusca(`${f.quem} ${f.texto}`, busca)) : estado.falas;
  ui.contagem.textContent = busca
    ? `${falas.length} de ${estado.falas.length} falas`
    : `${estado.falas.length} ${estado.falas.length === 1 ? 'fala' : 'falas'}${r?.transcricaoDe === 'audio' && estado.falas.length ? ' · pelo áudio' : ''}`;
  estado.itensDeFala = [];
  falaDestacada = null;

  if (!estado.falas.length) {
    lista.replaceChildren(
      el(
        'li',
        { class: 'transcricao-vazia' },
        el('strong', { texto: r?.status === 'gravando' ? 'Aguardando as primeiras falas…' : 'Nenhuma fala transcrita' }),
        C.motivoSemTranscricao(r?.status === 'gravando' ? null : r),
        r && podeTranscrever(r) && botao('mic', 'Transcrever pelo áudio', () => transcrever(r)),
      ),
    );
    return;
  }
  if (!falas.length) {
    lista.replaceChildren(el('li', { class: 'transcricao-vazia', texto: `Nenhuma fala com “${busca}”.` }));
    return;
  }
  const podeTocar = Boolean(estado.midia);
  const itens = [];
  let anterior = null;
  for (const f of falas) {
    const continua = !busca && anterior && anterior.quem === f.quem && f.inicioMs - (anterior.fimMs || anterior.inicioMs) < 60000;
    const tempo = C.formatarTempo(f.inicioMs);
    const antesDoVideo = podeTocar && (f.fimMs || f.inicioMs) < (r?.videoDesdeMs || 0);
    const li = el(
      'li',
      { class: `fala cor-${C.corDaPessoa(f.quem)}${continua ? ' continua' : ''}${podeTocar && !antesDoVideo ? ' clicavel' : ''}` },
      el('span', { class: 'avatar', texto: C.iniciais(f.quem) }),
      el(
        'div',
        {},
        el('div', { class: 'fala-cabeca' }, el('span', { class: 'fala-quem-nome', texto: f.quem }), el('button', { class: 'tempo', type: 'button', texto: tempo, title: antesDoVideo ? 'Dito antes de o vídeo começar' : 'Ir para este momento' })),
        el('p', { 'data-tempo': tempo }, busca ? marcar(f.texto, busca) : f.texto),
      ),
    );
    li.addEventListener('click', () => {
      if (antesDoVideo || window.getSelection()?.toString()) return; // selecionando texto para copiar
      irPara(f.inicioMs);
    });
    itens.push(li);
    estado.itensDeFala.push({ ms: f.inicioMs, li });
    anterior = f;
  }
  lista.replaceChildren(...itens);
  // Ao vivo: se a pessoa estava no fim, continua no fim.
  if (r?.status === 'gravando' && noFim) lista.scrollTop = lista.scrollHeight;
  destacarFalaAtual();
}

async function selecionar(id) {
  const r = estado.reunioes.find((x) => x.id === id);
  if (!r) return renderBoasVindas();
  const mudou = id !== estado.id || !estado.ui;
  estado.id = id;
  if (location.hash.slice(1) !== id) history.replaceState(null, '', `${location.pathname}${location.search}#${id}`);
  for (const item of document.querySelectorAll('.item')) item.setAttribute('aria-current', 'false');
  renderLista();
  estado.falas = await db.lerFalas(id);
  if (estado.id !== id) return;
  if (mudou) {
    estado.buscaNaReuniao = '';
    montarDetalhe(r);
  }
  await medirVideos(r);
  if (estado.id !== id) return;
  preencherCabecalho(r);
  preencherFaixas(r);
  preencherAcoes(r);
  renderFalas();
  if (mudou || estado.midiaDe !== id) await carregarMidia(r);
}

// Atualização ao vivo (gravação em andamento) ou depois de terminar.
let vezDoDetalhe = 0;
async function atualizarDetalhe() {
  const r = atual();
  if (!r || !estado.ui) return;
  const vez = ++vezDoDetalhe;
  const falas = await db.lerFalas(r.id);
  await medirVideos(r);
  // a pessoa abriu outra reunião, ou veio uma atualização mais nova, enquanto isto lia
  if (estado.id !== r.id || vez !== vezDoDetalhe) return;
  estado.falas = falas;
  preencherCabecalho(r);
  preencherFaixas(r);
  preencherAcoes(r);
  renderFalas();
  // Se o vídeo completo virou versão leve com a tela aberta, troca o que está tocando.
  const temMidia = Boolean(estado.midia) && estado.midiaDe === r.id && estado.midiaSoLeve === Boolean(r.soLeve);
  if (r.status === 'pronta' && !r.semMidia && !temMidia) await carregarMidia(r);
}

// ------------------------------------------------------------- ações

async function renomear(titulo) {
  const r = atual();
  const limpo = String(titulo || '').trim();
  if (!r || !limpo || limpo === r.titulo) return;
  await db.atualizarReuniao(r.id, (x) => ({ ...x, titulo: limpo, tituloEditado: true }));
  r.titulo = limpo;
  renderLista();
  conferirNuvem();
  aviso('Título salvo.');
}

// O vídeo completo enquanto ele existir; depois, a versão leve.
async function arquivoParaTocar(r) {
  if (!r.soLeve) {
    const completo = await db.arquivoDaReuniao(r.id, r.mime);
    if (completo) return completo;
  }
  return db.arquivoLeve(r.id, r.mimeLeve);
}

// Quem copia é o background: um arquivo por vez, e a cópia que parar recomeça sozinha.
async function baixarVideo(r, parte) {
  const res = await chrome.runtime.sendMessage({ tipo: 'baixar-no-pc', id: r.id, parte }).catch((e) => ({ erro: String(e?.message || e) }));
  if (!res?.ok) return aviso(`Não consegui baixar: ${res?.erro || 'erro desconhecido'}.`, 6000);
  await recarregar();
  aviso('Salvando em Downloads › Reuniões iBPO. Pode sair desta tela.', 5000);
}

async function cancelarCopia(r, parte) {
  await chrome.runtime.sendMessage({ tipo: 'cancelar-copia', id: r.id, parte }).catch(() => {});
  await recarregar();
}

function downloadPronto(r) {
  for (const parte of ['completo', 'leve']) if (r.copias?.[parte]?.estado === 'pronta') return r.copias[parte].downloadId;
  return r.downloadId;
}

async function mostrarNaPasta(r) {
  const id = downloadPronto(r);
  const [d] = await chrome.downloads.search({ id }).catch(() => []);
  if (d && d.exists !== false && d.state === 'complete') chrome.downloads.show(id);
  else aviso(`O arquivo não está mais em Downloads. Use “${r.modo === 'audio' ? 'Baixar áudio' : 'Baixar vídeo'}” para salvar de novo.`, 6000);
}

// Situação das cópias em Downloads, embaixo dos botões. A porcentagem anda sem refazer a tela.
let timerDasCopias = null;
function preencherCopias(r) {
  clearInterval(timerDasCopias);
  const ui = estado.ui;
  if (!r.copias) {
    ui.arquivo.replaceChildren(
      ...(r.arquivoNoPc ? [el('div', { class: 'arquivo-no-pc' }, icone('certo'), el('span', { texto: `Cópia salva em Downloads/${r.arquivoNoPc}` }))] : []),
    );
    return;
  }
  const opcoesDe = (parte) => ({ soUmVideo: !(r.tamanhoLeve > 0 && r.tamanho > 0), tamanho: C.formatarTamanho(parte === 'leve' ? r.tamanhoLeve : r.tamanho) });
  const andando = [];
  const linhas = [];
  for (const parte of copias.PARTES) {
    const c = r.copias[parte];
    if (!c || (parte === 'transcricao' && !['falhou', 'cancelada'].includes(c.estado))) continue;
    const texto = el('span', { texto: copias.textoDaCopia(parte, c, opcoesDe(parte)) });
    const ativa = copias.copiaAtiva(r, parte);
    const linha = el('div', { class: `arquivo-no-pc ${c.estado}` }, ativa ? el('span', { class: 'giro', 'aria-hidden': 'true' }) : icone(c.estado === 'pronta' ? 'certo' : 'alerta'), texto);
    if (c.estado === 'falhou') linha.append(el('button', { type: 'button', class: 'link', onclick: () => baixarVideo(r, parte) }, 'Tentar de novo'));
    if (ativa && parte === 'completo') linha.append(el('button', { type: 'button', class: 'link', onclick: () => cancelarCopia(r, parte) }, 'Cancelar'));
    if (c.estado === 'baixando') andando.push({ parte, c, texto });
    linhas.push(linha);
  }
  if (copias.algumaAtiva(r)) linhas.push(el('p', { class: 'copia-dica', texto: 'Pode usar o computador normalmente. Se o navegador fechar no meio, a cópia recomeça sozinha quando ele abrir.' }));
  ui.arquivo.replaceChildren(...linhas);
  if (!andando.length) return;
  const medir = async () => {
    for (const { parte, c, texto } of andando) {
      const [d] = await chrome.downloads.search({ id: c.downloadId }).catch(() => []);
      if (d?.state === 'in_progress' && d.totalBytes > 0) texto.textContent = copias.textoDaCopia(parte, c, { ...opcoesDe(parte), fracao: d.bytesReceived / d.totalBytes });
    }
  };
  timerDasCopias = setInterval(medir, 1000);
  medir();
}

// Tirar o vídeo daqui com a cópia no meio deixaria a pessoa sem nenhum dos dois.
function copiaEmAndamento(r) {
  if (!copias.algumaAtiva(r)) return false;
  aviso('A cópia em Downloads ainda não terminou. Espere ela acabar (ou cancele) e tente de novo.', 6000);
  return true;
}

async function liberarEspaco(r) {
  if (copiaEmAndamento(r)) return;
  const semCopia = !copias.temCopia(r, 'completo') && !copias.temCopia(r, 'leve');
  const ok = await confirmar(
    'Liberar espaço?',
    `O ${r.modo === 'audio' ? 'áudio' : 'vídeo'} sai desta tela e a transcrição fica. ${
      semCopia ? 'Esta reunião não tem cópia em Downloads: se quiser guardar o arquivo, baixe antes.' : 'A cópia em Downloads › Reuniões iBPO continua no computador.'
    }`,
    'Liberar espaço',
  );
  if (!ok) return;
  await db.apagarMidia(r.id);
  await recarregar();
  aviso('Espaço liberado.');
  atualizarEspaco();
}

async function deixarSoALeve(r) {
  if (copiaEmAndamento(r)) return;
  const semCopia = !copias.temCopia(r, 'completo');
  const ok = await confirmar(
    'Deixar só a versão leve?',
    `O vídeo completo (${C.formatarTamanho(r.tamanho)}) sai desta tela e fica a versão leve (${C.formatarTamanho(r.tamanhoLeve)}): 540p e 3 quadros por segundo, com o mesmo áudio. ${
      semCopia ? 'O vídeo completo desta reunião não está em Downloads: se quiser guardá-lo, baixe antes.' : 'A cópia completa em Downloads › Reuniões iBPO continua no computador.'
    }`,
    'Deixar só a leve',
  );
  if (!ok) return;
  await db.deixarSoALeve(r.id);
  liberarMidia();
  estado.midiaDe = null;
  await recarregar();
  aviso('Pronto: ficou só a versão leve.');
  atualizarEspaco();
}

async function apagar(r) {
  if (tarefa.rodando) return aviso('Espere terminar o que está em andamento.');
  const ok = await confirmar(
    'Apagar esta reunião?',
    `“${r.titulo}” some desta lista, com a gravação e a transcrição. Isso não tem volta. Os arquivos que já estão em Downloads continuam no computador.${r.compartilhada ? ' O link compartilhado também é desligado.' : ''}${
      restoDaApagada(r) ? ' A transcrição guardada na nuvem também é apagada. Se quiser só liberar espaço, use Mais › Liberar espaço.' : ''
    }`,
    'Apagar',
  );
  if (!ok) return;
  const agora = await db.lerReuniao(r.id);
  const resto = agora && restoDaApagada(agora);
  const conta = (await nuvem.lerSessao())?.email;
  if (resto && resto.nuvem.conta !== conta) {
    const mesmoAssim = await confirmar('A transcrição continua na nuvem', `Ela foi guardada com a conta ${resto.nuvem.conta}. Se apagar agora, ela só sai da nuvem quando essa conta entrar aqui de novo, ou pela Minha área.`, 'Apagar mesmo assim');
    if (!mesmoAssim) return;
  }
  if (agora?.compartilhada) {
    try {
      await nuvem.desligarLink(r.id);
    } catch (e) {
      const mesmoAssim = await confirmar('O link continua ligado', `Não consegui desligar o link: ${e.message}. Se apagar agora, quem tem o link ainda abre a reunião, e só dá para desligar abrindo o link e entrando com a mesma conta.`, 'Apagar mesmo assim');
      if (!mesmoAssim) return;
    }
  }
  await db.apagarReuniao(r.id, restoDaApagada);
  conferirNuvem(); // o que falta tirar da nuvem sai agora, ou quando a internet voltar
  liberarMidia();
  estado.id = null;
  estado.textos = null;
  estado.reunioes = await lerReunioes();
  renderLista();
  if (estado.reunioes[0]) await selecionar(estado.reunioes[0].id);
  else renderBoasVindas();
  aviso(resto ? 'Reunião apagada. A transcrição sai da nuvem em seguida.' : 'Reunião apagada.');
  atualizarEspaco();
}

// --------------------------------------------- transcrição na nuvem da iBPO
// Quem envia é o background.js; aqui só mostra onde ela está e deixa a pessoa escolher.

function preencherNuvem(r) {
  const s = nuvem.SERVIDOR && situacaoNaNuvem(r, estado.conta);
  if (!s) return estado.ui.nuvem.replaceChildren();
  const botoes = {
    entrar: ['Entrar', entrarNaConta],
    enviar: ['Enviar para a nuvem', () => escolherNuvem(r, true)],
    'nao-enviar': ['Não enviar esta reunião', () => escolherNuvem(r, false)],
    tirar: ['Tirar da nuvem', () => tirarDaNuvem(r)],
  };
  estado.ui.nuvem.replaceChildren(
    el(
      'div',
      { class: `na-nuvem ${s.tipo}` },
      s.tipo === 'andando' ? el('span', { class: 'giro', 'aria-hidden': 'true' }) : icone(s.tipo === 'alerta' ? 'alerta' : 'nuvem'),
      el('span', {}, `${s.texto} `, s.acoes.map((a) => el('button', { type: 'button', class: 'link', onclick: botoes[a][1] }, botoes[a][0]))),
    ),
  );
}

async function escolherNuvem(r, enviar) {
  const res = await chrome.runtime.sendMessage({ tipo: 'nuvem-escolher', id: r.id, enviar }).catch((e) => ({ erro: String(e?.message || e) }));
  if (!res?.ok) return aviso(`Não mudou: ${res?.erro || 'erro desconhecido'}.`, 6000);
  await recarregar();
  if (enviar && !estado.conta) entrarNaConta();
}

async function tirarDaNuvem(r) {
  const ok = await confirmar('Tirar a transcrição da nuvem?', 'Ela é apagada do servidor da iBPO, e o Claude deixa de achar esta reunião. A gravação e a transcrição continuam neste computador.', 'Tirar da nuvem');
  if (ok) await escolherNuvem(r, false);
}

function entrarNaConta() {
  pedirConta(async () => {
    $('#compartilhar').close();
    await recarregar();
    if (!estado.id) renderBoasVindas();
  });
}

/** O título, a transcrição ou o resumo mudou: o que está na nuvem é atualizado. */
const conferirNuvem = () => chrome.runtime.sendMessage({ tipo: 'nuvem-conferir' }).catch(() => {});

// ------------------------------------------------------- compartilhar por link

const temMidia = (r) => copias.temFonte(r, 'leve') || copias.temFonte(r, 'completo');

/** A janela do link: criar, copiar, mudar quem vê, atualizar e desligar. */
async function abrirCompartilhar(antes) {
  const d = $('#compartilhar');
  // sempre o que está guardado agora: quem pode ver pode ter mudado com a janela aberta
  await nuvem.conferirLink(antes.id);
  const c = (await db.lerReuniao(antes.id))?.compartilhada;
  if (antes.compartilhada && !c) {
    await recarregar();
    aviso('O link desta reunião foi desligado.', 6000);
  }
  const r = { ...antes, compartilhada: c };
  const sessao = await nuvem.lerSessao();
  if (!sessao) return pedirConta(() => abrirCompartilhar(r));
  const fechar = () => d.close();
  const escolha = (valor, titulo, texto) =>
    el('label', { class: 'opcao' }, el('input', { type: 'radio', name: 'acesso', value: valor, checked: (c?.acesso || 'ibpo') === valor }), el('span', {}, el('strong', { texto: titulo }), el('small', { texto })));
  const quem = [
    escolha('ibpo', 'Só quem é da iBPO', 'A pessoa entra com a conta dela da iBPO para ver.'),
    escolha('link', 'Qualquer pessoa com o link', 'Serve para o cliente. Quem recebe o link pode repassar.'),
  ];
  const acessoMarcado = () => d.querySelector('input[name=acesso]:checked').value;
  const oQueVai = [temMidia(r) && (r.modo === 'audio' ? 'o áudio' : 'o vídeo leve'), estado.falas.length && 'a transcrição', r.resumo && 'o resumo'].filter(Boolean);
  const lista = oQueVai.length > 1 ? `${oQueVai.slice(0, -1).join(', ')} e ${oQueVai.at(-1)}` : oQueVai[0];
  const claro = (texto, onclick) => el('button', { type: 'button', class: 'botao botao-claro', onclick }, texto);
  const primario = (texto, onclick) => el('button', { type: 'button', class: 'botao botao-primario', onclick }, texto);

  const partes = [el('h2', { id: 'compartilhar-titulo', texto: c ? 'Reunião compartilhada' : 'Compartilhar esta reunião' })];
  if (c) {
    const campo = el('input', { type: 'text', readonly: true, value: c.link, 'aria-label': 'Link da reunião', onfocus: (e) => e.target.select() });
    partes.push(el('div', { class: 'linha-do-link' }, campo, primario('Copiar', () => copiar(c.link, 'Link copiado.'))));
  } else {
    partes.push(el('p', { texto: `Vai para o servidor da iBPO: ${lista}. A gravação continua neste computador, e dá para desligar o link quando quiser.${temMidia(r) ? ` Depois de 90 dias, ${r.modo === 'audio' ? 'o áudio' : 'o vídeo'} sai do link e a transcrição continua.` : ''}` }));
  }
  partes.push(...quem);
  if (c && nuvem.mudouDepoisDeEnviar(r)) {
    partes.push(el('p', { class: 'pequeno' }, 'O título, a transcrição ou o resumo mudou depois do envio. ', el('button', { type: 'button', class: 'link', onclick: () => (fechar(), enviarReuniao(r, acessoMarcado())) }, 'Atualizar o link')));
  }
  partes.push(el('p', { class: 'pequeno conta-da-nuvem' }, el('span', { texto: `Conta: ${sessao.email}` }), el('button', { type: 'button', class: 'link', onclick: () => trocarDeConta(r) }, 'Trocar de conta')));
  partes.push(
    c
      ? el('div', { class: 'botoes' }, el('button', { type: 'button', class: 'botao botao-claro perigo', onclick: () => (fechar(), desligarLink(r)) }, 'Desligar o link'), claro('Fechar', fechar))
      : el('div', { class: 'botoes' }, claro('Cancelar', fechar), primario('Criar o link', () => (fechar(), enviarReuniao(r, acessoMarcado())))),
  );
  const form = el('form', { method: 'dialog', onsubmit: (e) => e.preventDefault() }, partes);
  if (c) form.addEventListener('change', (e) => e.target.name === 'acesso' && trocarAcesso(r, e.target.value, form));
  d.replaceChildren(form);
  if (!d.open) d.showModal();
}

async function trocarDeConta(r) {
  await nuvem.sair();
  estado.conta = '';
  await abrirCompartilhar(r);
}

/** O campo da senha, com o olho que mostra e esconde o que foi digitado. */
function campoDaSenha(nova) {
  const senha = el('input', { name: 'senha', type: 'password', required: true, 'aria-label': 'Senha', autocomplete: nova ? 'new-password' : 'current-password', minlength: nova && 8, spellcheck: 'false', autocapitalize: 'none' });
  // Sem o preventDefault, o clique tiraria o cursor de dentro do campo.
  const olho = el('button', { type: 'button', class: 'olho', onmousedown: (e) => e.preventDefault(), onclick: () => mostrar(senha.type === 'password') });
  const mostrar = (sim) => {
    const { selectionStart, selectionEnd } = senha;
    senha.type = sim ? 'text' : 'password';
    senha.setSelectionRange(selectionStart, selectionEnd);
    olho.title = sim ? 'Esconder a senha' : 'Mostrar a senha';
    olho.setAttribute('aria-label', olho.title);
    olho.replaceChildren(icone(sim ? 'naoVer' : 'ver'));
  };
  mostrar(false);
  return el('label', { class: 'campo' }, el('span', { texto: 'Senha' }), el('span', { class: 'com-olho' }, senha, olho), nova && el('small', { texto: 'Pelo menos 8 letras ou números.' }));
}

/** O que passa a acontecer com a conta aberta, dito antes de a pessoa entrar. */
function textoDaConta() {
  const esperando = esperandoConta(estado.reunioes);
  return `Com a conta aberta, a transcrição e o resumo das suas reuniões vão para a nuvem ao terminar, para o Claude achar depois. O vídeo só vai se você compartilhar. Reunião de um lead do CRM aparece na ficha dele; as outras, só você e a Matriz veem.${
    esperando ? ` ${plural(esperando, 'reunião já gravada está esperando e vai', 'reuniões já gravadas estão esperando e vão')} quando você entrar.` : ''
  }`;
}

/** O formulário de entrar ou criar a conta, na mesma janela. `depois` roda quando a pessoa entra. */
function pedirConta(depois, nova = false) {
  const d = $('#compartilhar');
  const campo = (rotulo, props, ajuda) => el('label', { class: 'campo' }, el('span', { texto: rotulo }), el('input', { required: true, ...props }), ajuda && el('small', { texto: ajuda }));
  const pelo = (nome, href) => el('a', { class: 'link', href, target: '_blank', rel: 'noreferrer' }, `pelo ${nome}`);
  const erro = el('p', { class: 'pequeno perigo', role: 'alert' });
  const enviar = el('button', { class: 'botao botao-primario' }, nova ? 'Criar conta' : 'Entrar');
  const form = el(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        enviar.disabled = true;
        erro.textContent = '';
        try {
          await nuvem.entrar(Object.fromEntries(new FormData(form)), { nova });
          conferirNuvem(); // o que estava esperando a conta vai agora
          conferirLeads();
          if (d.open) await depois(); // fechou a janela no meio: a conta fica guardada para a próxima
        } catch (x) {
          erro.textContent = `${x.message[0].toUpperCase()}${x.message.slice(1)}.`;
          enviar.disabled = false;
        }
      },
    },
    el('h2', { id: 'compartilhar-titulo', texto: nova ? 'Criar a sua conta' : 'Entre na sua conta da iBPO' }),
    el('p', { class: 'pequeno', texto: textoDaConta() }),
    el('p', { class: 'pequeno' }, 'Usa o CRM? Entre ', pelo('CRM', nuvem.CONECTAR.crm), ', sem outra senha.'),
    nova && campo('Seu nome', { name: 'nome', autocomplete: 'name', maxlength: 80 }),
    campo('E-mail da iBPO', { name: 'email', type: 'email', autocomplete: 'username' }),
    campoDaSenha(nova),
    nova && campo('Código da equipe', { name: 'codigo', autocomplete: 'off' }, 'É pedido só agora. A Matriz tem o código.'),
    erro,
    el('p', { class: 'pequeno' }, el('button', { type: 'button', class: 'link', onclick: () => pedirConta(depois, !nova) }, nova ? 'Já tenho conta' : 'Primeira vez? Criar conta')),
    el('div', { class: 'botoes' }, el('button', { type: 'button', class: 'botao botao-claro', onclick: () => d.close() }, 'Cancelar'), enviar),
  );
  form.aoEntrar = depois;
  d.replaceChildren(form);
  if (!d.open) d.showModal();
  form.querySelector('input').focus();
}

async function enviarReuniao(r, acesso) {
  if (!(await nuvem.lerSessao())) return pedirConta(() => ($('#compartilhar').close(), enviarReuniao(r, acesso)));
  const res = await executarTarefa([r.id], {
    titulo: 'Compartilhando',
    nome: () => r.titulo,
    trabalho: async (id, aoProgredir) => {
      const controle = new AbortController();
      tarefa.aoCancelar = () => controle.abort();
      // O vídeo completo é grande demais para mandar: primeiro faz a versão leve, que fica guardada.
      const semLeve = r.modo !== 'audio' && !r.compartilhada && C.precisaDaLeve(r);
      if (semLeve) await gerarLeveDaReuniao(id, (f) => aoProgredir(f * 0.5, 'fazendo a versão leve do vídeo'));
      const inicio = semLeve ? 0.5 : 0;
      return nuvem.compartilhar(id, { titulo: r.titulo, acesso, sinal: controle.signal, aoProgredir: (f, situacao) => aoProgredir(inicio + f * (1 - inicio), situacao) });
    },
  });
  if (!res) return;
  await recarregar();
  if (res.feitos.length) {
    const nova = atual();
    if (nova?.id === r.id) await abrirCompartilhar(nova);
    aviso(r.compartilhada ? 'Link atualizado.' : 'Link pronto.');
  } else if (res.cancelado) aviso('Parado. A reunião não foi compartilhada.');
  else if (res.falhas.length) {
    aviso(`Não compartilhei: ${res.falhas[0].erro}.`, 9000);
    if (!(await nuvem.lerSessao())) await abrirCompartilhar(r); // a sessão venceu: já abre o formulário
  }
}

async function trocarAcesso(r, acesso, form) {
  const campos = [...form.querySelectorAll('input[name=acesso]')];
  for (const x of campos) x.disabled = true;
  try {
    const ligado = await nuvem.mudarAcesso(r.id, acesso);
    await recarregar();
    if (!ligado) {
      $('#compartilhar').close();
      return aviso('Este link já tinha sido desligado.', 6000);
    }
    aviso(acesso === 'link' ? 'Agora qualquer pessoa com o link pode ver.' : 'Agora só quem é da iBPO pode ver.');
  } catch (e) {
    const valendo = (await db.lerReuniao(r.id))?.compartilhada?.acesso;
    for (const x of campos) x.checked = x.value === valendo;
    aviso(`Não mudou: ${e.message}.`, 9000);
    if (e.status === 401) return abrirCompartilhar(r);
  }
  for (const x of campos) x.disabled = false;
}

async function desligarLink(r) {
  const ok = await confirmar('Desligar este link?', `O vídeo e a transcrição deste link são apagados do servidor, e quem tem o link não consegue mais abrir. A gravação continua neste computador${r.nuvem?.estado === 'guardada' ? ', e a transcrição que só você e a Matriz veem continua na nuvem' : ''}.`, 'Desligar');
  if (!ok) return;
  try {
    await nuvem.desligarLink(r.id);
    aviso('Link desligado.');
  } catch (e) {
    aviso(`Não desliguei: ${e.message}.`, 9000);
    if (e.status === 401) return pedirConta(() => ($('#compartilhar').close(), desligarLink(r)));
  }
  await recarregar();
}

// ------------------------------------------- versão leve das antigas e importar

// Uma tarefa longa por vez, com a faixa embaixo do topo mostrando o progresso.
const tarefa = { rodando: false, cancelar: false, aoCancelar: null, dispensada: sessionStorage.getItem('leve-dispensada') === '1' };

function faixaTarefa({ titulo, detalhe = '', progresso = null, sim = null, nao = null }) {
  $('#faixa-tarefa').hidden = false;
  $('#tarefa-titulo').textContent = titulo;
  $('#tarefa-detalhe').textContent = detalhe;
  $('#tarefa-barra').hidden = progresso == null;
  if (progresso != null) $('#tarefa-progresso').style.width = `${Math.round(progresso * 100)}%`;
  for (const [id, b] of [['#tarefa-sim', sim], ['#tarefa-nao', nao]]) {
    const botao = $(id);
    botao.hidden = !b;
    botao.disabled = false;
    if (b) {
      botao.textContent = b.texto;
      botao.onclick = b.acao;
    }
  }
}

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

function pendentesDaLeve() {
  return estado.reunioes.filter((r) => C.precisaDaLeve(r) && !r.leveFalhouEm);
}

// Reuniões gravadas antes da 1.0.4: oferece gerar a versão leve delas.
function mostrarFaixaDaLeve() {
  if (tarefa.rodando) return;
  const pendentes = pendentesDaLeve();
  if (!pendentes.length || tarefa.dispensada) {
    $('#faixa-tarefa').hidden = true;
    return;
  }
  const total = pendentes.reduce((s, r) => s + (r.tamanho || 0), 0);
  const horas = pendentes.reduce((s, r) => s + (r.duracaoMs || 0), 0) / 3_600_000;
  faixaTarefa({
    titulo: `${plural(pendentes.length, 'reunião antiga ainda não tem', 'reuniões antigas ainda não têm')} a versão leve (${C.formatarTamanho(total)} guardados)`,
    detalhe: `A versão leve (540p) é feita aqui no computador e fica cerca de 20 vezes menor; ${C.DIAS_COM_VIDEO_COMPLETO} dias depois da reunião, fica só ela. Leva cerca de ${Math.max(1, Math.round(horas * 2))} min.`,
    sim: { texto: 'Gerar versão leve', acao: () => gerarLeve(pendentes.map((r) => r.id)) },
    nao: {
      texto: 'Agora não',
      acao: () => {
        tarefa.dispensada = true;
        sessionStorage.setItem('leve-dispensada', '1');
        mostrarFaixaDaLeve();
      },
    },
  });
}

async function haGravacaoEmAndamento() {
  return (await db.listarReunioes()).some((r) => r.status === 'gravando');
}

// Roda `trabalho(item, aoProgredir)` em cada item, mostrando o progresso. Devolve o que deu certo e o que falhou.
async function executarTarefa(itens, { titulo, nome, trabalho }) {
  if (tarefa.rodando) {
    aviso('Espere terminar o que está em andamento.');
    return null;
  }
  tarefa.rodando = true;
  tarefa.cancelar = false;
  const feitos = [];
  const falhas = [];
  const parar = { texto: 'Parar', acao: () => ((tarefa.cancelar = true), ($('#tarefa-nao').disabled = true), tarefa.aoCancelar?.()) };
  try {
    for (let i = 0; i < itens.length && !tarefa.cancelar; i++) {
      if (await haGravacaoEmAndamento()) {
        falhas.push({ item: itens[i], erro: 'parei porque começou uma gravação' });
        aviso('Parei porque começou uma gravação. Continue depois que ela terminar.', 8000);
        break;
      }
      const aoProgredir = (f, situacao = `${Math.round(f * 100)}%`) =>
        faixaTarefa({
          titulo: `${titulo}: ${i + 1} de ${itens.length}`,
          detalhe: `${nome(itens[i])} · ${situacao} · deixe esta aba aberta`,
          progresso: (i + f) / itens.length,
          nao: parar,
        });
      aoProgredir(0);
      try {
        feitos.push(await trabalho(itens[i], aoProgredir));
      } catch (e) {
        if (tarefa.cancelar) break;
        console.warn('[Gravador]', titulo, e);
        falhas.push({ item: itens[i], erro: String(e?.message || e), causa: e });
      }
    }
  } finally {
    tarefa.rodando = false;
    tarefa.aoCancelar = null;
    $('#faixa-tarefa').hidden = true;
  }
  return { feitos, falhas, cancelado: tarefa.cancelar };
}

window.addEventListener('beforeunload', (e) => {
  if (!tarefa.rodando) return;
  e.preventDefault();
  e.returnValue = '';
});

async function gerarLeveDaReuniao(id, aoProgredir) {
  const r = await db.lerReuniao(id);
  if (!C.precisaDaLeve(r)) return { antes: 0, depois: 0 };
  const pedacos = await db.lerPedacos(id);
  if (!pedacos.length) throw new Error('o vídeo desta reunião não está mais guardado');
  try {
    const res = await converterParaLeve(
      pedacosDosBlobs(pedacos.map((p) => p.blob)),
      { duracaoMs: C.duracaoDoVideo(r), aoProgredir, cancelado: () => tarefa.cancelar },
    );
    await conferirArquivo(res.blob, res.duracaoMs, { video: res.largura > 0 });
    await db.salvarPedacoLeve(id, 0, res.blob);
    const nova = await db.atualizarReuniao(id, (x) => {
      const { leveFalhouEm, leveErro, ...resto } = x;
      return { ...resto, mimeLeve: res.mime, tamanhoLeve: res.blob.size, leveGeradaEm: Date.now() };
    });
    // Como nas reuniões novas: passados 3 dias, fica só a leve (a cópia em Downloads não muda).
    if (nova && C.hojeFicaSoALeve(nova, estado.config)) await db.deixarSoALeve(id);
    return { antes: r.tamanho || 0, depois: res.blob.size };
  } catch (e) {
    if (!tarefa.cancelar) await db.atualizarReuniao(id, (x) => ({ ...x, leveFalhouEm: Date.now(), leveErro: String(e?.message || e) }));
    throw e;
  }
}

async function gerarLeve(ids) {
  const nomes = new Map(estado.reunioes.map((r) => [r.id, r.titulo]));
  const res = await executarTarefa(ids, { titulo: 'Gerando a versão leve', nome: (id) => nomes.get(id) || 'Reunião', trabalho: gerarLeveDaReuniao });
  if (!res) return;
  liberarMidia();
  await recarregar();
  atualizarEspaco();
  const liberado = res.feitos.reduce((s, f) => s + Math.max(0, f.antes - f.depois), 0);
  const partes = [];
  if (res.feitos.length) partes.push(`Versão leve pronta em ${plural(res.feitos.length, 'reunião', 'reuniões')}.`);
  if (res.feitos.length && liberado) partes.push(`Quando ficar só ela, libera ${C.formatarTamanho(liberado)}.`);
  if (res.falhas.length) partes.push(`Não deu em ${plural(res.falhas.length, 'reunião', 'reuniões')}: ${res.falhas[0].erro}.`);
  if (res.cancelado) partes.push('Parado: o resto continua como estava.');
  aviso(partes.join(' ') || 'Nada para fazer.', 9000);
  mostrarFaixaDaLeve();
}

// --- transcrever pelo áudio, com o Gemini e a chave da própria pessoa

// Fora do `config`: o script que roda na página do Meet lê o config e não precisa da chave.
const lerChaveDoGemini = () => db.lerAjuste('chave-do-gemini');

function podeTranscrever(r) {
  return r.status === 'pronta' && !r.semMidia && !automaticoAtivo(r);
}

// Trabalho com o Gemini mostrado na faixa do topo, que a pessoa pode parar.
async function tarefaDoGemini(r, titulo, trabalho) {
  const res = await executarTarefa([r.id], {
    titulo,
    nome: () => r.titulo,
    trabalho: (id, aoProgredir) => {
      const controle = new AbortController();
      tarefa.aoCancelar = () => controle.abort();
      return trabalho(id, { aoProgredir, sinal: controle.signal });
    },
  });
  if (res) await recarregar();
  conferirNuvem();
  return res;
}

async function avisarFalhaDoGemini(falha, oQue) {
  const texto = `Não consegui ${oQue}: ${falha.erro}.`;
  if (falha.causa?.chave) await abrirAjustes({ avisoDaChave: texto });
  else aviso(texto, 12000);
}

async function resumirAgora(r) {
  const chave = await lerChaveDoGemini();
  if (!chave) return abrirAjustes({ avisoDaChave: 'Para resumir aqui, cole a chave e salve.' });
  const res = await tarefaDoGemini(r, 'Resumindo', (id, { aoProgredir, sinal }) => (aoProgredir(0.3, 'o Gemini está escrevendo o resumo'), resumirReuniao(id, chave, { sinal })));
  if (!res) return;
  if (res.feitos.length) aviso('Resumo pronto.');
  else if (res.cancelado) aviso('Parado. Nada mudou.');
  else if (res.falhas.length) await avisarFalhaDoGemini(res.falhas[0], 'resumir');
}

async function transcrever(r) {
  if (tarefa.rodando) return aviso('Espere terminar o que está em andamento.');
  const chave = await lerChaveDoGemini();
  if (!chave) return abrirAjustes({ avisoDaChave: 'Para transcrever pelo áudio, cole a chave aqui e salve.' });
  const custo = custoEstimado(C.duracaoDoVideo(r)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const ok = await confirmar(
    'Transcrever pelo áudio?',
    `O áudio desta reunião (${C.formatarDuracao(C.duracaoDoVideo(r))}) vai para o Gemini, do Google, usando a sua chave. Custo estimado: US$ ${custo === '0,00' ? '0,01' : custo}, ou nada na chave gratuita.${
      estado.falas.length ? ' A transcrição de agora é trocada pela nova.' : ''
    } No fim, ele também resume a reunião.`,
    'Transcrever',
    { perigo: false },
  );
  if (!ok) return;
  const res = await tarefaDoGemini(r, 'Transcrevendo pelo áudio', async (id, { aoProgredir, sinal }) => {
    const falas = await transcreverReuniao(id, chave, { aoProgredir: (f, situacao) => aoProgredir(f * 0.9, situacao), sinal });
    aoProgredir(0.92, 'o Gemini está escrevendo o resumo');
    // a transcrição já está guardada: sem o resumo, ela continua valendo
    const erro = await resumirReuniao(id, chave, { sinal }).then(() => null, (e) => e);
    return { falas, erro };
  });
  if (!res) return;
  if (res.feitos.length) {
    const { falas, erro } = res.feitos[0];
    aviso(`Transcrição pronta: ${plural(falas, 'fala', 'falas')}.${erro ? ` Não consegui resumir${erro.name === 'AbortError' ? '' : `: ${erro.message}`}.` : ' O resumo está abaixo do vídeo.'}`, erro ? 12000 : 6000);
  }
  else if (res.cancelado) aviso('Parado. A transcrição continua como estava.', 6000);
  else if (res.falhas.length) await avisarFalhaDoGemini(res.falhas[0], 'transcrever');
}

async function voltarParaAsLegendas(r) {
  const legendas = await db.lerFalasDasLegendas(r.id);
  if (!legendas?.length) return aviso('A transcrição das legendas não está mais guardada.');
  await db.trocarFalas(r.id, legendas, { transcricaoDe: 'legendas' });
  conferirNuvem();
  await recarregar();
  aviso('Voltou a transcrição das legendas.');
}

// --- importar de Downloads › Reuniões iBPO (para quem reinstalou o gravador ou trocou de computador)

async function escolherArquivos() {
  if (typeof window.showDirectoryPicker === 'function') {
    try {
      const pasta = await window.showDirectoryPicker({ id: 'reunioes-ibpo', mode: 'read', startIn: 'downloads' });
      const arquivos = [];
      for await (const item of pasta.values()) {
        if (item.kind === 'file' && /\.(webm|txt)$/i.test(item.name)) arquivos.push(await item.getFile());
      }
      return { arquivos, pasta: pasta.name };
    } catch (e) {
      if (e?.name === 'AbortError') return null;
      console.warn('[Gravador] pasta', e);
    }
  }
  // Sem o seletor de pasta (ou o Chrome recusou a pasta): escolher os arquivos.
  return new Promise((ok) => {
    const input = $('#importar-arquivos');
    input.value = '';
    input.onchange = () => ok({ arquivos: [...input.files], pasta: null });
    input.oncancel = () => ok(null);
    try {
      input.click();
    } catch {
      ok(null);
    }
  });
}

async function importarGrupo(g, aoProgredir, porNome, pasta) {
  const txt = g.transcricao ? C.lerTranscricaoEmTexto(await porNome.get(g.transcricao).text()) : null;
  const video = g.video ? porNome.get(g.video.nome) : null;
  const id = crypto.randomUUID();
  let midia = { semMidia: true, tamanho: 0 };
  let duracaoMs = txt?.duracaoMs || 0;
  if (video) {
    try {
      const res = await converterParaLeve(pedacosDoArquivo(video), { aoProgredir, cancelado: () => tarefa.cancelar });
      await conferirArquivo(res.blob, res.duracaoMs, { video: res.largura > 0 });
      await db.salvarPedacoLeve(id, 0, res.blob);
      // O arquivo completo continua na pasta; aqui fica só a versão leve.
      midia = { semMidia: false, soLeve: true, tamanho: video.size, mime: video.type || 'video/webm', tamanhoLeve: res.blob.size, mimeLeve: res.mime, leveGeradaEm: Date.now() };
      duracaoMs = res.duracaoMs || duracaoMs;
    } catch (e) {
      if (tarefa.cancelar) throw e;
      // Não deu para converter: guarda o vídeo como veio, para a reunião voltar inteira.
      console.warn('[Gravador] importar sem versão leve', e);
      await db.salvarPedaco(id, 0, video);
      midia = { semMidia: false, tamanho: video.size, mime: video.type || 'video/webm', pedacos: 1, leveFalhouEm: Date.now(), leveErro: String(e?.message || e) };
    }
  }
  const falas = txt?.falas || [];
  // O vídeo começou no meio da transcrição: a duração do arquivo conta dali.
  const videoDesdeMs = (video && txt?.videoDesdeMs) || 0;
  if (videoDesdeMs) duracaoMs = Math.max(txt.duracaoMs || 0, duracaoMs + videoDesdeMs);
  if (!duracaoMs && falas.length) duracaoMs = falas[falas.length - 1].fimMs;
  const arquivo = g.video?.nome || g.transcricao;
  if (falas.length) await db.salvarFalas(id, falas);
  await db.salvarReuniao({
    id,
    titulo: txt?.titulo || g.titulo,
    codigo: '',
    url: '',
    inicio: g.inicio,
    fim: g.inicio + duracaoMs,
    duracaoMs,
    modo: g.video?.audio ? 'audio' : 'video',
    ...(videoDesdeMs ? { videoDesdeMs } : {}),
    status: 'pronta',
    motivoDoFim: 'importada',
    importadaEm: Date.now(),
    arquivoImportado: arquivo,
    // "Cópia salva em Downloads" só quando o vídeo veio da pasta do gravador
    arquivoNoPc: video && pasta === C.PASTA_NO_PC ? `${C.PASTA_NO_PC}/${g.video.nome}` : undefined,
    participantes: txt?.participantes?.length ? txt.participantes : C.participantes(falas),
    totalFalas: falas.length,
    pedacos: 0,
    avisos: [],
    ...midia,
  });
  return { id };
}

async function importar() {
  if (tarefa.rodando) return aviso('Espere terminar o que está em andamento.');
  const escolha = await escolherArquivos();
  if (!escolha) return;
  const porNome = new Map(escolha.arquivos.map((f) => [f.name.normalize('NFC'), f]));
  const { grupos } = C.agruparArquivosDeReuniao([...porNome.keys()]);
  if (!grupos.length) {
    return aviso('Não achei arquivos do gravador aí. Escolha a pasta Downloads › Reuniões iBPO (os arquivos começam com a data, como “2026-12-17 16h34 - …”).', 9000);
  }
  const existentes = await db.listarReunioes();
  const novos = grupos.filter((g) => !C.jaEstaNaLista(existentes, g.inicio));
  if (!novos.length) return aviso(`${grupos.length === 1 ? 'Essa reunião já está' : `As ${grupos.length} reuniões dessa pasta já estão`} na lista.`, 6000);
  const res = await executarTarefa(novos, {
    titulo: 'Importando',
    nome: (g) => g.titulo,
    trabalho: (g, aoProgredir) => importarGrupo(g, aoProgredir, porNome, escolha.pasta),
  });
  if (!res) return;
  await recarregar();
  atualizarEspaco();
  if (res.feitos.length) await selecionar(res.feitos[res.feitos.length - 1].id);
  const partes = [];
  if (res.feitos.length) partes.push(`${plural(res.feitos.length, 'reunião importada', 'reuniões importadas')}.`);
  const jaTinha = grupos.length - novos.length;
  if (jaTinha) partes.push(`${plural(jaTinha, 'já estava', 'já estavam')} na lista.`);
  if (res.falhas.length) partes.push(`Não deu em ${plural(res.falhas.length, 'reunião', 'reuniões')}: ${res.falhas[0].erro}.`);
  if (res.cancelado) partes.push('Parado no meio: o que já entrou fica.');
  aviso(partes.join(' '), 9000);
}

// ------------------------------------------------------------ ajustes

async function abrirAjustes({ avisoDaChave = '' } = {}) {
  const f = $('#form-ajustes');
  const c = estado.config;
  f.salvarNoPc.checked = c.salvarNoPc;
  f.copiaCompleta.checked = c.copiaCompleta !== false;
  f.copiaCompleta.disabled = !c.salvarNoPc;
  f.soLeveDepoisDeDias.checked = c.soLeveDepoisDeDias !== false;
  f.seuNome.value = c.seuNome;
  f.transcreverSozinho.checked = c.transcreverSozinho !== false;
  f.avisarNoChat.checked = c.avisarNoChat;
  f.textoDoAviso.value = c.textoDoAviso;
  f.chaveDoGemini.value = (await lerChaveDoGemini()) || '';
  f.automatico.checked = c.automatico !== false;
  f.automatico.disabled = !f.chaveDoGemini.value;
  $('#versao').textContent = `Versão ${nomeDaVersao()}`;
  $('#procurar-atualizacao').hidden = !atualizacaoConfigurada();
  $('#aviso-da-chave').textContent = avisoDaChave;
  $('#aviso-da-chave').hidden = !avisoDaChave;
  $('#ajustes').showModal();
  if (avisoDaChave) f.chaveDoGemini.focus();
}

async function salvarAjustes() {
  const f = $('#form-ajustes');
  const config = {
    ...estado.config,
    salvarNoPc: f.salvarNoPc.checked,
    copiaCompleta: f.copiaCompleta.checked,
    soLeveDepoisDeDias: f.soLeveDepoisDeDias.checked,
    automatico: f.automatico.checked,
    seuNome: f.seuNome.value.trim(),
    transcreverSozinho: f.transcreverSozinho.checked,
    avisarNoChat: f.avisarNoChat.checked,
    textoDoAviso: f.textoDoAviso.value.trim() || C.CONFIG_PADRAO.textoDoAviso,
  };
  estado.config = config;
  const chave = f.chaveDoGemini.value.replace(/\s+/g, '');
  const chaveMudou = chave !== ((await lerChaveDoGemini()) || '');
  await chrome.storage.local.set({ config });
  if (chaveMudou) await db.salvarAjuste('chave-do-gemini', chave);
  estado.temChave = Boolean(chave);
  if (chaveMudou && atual() && estado.ui) preencherAcoes(atual());
  aviso('Ajustes salvos.');
  if (chaveMudou && chave) conferirChaveSalva(chave);
  if (config.soLeveDepoisDeDias) chrome.runtime.sendMessage({ tipo: 'arrumar-espaco' }).catch(() => {});
}

// Avisa na hora se a chave foi colada errada (a consulta não envia áudio nem gasta).
async function conferirChaveSalva(chave) {
  try {
    await conferirChave(chave);
    aviso(`Ajustes salvos. O Gemini aceitou a chave${estado.config.automatico === false ? ': já dá para transcrever pelo áudio e resumir' : ': as próximas reuniões serão transcritas e resumidas sozinhas'}.`, 7000);
  } catch (e) {
    aviso(`Ajustes salvos, mas ${e?.message || e}.`, 12000);
  }
}

async function atualizarEspaco() {
  try {
    const { usage } = await navigator.storage.estimate();
    $('#espaco').textContent = `${C.formatarTamanho(usage || 0)} usados`;
  } catch {
    $('#espaco').textContent = '';
  }
}

// Uma cópia de teste traz "version_name" no manifest (ex.: "1.0.5 teste") para não ser confundida com a publicada.
function nomeDaVersao() {
  const m = chrome.runtime.getManifest();
  return m.version_name || m.version;
}

async function conferirFaixaDeAtualizacao() {
  const { atualizacao } = await chrome.storage.local.get('atualizacao');
  const instalada = chrome.runtime.getManifest().version;
  const tem = atualizacao && C.versaoMaior(atualizacao.versao, instalada);
  $('#faixa-atualizacao').hidden = !tem;
  if (tem) $('#texto-atualizacao').textContent = `Nova versão ${atualizacao.versao} do gravador disponível.`;
  // Botão ao lado da engrenagem: mostra a versão e procura atualização; com versão nova, leva a atualizar.
  const botao = $('#botao-atualizacao');
  botao.hidden = !atualizacaoConfigurada();
  botao.classList.toggle('tem-nova', Boolean(tem));
  $('#botao-atualizacao-texto').textContent = tem ? `Atualizar para ${atualizacao.versao}` : `Versão ${nomeDaVersao()}`;
  botao.title = tem ? `Instalar a versão ${atualizacao.versao} (você está na ${instalada})` : `Você está na versão ${instalada}. Clique para procurar atualização.`;
  botao.setAttribute('aria-label', botao.title);
}

async function procurarAtualizacaoAgora() {
  const botao = $('#botao-atualizacao');
  if (botao.classList.contains('procurando')) return;
  botao.classList.add('procurando');
  $('#botao-atualizacao-texto').textContent = 'Procurando…';
  const r = await chrome.runtime.sendMessage({ tipo: 'procurar-atualizacao' }).catch((e) => ({ ok: false, erro: String(e) }));
  botao.classList.remove('procurando');
  await conferirFaixaDeAtualizacao();
  if (!r?.ok) aviso(`Não consegui conferir: ${r?.erro || 'erro desconhecido'}`, 6000);
  else if (r.versao) location.href = 'atualizar.html';
  else aviso(`Você já está com a versão mais nova (${chrome.runtime.getManifest().version}).`);
}

// ---------------------------------------------------------- recarga

async function recarregar() {
  estado.conta = (await nuvem.lerSessao())?.email || '';
  estado.reunioes = await lerReunioes();
  estado.textos = null;
  if (estado.busca) await garantirTextos();
  renderLista();
  await atualizarDetalhe();
  mostrarFaixaDaLeve();
}

/** A pessoa conectou pelo CRM, noutra aba: a janela que pedia a conta segue sozinha. */
async function entrouPorFora() {
  await $('#compartilhar[open] form')?.aoEntrar?.();
  await conferirLeads();
}

/** De qual lead do CRM é cada reunião. Fica anotado nela, para aparecer também sem internet. */
async function conferirLeads() {
  const reunioes = estado.reunioes.filter((r) => r.codigo).slice(0, 200);
  if (!nuvem.SERVIDOR || !(await nuvem.lerSessao()) || !reunioes.length) return;
  const res = await nuvem.leadsDasReunioes(reunioes).catch(() => null);
  if (!res) return;
  estado.noCrm = res.noCrm;
  for (const [i, r] of reunioes.entries()) {
    const lead = res.leads[i];
    if (JSON.stringify(lead) !== JSON.stringify(r.lead || null)) await db.atualizarReuniao(r.id, ({ lead: _, ...x }) => (lead ? { ...x, lead } : x));
  }
  await recarregar();
}

let timerDeRecarga = null;
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.tipo !== 'mudou') return false;
  if (msg.entrou) entrouPorFora();
  clearTimeout(timerDeRecarga);
  timerDeRecarga = setTimeout(() => recarregar().then(atualizarEspaco), 300);
  return false;
});

chrome.storage.onChanged.addListener((mud, area) => {
  if (area !== 'local') return;
  if (mud.config) estado.config = { ...C.CONFIG_PADRAO, ...(mud.config.newValue || {}) };
  if (mud.atualizacao) conferirFaixaDeAtualizacao();
});

// ------------------------------------------------------------- início

let timerDaBusca = null;
$('#busca').addEventListener('input', (e) => {
  clearTimeout(timerDaBusca);
  timerDaBusca = setTimeout(async () => {
    estado.busca = e.target.value.trim();
    if (estado.busca) await garantirTextos();
    renderLista();
  }, 180);
});

$('#filtro-periodo').addEventListener('change', (e) => {
  estado.filtros.periodo = e.target.value;
  if (e.target.value === 'datas') setTimeout(() => $('#filtro-de').focus(), 0);
  renderLista();
});
$('#filtro-pessoa').addEventListener('change', (e) => {
  estado.filtros.pessoa = e.target.value;
  renderLista();
});
for (const [id, chave] of [['#filtro-de', 'de'], ['#filtro-ate', 'ate']]) {
  $(id).addEventListener('change', (e) => {
    estado.filtros[chave] = e.target.value;
    renderLista();
  });
}
$('#limpar-filtros').addEventListener('click', limparFiltros);

document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !/input|textarea/i.test(document.activeElement?.tagName || '')) {
    e.preventDefault();
    $('#busca').focus();
  }
});

// Fecha o menu "Mais" ao clicar fora dele.
document.addEventListener('click', (e) => {
  for (const d of document.querySelectorAll('details.mais[open]')) if (!d.contains(e.target)) d.open = false;
});

$('#abrir-ajustes').addEventListener('click', () => abrirAjustes());
$('#minha-area').href = nuvem.MINHA_AREA;
$('#minha-area').hidden = $('#abas-da-lista').hidden = !nuvem.SERVIDOR;
$('#aba-gravadas').addEventListener('click', () => trocarAba(false));
$('#aba-links').addEventListener('click', () => trocarAba(true));
// Voltou da página de um link: ele já pode estar em "Compartilhadas comigo".
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && vendoLinks()) buscarLinks();
});
$('#form-ajustes').salvarNoPc.addEventListener('change', (e) => {
  $('#form-ajustes').copiaCompleta.disabled = !e.target.checked;
});
$('#form-ajustes').chaveDoGemini.addEventListener('input', (e) => {
  $('#form-ajustes').automatico.disabled = !e.target.value.trim();
});
$('#importar').addEventListener('click', () => importar());
$('#ajustes').addEventListener('close', () => {
  if ($('#ajustes').returnValue === 'salvar') salvarAjustes();
});
$('#procurar-atualizacao').addEventListener('click', () => {
  $('#ajustes').close();
  procurarAtualizacaoAgora();
});
$('#botao-atualizacao').addEventListener('click', () => {
  if ($('#botao-atualizacao').classList.contains('tem-nova')) location.href = 'atualizar.html';
  else procurarAtualizacaoAgora();
});

window.addEventListener('hashchange', () => {
  const id = location.hash.slice(1);
  if (id && id !== estado.id) selecionar(id);
});

// Uma vez só, para quem já usava o gravador: a reunião de um lead aparece na ficha dele (1.0.14).
const NOVIDADE = 'novidadeDoLeadVista';
async function mostrarNovidade() {
  if (!nuvem.SERVIDOR || (await chrome.storage.local.get(NOVIDADE))[NOVIDADE]) return;
  const vista = () => chrome.storage.local.set({ [NOVIDADE]: true });
  if (!estado.reunioes.length) return vista(); // instalou agora: a tela de boas-vindas já explica
  $('#faixa-novidade').hidden = false;
  $('#novidade-entendi').onclick = () => (vista(), ($('#faixa-novidade').hidden = true));
}

async function iniciar() {
  const { config } = await chrome.storage.local.get('config');
  estado.config = { ...C.CONFIG_PADRAO, ...(config || {}) };
  estado.temChave = Boolean(await lerChaveDoGemini());
  await chrome.runtime.sendMessage({ tipo: 'conferir' }).catch(() => {});
  estado.conta = (await nuvem.lerSessao())?.email || '';
  estado.reunioes = await lerReunioes();
  renderLista();
  const doLink = location.hash.slice(1);
  const id = estado.reunioes.some((r) => r.id === doLink) ? doLink : params.has('boas-vindas') ? null : estado.reunioes[0]?.id;
  if (id) await selecionar(id);
  else renderBoasVindas();
  atualizarEspaco();
  conferirFaixaDeAtualizacao();
  mostrarFaixaDaLeve();
  mostrarNovidade();
  conferirLeads();
  if (params.get('atualizada')) aviso(`Gravador atualizado para a versão ${params.get('atualizada')}.`, 6000);
}

iniciar().catch((e) => {
  console.error(e);
  aviso(`Erro ao abrir as reuniões: ${e?.message || e}`, 10000);
});
