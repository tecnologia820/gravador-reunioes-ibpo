/*
 * Service worker do Gravador de Reuniões iBPO.
 *  - recebe da aba do Meet os pedaços da gravação e as falas, e guarda no banco local;
 *  - ao terminar, grava a duração no arquivo e salva uma cópia em Downloads/Reuniões iBPO;
 *  - fecha gravações que ficaram pela metade (aba ou Chrome fechados no meio);
 *  - depois de 3 dias, deixa só a versão leve do vídeo (desde a 1.0.4);
 *  - confere se há versão nova da extensão.
 */
import './lib/comum.js';
import * as db from './lib/db.js';
import { blobComDuracao } from './lib/webm.js';
import { atualizacaoConfigurada, buscarVersaoPublicada, eVersaoNova, versaoInstalada } from './lib/atualizacao.js';

const C = globalThis.GravadorComum;
const SEM_SINAL_MS = 2 * 60 * 1000; // gravação sem pedaço novo há 2 min = abandonada

// ------------------------------------------------------------------ ajustes

async function lerConfig() {
  const { config } = await chrome.storage.local.get('config');
  return { ...C.CONFIG_PADRAO, ...(config || {}) };
}

function abrirReunioes(id, extra = '') {
  return chrome.tabs.create({ url: chrome.runtime.getURL(`reunioes.html${extra}${id ? `#${id}` : ''}`) });
}

let avisoPendente = null;
function avisarTelas(id) {
  // A tela "Minhas reuniões" escuta para mostrar a transcrição ao vivo.
  if (avisoPendente) return;
  avisoPendente = setTimeout(() => {
    avisoPendente = null;
    chrome.runtime.sendMessage({ tipo: 'mudou', id }).catch(() => {});
  }, 1500);
}

function marcarAba(tabId, gravando) {
  if (tabId == null) return;
  chrome.action.setBadgeText({ tabId, text: gravando ? 'REC' : '' }).catch(() => {});
  if (gravando) chrome.action.setBadgeBackgroundColor({ tabId, color: '#d93025' }).catch(() => {});
}

function deBase64(texto) {
  const bin = atob(texto);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- gravação

async function registrarInicio(reuniao, retomando) {
  const existente = await db.lerReuniao(reuniao.id);
  if (existente) {
    if (retomando && existente.status !== 'pronta') {
      await db.salvarReuniao({ ...existente, status: 'gravando', ultimoSinalEm: Date.now() });
    }
    return;
  }
  await db.salvarReuniao({
    id: reuniao.id,
    titulo: reuniao.titulo || 'Reunião',
    codigo: reuniao.codigo || '',
    url: reuniao.url || '',
    inicio: reuniao.inicio || Date.now(),
    modo: reuniao.modo === 'audio' ? 'audio' : 'video',
    mime: reuniao.mime || 'video/webm',
    status: 'gravando',
    tamanho: 0,
    pedacos: 0,
    totalFalas: 0,
    participantes: [],
    avisos: reuniao.avisos || [],
    ultimoSinalEm: Date.now(),
  });
  avisarTelas(reuniao.id);
}

async function guardarPedaco(id, msg) {
  const bytes = deBase64(msg.dados);
  await db.salvarPedaco(id, msg.seq, new Blob([bytes], { type: msg.mime }));
  const agora = Date.now();
  await db.atualizarReuniao(id, (r) => ({
    ...r,
    tamanho: (r.tamanho || 0) + bytes.length,
    pedacos: Math.max(r.pedacos || 0, msg.seq + 1),
    // diagnóstico: o normal é um pedaço a cada 4 s; uma espera longa é vídeo preso na aba do Meet
    maiorEsperaEntrePedacosMs: Math.max(r.maiorEsperaEntrePedacosMs || 0, agora - (r.ultimoPedacoEm || r.inicio)),
    ultimoPedacoEm: agora,
    ultimoSinalEm: agora,
  }));
}

async function guardarPedacoLeve(id, msg) {
  const bytes = deBase64(msg.dados);
  await db.salvarPedacoLeve(id, msg.seq, new Blob([bytes], { type: msg.mime }));
  await db.atualizarReuniao(id, (r) => ({
    ...r,
    mimeLeve: msg.mime || r.mimeLeve,
    tamanhoLeve: (r.tamanhoLeve || 0) + bytes.length,
    ultimoSinalEm: Date.now(),
  }));
}

async function guardarFalas(id, falas) {
  if (!Array.isArray(falas) || !falas.length) return;
  const limpas = falas
    .filter((f) => Number.isFinite(f.id))
    .map((f) => ({
      id: f.id,
      quem: String(f.quem || '').slice(0, 120),
      texto: String(f.texto || '').slice(0, 20000),
      inicioMs: Math.max(0, Number(f.inicioMs) || 0),
      fimMs: Math.max(0, Number(f.fimMs) || 0),
    }));
  await db.salvarFalas(id, limpas);
  await db.atualizarReuniao(id, (r) => {
    const pessoas = new Set(r.participantes || []);
    for (const f of limpas) if (f.quem) pessoas.add(f.quem);
    const maior = limpas.reduce((m, f) => Math.max(m, f.id + 1), r.totalFalas || 0);
    return { ...r, participantes: [...pessoas], totalFalas: maior, ultimoSinalEm: Date.now() };
  });
  avisarTelas(id);
}

async function finalizar(id, { motivo, duracaoMs, titulo } = {}) {
  const r = await db.lerReuniao(id);
  if (!r || r.status === 'pronta') return r;
  const pedacos = await db.lerPedacos(id);
  const fim = Math.max(r.ultimoSinalEm || 0, r.inicio);
  const duracao = Number(duracaoMs) > 0 ? Number(duracaoMs) : Math.max(0, fim - r.inicio);

  if (pedacos.length && /webm/.test(r.mime) && duracao > 0) {
    const novo = await blobComDuracao(pedacos[0].blob, duracao);
    if (novo) await db.salvarPedaco(id, pedacos[0].seq, novo);
  }
  const leves = await db.lerPedacosLeves(id);
  if (leves.length && duracao > 0) {
    const novo = await blobComDuracao(leves[0].blob, duracao);
    if (novo) await db.salvarPedacoLeve(id, leves[0].seq, novo);
  }
  const falas = await db.lerFalas(id);
  const { config } = await chrome.storage.local.get('config').catch(() => ({}));
  const pessoas = C.participantes(falas);
  const pronta = await db.atualizarReuniao(id, (x) => ({
    ...x,
    titulo: tituloFinal(x, titulo, pessoas, config?.seuNome),
    status: 'pronta',
    fim: x.inicio + duracao,
    duracaoMs: duracao,
    motivoDoFim: motivo || 'parou',
    totalFalas: falas.length,
    participantes: pessoas,
    tamanho: pedacos.reduce((s, p) => s + (p.tamanho || p.blob.size || 0), 0),
    tamanhoLeve: leves.reduce((s, p) => s + (p.tamanho || p.blob.size || 0), 0),
    semMidia: !pedacos.length && !leves.length,
    soLeve: !pedacos.length && leves.length > 0,
  }));
  avisarTelas(id);
  return pronta;
}

// O nome do evento lido ao parar vale mais que o do começo (ele só aparece depois de entrar);
// sem ele, a reunião leva o nome de quem estava nela (ou a hora), não o código da sala.
// O que a pessoa escreveu nunca é trocado.
function tituloFinal(r, tituloAoParar, pessoas, seuNome) {
  if (r.tituloEditado || !C.tituloEhAutomatico(r.titulo, r.codigo)) return r.titulo;
  const visto = String(tituloAoParar || '').trim().slice(0, 200);
  if (visto && !C.tituloEhAutomatico(visto, r.codigo)) return visto;
  return C.tituloParaMostrar({ ...r, participantes: pessoas }, seuNome);
}

// Fecha o que ficou "gravando" sem sinal (aba ou Chrome fechados no meio).
async function fecharGravacoesSoltas() {
  const reunioes = await db.listarReunioes();
  const agora = Date.now();
  for (const r of reunioes) {
    if (r.status === 'gravando' && agora - (r.ultimoSinalEm || r.inicio) > SEM_SINAL_MS) {
      await finalizar(r.id, { motivo: 'interrompida' });
      await salvarNoPc(r.id).catch((e) => console.warn('[Gravador] cópia no PC', e));
    }
  }
}

// Depois de 3 dias, o vídeo completo sai e fica a versão leve (~20 vezes menor). A cópia em
// Downloads não muda. Reuniões gravadas antes da 1.0.4 não têm a leve e ficam como estão.
async function deixarSoALeveDasAntigas() {
  const config = await lerConfig();
  const agora = Date.now();
  let trocadas = 0;
  for (const r of await db.listarReunioes()) {
    if (!C.hojeFicaSoALeve(r, config, agora)) continue;
    await db.deixarSoALeve(r.id);
    trocadas++;
  }
  if (trocadas) chrome.runtime.sendMessage({ tipo: 'mudou' }).catch(() => {});
  return trocadas;
}

// --------------------------------------------------- cópia em Downloads

async function garantirOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['BLOBS'],
      justification: 'Montar o arquivo da reunião para salvar no computador.',
    });
  } catch (e) {
    if (!/single offscreen/i.test(String(e?.message))) throw e;
  }
}

