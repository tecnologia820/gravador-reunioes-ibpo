/*
 * Tela "Minhas reuniões": lista as gravações deste computador, toca o vídeo
 * ou o áudio, mostra a transcrição sincronizada e exporta.
 * Tudo é lido do banco local da extensão (lib/db.js); nada sai do computador.
 */
import './lib/comum.js';
import * as db from './lib/db.js';
import { atualizacaoConfigurada } from './lib/atualizacao.js';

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
};

// ------------------------------------------------------------ ícones

const SVG = 'http://www.w3.org/2000/svg';
const ICONES = {
  video: 'M17 10.5V7a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11z',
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

function confirmar(titulo, texto, rotuloSim) {
  const d = $('#confirmar');
  $('#confirmar-titulo').textContent = titulo;
  $('#confirmar-texto').textContent = texto;
  $('#confirmar-sim').textContent = rotuloSim;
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
  return [r.titulo, (r.participantes || []).join(' '), estado.textos?.get(r.id) || ''].join(' ');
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

function itemDaLista(r) {
  let chip = null;
  if (r.status === 'gravando') chip = el('span', { class: 'chip chip-gravando', texto: 'Gravando' });
  else if (INCOMPLETA.has(r.motivoDoFim)) chip = el('span', { class: 'chip chip-alerta', texto: 'Incompleta' });
  const partes = [new Date(r.inicio).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })];
  if (r.status === 'pronta' && r.duracaoMs) partes.push(C.formatarDuracao(r.duracaoMs));
  const n = (r.participantes || []).length;
  if (n) partes.push(`${n} ${n === 1 ? 'pessoa' : 'pessoas'}`);
  const item = el(
    'button',
    { class: 'item', 'aria-current': String(r.id === estado.id), onclick: () => selecionar(r.id) },
    el('div', { class: 'item-topo' }, el('span', { class: 'item-titulo', texto: r.titulo, title: r.titulo }), chip),
    el('div', { class: 'item-meta' }, icone(r.modo === 'audio' ? 'mic' : 'video'), partes.join(' · ')),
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
  const lista = $('#lista');
  lista.replaceChildren();
  preencherPessoas();
  if (!estado.reunioes.length) {
    mostrarFiltros(0, 0);
    lista.append(el('div', { class: 'lista-vazia', texto: 'Nenhuma reunião gravada ainda.' }));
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
        el('p', { texto: 'Tudo fica salvo neste computador: o vídeo, a transcrição e uma cópia em Downloads › Reuniões iBPO.' }),
        el(
          'ol',
          { class: 'passos' },
          el('li', {}, el('div', {}, el('strong', { texto: 'Entre numa reunião do Google Meet' }), el('span', { texto: 'Quando você estiver na chamada, o botão da iBPO aparece no canto de baixo, à esquerda (dá para arrastar).' }))),
          el(
            'li',
            {},
            el(
              'div',
              {},
              el('strong', {}, 'Clique em ', el('span', { class: 'botao-gravar-exemplo', texto: 'Gravar' })),
              el('span', { texto: 'O Chrome pergunta se pode compartilhar esta guia: deixe ligado “Compartilhar áudio da guia” e clique em Compartilhar. As legendas do Meet são ligadas sozinhas, porque a transcrição sai delas.' }),
            ),
          ),
          el('li', {}, el('div', {}, el('strong', { texto: 'Saia da reunião quando terminar' }), el('span', { texto: 'A gravação para sozinha e aparece aqui, com a transcrição, quem falou e em que minuto.' }))),
        ),
        el(
          'div',
          { class: 'dica' },
          icone('dica'),
          el('span', { texto: 'Avise os participantes que a reunião está sendo gravada. Ao começar a gravar, o balão do gravador tem o botão “Avisar no chat”, que escreve esse aviso no Meet para você (dá para deixar automático nos Ajustes).' }),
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
  ui.arquivo = el('div');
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
      el('div', { class: 'det-esquerda' }, ui.faixas, ui.midia, ui.acoes, ui.arquivo),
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
  if (r.status === 'gravando') meta.push(el('span', { class: 'chip chip-gravando', texto: 'Gravando agora' }));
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
    meta.push(el('span', {}, icone(r.modo === 'audio' ? 'mic' : 'video'), r.modo === 'audio' ? 'Só áudio' : 'Vídeo e áudio'));
  }
  ui.meta.replaceChildren(...meta);
  ui.pessoas.replaceChildren(
    ...(r.participantes || []).map((p) => el('span', { class: `pessoa cor-${C.corDaPessoa(p)}` }, el('span', { class: 'avatar', texto: C.iniciais(p) }), p)),
  );
}

function preencherFaixas(r) {
  const faixas = [];
  if (r.motivoDoFim === 'aba-fechada' || r.motivoDoFim === 'interrompida') {
    faixas.push('A aba do Meet (ou o Chrome) foi fechada antes de parar a gravação: ela vai até onde chegou.');
  }
  if (r.motivoDoFim === 'erro') faixas.push('A gravação parou por um erro do navegador: ela vai até onde chegou.');
  if ((r.avisos || []).includes('sem-microfone')) faixas.push('Gravada sem o seu microfone: a sua voz pode não estar no arquivo (a transcrição tem todo mundo).');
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
    caixa.replaceChildren(avisoDeMidia('Gravando agora', 'O vídeo aparece aqui quando a reunião terminar. A transcrição ao lado já vai sendo preenchida.'));
    return;
  }
  if (r.semMidia) {
    caixa.replaceChildren(
      avisoDeMidia(
        'Sem vídeo nesta tela',
        r.arquivoNoPc ? 'O arquivo foi tirado daqui para liberar espaço; a cópia está em Downloads › Reuniões iBPO.' : 'Esta reunião ficou só com a transcrição.',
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
  const acoes = [
    botao('copiar', 'Copiar transcrição', () => copiar(C.transcricaoEmTexto(r, estado.falas), 'Transcrição copiada.'), !temFalas),
    botao('ia', 'Copiar para resumir na I.A.', () => copiar(C.pedidoDeResumo(r, estado.falas), 'Copiado com o pedido de resumo. Cole no ChatGPT, Claude ou Gemini.'), !temFalas),
    botao('baixar', 'Baixar transcrição', () => baixarTranscricao(r), !temFalas),
  ];
  if (pronta && !r.semMidia) acoes.push(botao('baixar', r.modo === 'audio' ? 'Baixar áudio' : 'Baixar vídeo', () => baixarMidia(r)));
  if (r.downloadId != null) acoes.push(botao('pasta', 'Mostrar na pasta', () => mostrarNaPasta(r)));
  if (pronta) acoes.push(menuMais(r));
  ui.acoes.replaceChildren(...acoes);
  ui.arquivo.replaceChildren(
    ...(r.arquivoNoPc ? [el('div', { class: 'arquivo-no-pc' }, icone('certo'), `Cópia salva em Downloads/${r.arquivoNoPc}`)] : []),
  );
}

function menuMais(r) {
  const detalhes = el('details', { class: 'mais' });
  const fechar = () => (detalhes.open = false);
  const itens = [];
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

// Parte da tela em que o elemento aparece: a janela recortada por cada painel que esconde o que
// passa da borda (a coluna do vídeo na tela larga, o corpo da reunião na estreita).
function areaVisivel(elemento) {
  const a = { esquerda: 0, cima: 0, direita: innerWidth, baixo: innerHeight };
  for (let p = elemento.parentElement; p && p !== document.body; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
    const r = p.getBoundingClientRect();
    a.esquerda = Math.max(a.esquerda, r.left);
    a.cima = Math.max(a.cima, r.top);
    a.direita = Math.min(a.direita, r.right);
    a.baixo = Math.min(a.baixo, r.bottom);
  }
  return a;
}

// O menu abre para o lado e para a direção em que cabe inteiro (era o que cortava "Liberar
// espaço" e "Apagar reunião" com o "Mais" à esquerda). Se não couber nem embaixo nem em cima,
// abre embaixo e a tela rola até ele.
function posicionarMenu(detalhes) {
  const menu = detalhes.querySelector('.menu');
  if (!menu) return;
  menu.classList.remove('a-direita', 'para-cima');
  const area = areaVisivel(detalhes);
  const botao = detalhes.getBoundingClientRect();
  const { width, height } = menu.getBoundingClientRect();
  if (botao.left + width > area.direita - 8 && botao.right - width >= area.esquerda + 8) menu.classList.add('a-direita');
  const cabeEmbaixo = botao.bottom + 6 + height <= area.baixo - 8;
  if (!cabeEmbaixo && botao.top - 6 - height >= area.cima + 8) menu.classList.add('para-cima');
  else if (!cabeEmbaixo) menu.scrollIntoView({ block: 'nearest' });
}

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
  const i = m.paused && m.currentTime === 0 ? -1 : falaAtualIndice(m.currentTime * 1000 + 300);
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
  m.currentTime = Math.max(0, ms / 1000 - 0.5);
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
    : `${estado.falas.length} ${estado.falas.length === 1 ? 'fala' : 'falas'}`;
  estado.itensDeFala = [];
  falaDestacada = null;

  if (!estado.falas.length) {
    lista.replaceChildren(
      el(
        'li',
        { class: 'transcricao-vazia' },
        el('strong', { texto: r?.status === 'gravando' ? 'Aguardando as primeiras falas…' : 'Nenhuma fala transcrita' }),
        'A transcrição sai das legendas do Meet. Elas precisam estar ligadas (botão “CC” ou tecla C) e no idioma certo.',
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
    const li = el(
      'li',
      { class: `fala cor-${C.corDaPessoa(f.quem)}${continua ? ' continua' : ''}${podeTocar ? ' clicavel' : ''}` },
      el('span', { class: 'avatar', texto: C.iniciais(f.quem) }),
      el(
        'div',
        {},
        el('div', { class: 'fala-cabeca' }, el('span', { class: 'fala-quem-nome', texto: f.quem }), el('button', { class: 'tempo', type: 'button', texto: tempo, title: 'Ir para este momento' })),
        el('p', { 'data-tempo': tempo }, busca ? marcar(f.texto, busca) : f.texto),
      ),
    );
    li.addEventListener('click', () => {
      if (window.getSelection()?.toString()) return; // selecionando texto para copiar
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
  preencherCabecalho(r);
  preencherFaixas(r);
  preencherAcoes(r);
  renderFalas();
  if (mudou || estado.midiaDe !== id) await carregarMidia(r);
}

// Atualização ao vivo (gravação em andamento) ou depois de terminar.
async function atualizarDetalhe() {
  const r = atual();
  if (!r || !estado.ui) return;
  estado.falas = await db.lerFalas(r.id);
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
  aviso('Título salvo.');
}

async function baixarBlob(blob, nome) {
  const url = URL.createObjectURL(blob);
  try {
    const id = await chrome.downloads.download({ url, filename: `${C.PASTA_NO_PC}/${nome}`, conflictAction: 'uniquify', saveAs: false });
    const ouvir = (d) => {
      if (d.id === id && d.state && d.state.current !== 'in_progress') {
        URL.revokeObjectURL(url);
        chrome.downloads.onChanged.removeListener(ouvir);
      }
    };
    chrome.downloads.onChanged.addListener(ouvir);
    return id;
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

async function baixarTranscricao(r) {
  const texto = '\ufeff' + C.transcricaoEmTexto(r, estado.falas);
  await baixarBlob(new Blob([texto], { type: 'text/plain;charset=utf-8' }), `${C.nomeDeArquivo(r.titulo, r.inicio)} - transcrição.txt`);
  aviso('Transcrição salva em Downloads › Reuniões iBPO.');
}

// O vídeo completo enquanto ele existir; depois, a versão leve.
async function arquivoParaTocar(r) {
  if (!r.soLeve) {
    const completo = await db.arquivoDaReuniao(r.id, r.mime);
    if (completo) return completo;
  }
  return db.arquivoLeve(r.id, r.mimeLeve);
}

async function baixarMidia(r) {
  aviso('Montando o arquivo…', 2000);
  const blob = await arquivoParaTocar(r);
  if (!blob) return aviso('Não há arquivo guardado para esta reunião.');
  const nome = `${C.nomeDeArquivo(r.titulo, r.inicio)}${r.modo === 'audio' ? ' (áudio)' : r.soLeve ? ' (versão leve)' : ''}.webm`;
  const downloadId = await baixarBlob(blob, nome);
  await db.atualizarReuniao(r.id, (x) => ({ ...x, downloadId, arquivoNoPc: `${C.PASTA_NO_PC}/${nome}` }));
  Object.assign(r, { downloadId, arquivoNoPc: `${C.PASTA_NO_PC}/${nome}` });
  preencherAcoes(r);
  aviso('Arquivo salvo em Downloads › Reuniões iBPO.');
}

async function mostrarNaPasta(r) {
  const [d] = await chrome.downloads.search({ id: r.downloadId }).catch(() => []);
  if (d && d.exists !== false && d.state === 'complete') chrome.downloads.show(r.downloadId);
  else aviso(`O arquivo não está mais em Downloads. Use “${r.modo === 'audio' ? 'Baixar áudio' : 'Baixar vídeo'}” para salvar de novo.`, 6000);
}

async function liberarEspaco(r) {
  const semCopia = !r.arquivoNoPc;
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
  const semCopia = !r.arquivoNoPc;
  const ok = await confirmar(
    'Deixar só a versão leve?',
    `O vídeo completo (${C.formatarTamanho(r.tamanho)}) sai desta tela e fica a versão leve (${C.formatarTamanho(r.tamanhoLeve)}): 540p e 3 quadros por segundo, com o mesmo áudio. ${
      semCopia ? 'Esta reunião não tem cópia em Downloads: se quiser guardar o vídeo completo, baixe antes.' : 'A cópia completa em Downloads › Reuniões iBPO continua no computador.'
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
  const ok = await confirmar(
    'Apagar esta reunião?',
    `“${r.titulo}” some desta lista, com a gravação e a transcrição. Isso não tem volta. Os arquivos que já estão em Downloads continuam no computador.`,
    'Apagar',
  );
  if (!ok) return;
  await db.apagarReuniao(r.id);
  liberarMidia();
  estado.id = null;
  estado.textos = null;
  estado.reunioes = await lerReunioes();
  renderLista();
  if (estado.reunioes[0]) await selecionar(estado.reunioes[0].id);
  else renderBoasVindas();
  aviso('Reunião apagada.');
  atualizarEspaco();
}

// ------------------------------------------------------------ ajustes

async function abrirAjustes() {
  const f = $('#form-ajustes');
  const c = estado.config;
  f.salvarNoPc.checked = c.salvarNoPc;
  f.soLeveDepoisDeDias.checked = c.soLeveDepoisDeDias !== false;
  f.seuNome.value = c.seuNome;
  f.avisarNoChat.checked = c.avisarNoChat;
  f.textoDoAviso.value = c.textoDoAviso;
  $('#versao').textContent = `Versão ${chrome.runtime.getManifest().version}`;
  $('#procurar-atualizacao').hidden = !atualizacaoConfigurada();
  $('#ajustes').showModal();
}

async function salvarAjustes() {
  const f = $('#form-ajustes');
  const config = {
    ...estado.config,
    salvarNoPc: f.salvarNoPc.checked,
    soLeveDepoisDeDias: f.soLeveDepoisDeDias.checked,
    seuNome: f.seuNome.value.trim(),
    avisarNoChat: f.avisarNoChat.checked,
    textoDoAviso: f.textoDoAviso.value.trim() || C.CONFIG_PADRAO.textoDoAviso,
  };
  estado.config = config;
  await chrome.storage.local.set({ config });
  aviso('Ajustes salvos.');
  if (config.soLeveDepoisDeDias) chrome.runtime.sendMessage({ tipo: 'arrumar-espaco' }).catch(() => {});
}

async function atualizarEspaco() {
  try {
    const { usage } = await navigator.storage.estimate();
    $('#espaco').textContent = `${C.formatarTamanho(usage || 0)} usados`;
  } catch {
    $('#espaco').textContent = '';
  }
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
  $('#botao-atualizacao-texto').textContent = tem ? `Atualizar para ${atualizacao.versao}` : `Versão ${instalada}`;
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
  estado.reunioes = await lerReunioes();
  estado.textos = null;
  if (estado.busca) await garantirTextos();
  renderLista();
  await atualizarDetalhe();
}

let timerDeRecarga = null;
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.tipo !== 'mudou') return false;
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

$('#abrir-ajustes').addEventListener('click', abrirAjustes);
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

async function iniciar() {
  const { config } = await chrome.storage.local.get('config');
  estado.config = { ...C.CONFIG_PADRAO, ...(config || {}) };
  await chrome.runtime.sendMessage({ tipo: 'conferir' }).catch(() => {});
  estado.reunioes = await lerReunioes();
  renderLista();
  const doLink = location.hash.slice(1);
  const id = estado.reunioes.some((r) => r.id === doLink) ? doLink : params.has('boas-vindas') ? null : estado.reunioes[0]?.id;
  if (id) await selecionar(id);
  else renderBoasVindas();
  atualizarEspaco();
  conferirFaixaDeAtualizacao();
  if (params.get('atualizada')) aviso(`Gravador atualizado para a versão ${params.get('atualizada')}.`, 6000);
}

iniciar().catch((e) => {
  console.error(e);
  aviso(`Erro ao abrir as reuniões: ${e?.message || e}`, 10000);
});