function baixar(url, filename) {
  return chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
}

function extensaoDoArquivo(r) {
  return r.modo === 'audio' ? ' (áudio).webm' : '.webm';
}

async function salvarNoPc(id) {
  const cfg = await lerConfig();
  if (!cfg.salvarNoPc) return;
  const r = await db.lerReuniao(id);
  if (!r || r.status !== 'pronta') return;
  const base = `${C.PASTA_NO_PC}/${C.nomeDeArquivo(r.titulo, r.inicio)}`;

  const falas = await db.lerFalas(id);
  if (falas.length) {
    const texto = '\ufeff' + C.transcricaoEmTexto(r, falas);
    await baixar(`data:text/plain;charset=utf-8,${encodeURIComponent(texto)}`, `${base} - transcrição.txt`);
  }
  if (!r.semMidia) {
    await garantirOffscreen();
    const resposta = await chrome.runtime.sendMessage({ alvo: 'offscreen', tipo: 'montar', id, mime: r.mime });
    if (!resposta?.url) throw new Error(resposta?.erro || 'não montou o arquivo');
    const nome = `${base}${extensaoDoArquivo(r)}`;
    const downloadId = await baixar(resposta.url, nome);
    await db.atualizarReuniao(id, (x) => ({ ...x, downloadId, arquivoNoPc: nome }));
    avisarTelas(id);
  }
}

// Download terminado: se nenhum outro nosso está em andamento, fecha o offscreen
// (que segura o arquivo montado na memória).
chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state || delta.state.current === 'in_progress') return;
  if (!(await chrome.offscreen.hasDocument())) return;
  // "byExtensionId" não é filtro aceito pelo downloads.search (o Chrome recusa a consulta
  // inteira, de forma síncrona): busca os em andamento e filtra os nossos aqui.
  let andamento;
  try {
    andamento = (await chrome.downloads.search({ state: 'in_progress' })).filter((d) => d.byExtensionId === chrome.runtime.id);
  } catch {
    return; // sem saber, não fecha: fechar no meio de um download o interromperia
  }
  if (!andamento.length) chrome.offscreen.closeDocument().catch(() => {});
});

// ----------------------------------------------------- conexão com o Meet

chrome.runtime.onConnect.addListener((porta) => {
  if (porta.name !== 'gravacao') return;
  const tabId = porta.sender?.tab?.id;
  let reuniaoId = null;
  let encerrou = false;
  let fila = Promise.resolve();

  const responder = (msg) => {
    try {
      porta.postMessage(msg);
    } catch {
      /* a aba já foi embora */
    }
  };
  const enfileirar = (trabalho) => {
    fila = fila.then(trabalho).catch((e) => {
      console.error('[Gravador]', e);
      responder({ tipo: 'erro', mensagem: String(e?.message || e) });
    });
  };

  porta.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.tipo === 'inicio' || msg.tipo === 'retomar') {
      reuniaoId = msg.reuniao?.id;
      if (!reuniaoId) return;
      marcarAba(tabId, true);
      enfileirar(() => registrarInicio(msg.reuniao, msg.tipo === 'retomar'));
    } else if (msg.tipo === 'pedaco' && reuniaoId) {
      enfileirar(() => (msg.leve ? guardarPedacoLeve(reuniaoId, msg) : guardarPedaco(reuniaoId, msg)));
    } else if (msg.tipo === 'falas' && reuniaoId) {
      enfileirar(() => guardarFalas(reuniaoId, msg.falas));
    } else if (msg.tipo === 'legendas' && reuniaoId && C.SITUACOES_DAS_LEGENDAS.includes(msg.situacao)) {
      const id = reuniaoId;
      enfileirar(() => db.atualizarReuniao(id, (r) => ({ ...r, legendas: [...new Set([...(r.legendas || []), msg.situacao])] })));
    } else if (msg.tipo === 'fim' && reuniaoId) {
      encerrou = true;
      marcarAba(tabId, false);
      const id = reuniaoId;
      enfileirar(async () => {
        const r = await finalizar(id, { motivo: msg.motivo, duracaoMs: msg.duracaoMs, titulo: msg.titulo });
        responder({ tipo: 'salva', id, totalFalas: r?.totalFalas || 0 });
        await salvarNoPc(id).catch((e) => console.warn('[Gravador] cópia no PC', e));
      });
    }
  });

  porta.onDisconnect.addListener(() => {
    marcarAba(tabId, false);
    if (reuniaoId && !encerrou) {
      const id = reuniaoId;
      enfileirar(async () => {
        await finalizar(id, { motivo: 'aba-fechada' });
        await salvarNoPc(id).catch((e) => console.warn('[Gravador] cópia no PC', e));
      });
    }
  });
});

// --------------------------------------------------------- mensagens soltas

chrome.runtime.onMessage.addListener((msg, sender, responder) => {
  if (!msg || msg.alvo === 'offscreen') return false;
  if (msg.tipo === 'abrir-reunioes') {
    abrirReunioes(msg.id);
    return false;
  }
  if (msg.tipo === 'conferir') {
    fecharGravacoesSoltas()
      .then(() => responder({ ok: true }))
      .catch((e) => responder({ ok: false, erro: String(e?.message || e) }));
    return true;
  }
  if (msg.tipo === 'salvar-no-pc' && msg.id) {
    salvarNoPc(msg.id)
      .then(() => responder({ ok: true }))
      .catch((e) => responder({ ok: false, erro: String(e?.message || e) }));
    return true;
  }
  if (msg.tipo === 'arrumar-espaco') {
    deixarSoALeveDasAntigas()
      .then((n) => responder({ ok: true, trocadas: n }))
      .catch((e) => responder({ ok: false, erro: String(e?.message || e) }));
    return true;
  }
  if (msg.tipo === 'procurar-atualizacao') {
    procurarAtualizacao({ abrirTela: false })
      .then((v) => responder({ ok: true, versao: v }))
      .catch((e) => responder({ ok: false, erro: String(e?.message || e) }));
    return true;
  }
  return false;
});

chrome.action.onClicked.addListener(() => abrirReunioes());

// ------------------------------------------------------------- atualização

async function gravandoAgora() {
  const reunioes = await db.listarReunioes();
  return reunioes.some((r) => r.status === 'gravando' && Date.now() - (r.ultimoSinalEm || r.inicio) < SEM_SINAL_MS);
}

async function procurarAtualizacao({ abrirTela }) {
  if (!atualizacaoConfigurada()) return null;
  const v = await buscarVersaoPublicada();
  if (!v || !eVersaoNova(v)) {
    await chrome.storage.local.remove('atualizacao');
    return null;
  }
  const resumo = { versao: v.versao, notas: v.notas || '', vistaEm: Date.now() };
  await chrome.storage.local.set({ atualizacao: resumo });
  const { atualizacaoAbertaPara } = await chrome.storage.local.get('atualizacaoAbertaPara');
  // Abre a tela de atualização uma vez por versão, e nunca no meio de uma gravação.
  if (abrirTela && atualizacaoAbertaPara !== v.versao && !(await gravandoAgora())) {
    await chrome.storage.local.set({ atualizacaoAbertaPara: v.versao });
    await chrome.tabs.create({ url: chrome.runtime.getURL('atualizar.html') });
  }
  return resumo;
}

// Depois de recarregar pela atualização: deu certo ou a pessoa escolheu outra pasta?
async function conferirResultadoDaAtualizacao() {
  const { atualizandoPara } = await chrome.storage.local.get('atualizandoPara');
  if (!atualizandoPara) return;
  await chrome.storage.local.remove('atualizandoPara');
  if (atualizandoPara === versaoInstalada()) {
    await chrome.storage.local.remove('atualizacao');
    await abrirReunioes(null, `?atualizada=${encodeURIComponent(atualizandoPara)}`);
  } else {
    await chrome.tabs.create({ url: chrome.runtime.getURL('atualizar.html?erro=pasta') });
  }
}

chrome.alarms.onAlarm.addListener((alarme) => {
  if (alarme.name === 'procurar-atualizacao') procurarAtualizacao({ abrirTela: true }).catch((e) => console.warn('[Gravador] atualização', e));
  if (alarme.name === 'arrumar-espaco') deixarSoALeveDasAntigas().catch((e) => console.warn('[Gravador] versão leve', e));
});

async function aoIniciar() {
  await chrome.alarms.create('procurar-atualizacao', { delayInMinutes: 1, periodInMinutes: 360 });
  await chrome.alarms.create('arrumar-espaco', { delayInMinutes: 2, periodInMinutes: 180 });
  await conferirResultadoDaAtualizacao().catch(() => {});
  await fecharGravacoesSoltas().catch((e) => console.warn('[Gravador] gravações soltas', e));
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await aoIniciar();
  if (reason === 'install') abrirReunioes(null, '?boas-vindas=1');
});

chrome.runtime.onStartup.addListener(aoIniciar);
