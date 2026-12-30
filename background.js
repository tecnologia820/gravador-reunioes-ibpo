/*
 * Service worker do Gravador de Reuniões iBPO.
 *  - recebe da aba do Meet os pedaços da gravação e as falas, e guarda no banco local (desde a 1.0.17,
 *    a transcrição começa sozinha: a reunião pode ter só as falas, e o vídeo pode entrar no meio dela);
 *  - ao terminar, grava a duração no arquivo e salva as cópias em Downloads/Reuniões iBPO,
 *    recomeçando sozinho a que parar no meio (desde a 1.0.7);
 *  - fecha gravações que ficaram pela metade (aba ou Chrome fechados no meio);
 *  - para quem tem a chave do Gemini, pede a transcrição pelo áudio e o resumo (desde a 1.0.9);
 *  - manda a transcrição e o resumo para a nuvem da iBPO, com a conta da pessoa (desde a 1.0.13);
 *  - depois de 3 dias, deixa só a versão leve do vídeo (desde a 1.0.4);
 *  - confere se há versão nova da extensão.
 */
import './lib/comum.js';
import * as automatico from './lib/automatico.js';
import * as copias from './lib/copias.js';
import * as db from './lib/db.js';
import * as naNuvem from './lib/na-nuvem.js';
import * as nuvem from './lib/nuvem.js';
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

function marcarAba(tabId, modo) {
  if (tabId == null) return;
  chrome.action.setBadgeText({ tabId, text: modo === 'texto' ? 'TXT' : modo ? 'REC' : '' }).catch(() => {});
  if (modo) chrome.action.setBadgeBackgroundColor({ tabId, color: modo === 'texto' ? '#1a73e8' : '#d93025' }).catch(() => {});
}

function deBase64(texto) {
  const bin = atob(texto);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- gravação

/** A que tem só o texto continua a mesma depois de recarregar a página, cair ou o computador dormir. */
const seguir = (r) => ({ ...r, ...(r.status === 'pronta' && r.modo === 'texto' ? { status: 'gravando', fim: undefined, motivoDoFim: undefined, automatico: undefined } : {}), ultimoSinalEm: Date.now() });

async function transcricaoDaSala(sala) {
  const abertas = (await db.listarReunioes()).filter((r) => C.podeContinuar(r, sala));
  const r = abertas.sort((a, b) => b.inicio - a.inicio)[0];
  if (!r) return null;
  const falas = await db.lerFalas(r.id);
  return { id: r.id, inicio: r.inicio, proximaFala: falas.reduce((m, f) => Math.max(m, f.id + 1), 0) };
}

/** A pessoa clicou em Gravar no meio da transcrição: o vídeo entra na mesma reunião. */
async function entrarVideo(reuniao) {
  const agora = Date.now();
  await db.atualizarReuniao(reuniao.id, (r) => ({ ...seguir(r), modo: 'video', mime: reuniao.mime || 'video/webm', videoDesdeMs: Math.max(0, Number(reuniao.videoDesdeMs) || 0), avisos: reuniao.avisos || [], ultimoPedacoEm: agora }));
  avisarTelas(reuniao.id);
}

async function registrarInicio(reuniao, retomando) {
  const existente = await db.lerReuniao(reuniao.id);
  if (existente) {
    if (retomando && existente.modo === 'texto') {
      await db.atualizarReuniao(reuniao.id, seguir);
      avisarTelas(reuniao.id);
    } else if (retomando && existente.status !== 'pronta') {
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
    modo: ['audio', 'texto'].includes(reuniao.modo) ? reuniao.modo : 'video',
    mime: reuniao.modo === 'texto' ? '' : reuniao.mime || 'video/webm',
    ...(reuniao.videoDesdeMs > 0 ? { videoDesdeMs: reuniao.videoDesdeMs } : {}),
    status: 'gravando',
    tamanho: 0,
    pedacos: 0,
    totalFalas: 0,
    participantes: [],
    avisos: reuniao.avisos || [],
    ultimoSinalEm: Date.now(),
    ...(nuvem.SERVIDOR ? { nuvem: naNuvem.nuvemAoComecar() } : {}), // a que já estava sendo gravada na versão antiga não vai sozinha
  });
  avisarTelas(reuniao.id);
  if (reuniao.codigo) lembrarLead(reuniao.id).catch(() => {}); // sem conta ou sem internet, a tela confere depois
}

/** Anota de qual lead do CRM é a reunião: o compromisso dele tem o link desta sala. */
async function lembrarLead(id) {
  const r = await db.lerReuniao(id);
  const [lead] = (await nuvem.leadsDasReunioes([r])).leads;
  if (lead) await db.atualizarReuniao(id, (x) => ({ ...x, lead }));
  avisarTelas(id);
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
    return { ...seguir(r), participantes: [...pessoas], totalFalas: maior };
  });
  avisarTelas(id);
}

async function finalizar(id, { motivo, duracaoMs, titulo } = {}) {
  const r = await db.lerReuniao(id);
  if (!r || r.status === 'pronta') return r;
  const pedacos = await db.lerPedacos(id);
  const fim = Math.max(r.ultimoSinalEm || 0, r.inicio);
  const duracao = Number(duracaoMs) > 0 ? Number(duracaoMs) : Math.max(0, fim - r.inicio);
  const doVideo = C.duracaoDoVideo({ duracaoMs: duracao, videoDesdeMs: r.videoDesdeMs });
  const dispensou = motivo === 'dispensou'; // "Não transcrever": o que já havia não sai daqui sozinho

  if (pedacos.length && /webm/.test(r.mime) && doVideo > 0) {
    const novo = await blobComDuracao(pedacos[0].blob, doVideo);
    if (novo) await db.salvarPedaco(id, pedacos[0].seq, novo);
  }
  const leves = await db.lerPedacosLeves(id);
  if (leves.length && doVideo > 0) {
    const novo = await blobComDuracao(leves[0].blob, doVideo);
    if (novo) await db.salvarPedacoLeve(id, leves[0].seq, novo);
  }
  const falas = await db.lerFalas(id);
  const config = await lerConfig().catch(() => C.CONFIG_PADRAO);
  const temChave = Boolean(await db.lerAjuste('chave-do-gemini').catch(() => null));
  const pessoas = C.participantes(falas);
  const terminada = (x) => ({
    ...x,
    titulo: tituloFinal(x, titulo, pessoas, config.seuNome),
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
  });
  // as cópias são marcadas junto: se tudo fechar agora, elas saem na próxima abertura
  const pronta = await db.atualizarReuniao(id, (x) => {
    const nova = terminada(x);
    return {
      ...nova,
      copias: dispensou ? nova.copias : copias.copiasAoTerminar(nova, config),
      automatico: dispensou ? undefined : automatico.automaticoAoTerminar(nova, config, temChave),
      ...(nova.nuvem ? { nuvem: dispensou ? naNuvem.escolher(nova.nuvem, false) : naNuvem.nuvemAoTerminar(nova) } : {}),
    };
  });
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

// -------------------------------------------------- cópias em Downloads
// As regras estão em lib/copias.js. Aqui: um arquivo por vez, com a situação gravada no banco a
// cada passo, porque o Chrome encerra este service worker quando quer e a pessoa pode fechar o
// navegador no meio. Tudo recomeça por continuarCopias().

let filaDeCopias = null;
let copiarDeNovo = false;
const canceladasAgora = new Set();

function continuarCopias() {
  if (filaDeCopias) {
    copiarDeNovo = true;
    return filaDeCopias;
  }
  filaDeCopias = passoDasCopias()
    .catch((e) => console.warn('[Gravador] cópia no PC', e))
    .finally(() => {
      filaDeCopias = null;
      if (!copiarDeNovo) return;
      copiarDeNovo = false;
      continuarCopias();
    });
  return filaDeCopias;
}

async function marcarCopia(id, parte, mudar) {
  const r = await db.atualizarReuniao(id, (x) => {
    const c = x.copias?.[parte];
    return c ? { ...x, copias: { ...x.copias, [parte]: mudar(c) } } : x;
  });
  avisarTelas(id);
  return r;
}

async function marcarPronta(r, parte, c, item) {
  const arquivo = String(item?.filename || '').split(/[\\/]/).pop();
  const nome = arquivo ? `${C.PASTA_NO_PC}/${arquivo}` : c.nome;
  await db.atualizarReuniao(r.id, (x) => {
    if (!x.copias?.[parte]) return x;
    const nova = { ...x, copias: { ...x.copias, [parte]: { estado: 'pronta', nome, downloadId: c.downloadId, em: Date.now() } } };
    // "Mostrar na pasta" aponta para o vídeo completo; o leve só vale enquanto ele não chega
    if (parte === 'transcricao') nova.arquivoDaTranscricao = nome;
    if (parte === 'completo' || (parte === 'leve' && !copias.temCopia(x, 'completo'))) Object.assign(nova, { downloadId: c.downloadId, arquivoNoPc: nome });
    return nova;
  });
  avisarTelas(r.id);
}

async function marcarParada(id, parte, c, erro) {
  // tira da lista de downloads do navegador a tentativa que não vingou
  if (c.downloadId != null) await chrome.downloads.erase({ id: c.downloadId }).catch(() => {});
  await marcarCopia(id, parte, (x) => copias.depoisDeParar(x, erro));
}

function falarComOffscreen(msg) {
  return chrome.runtime.sendMessage({ alvo: 'offscreen', ...msg });
}

async function passoDasCopias() {
  // 1. Confere o que estava em andamento (este service worker pode ter dormido no meio).
  let ocupado = false;
  for (const r of await db.listarReunioes()) {
    for (const parte of copias.PARTES) {
      const c = r.copias?.[parte];
      if (c?.estado === 'montando') {
        if (Date.now() - c.em < copias.MONTANDO_NO_MAXIMO_MS && (await chrome.offscreen.hasDocument())) ocupado = true;
        else await marcarParada(r.id, parte, c, 'montagem interrompida');
      } else if (c?.estado === 'baixando') {
        const [item] = await chrome.downloads.search({ id: c.downloadId });
        if (item?.state === 'in_progress' || canceladasAgora.has(c.downloadId)) {
          ocupado = true;
          continue;
        }
        if (c.url) falarComOffscreen({ tipo: 'soltar', url: c.url }).catch(() => {});
        if (item?.state === 'complete') await marcarPronta(r, parte, c, item);
        else await marcarParada(r.id, parte, c, item?.error);
      }
    }
  }
  // 2. Começa a próxima.
  const reunioes = await db.listarReunioes();
  const proxima = ocupado ? null : copias.proximaCopia(reunioes, { gravando: await gravandoAgora({ soVideo: true }) });
  if (proxima) await comecarCopia(proxima.id, proxima.parte);
  // 3. Enquanto faltar alguma, um alarme garante que ela não fica esquecida.
  if (proxima || reunioes.some(copias.algumaAtiva)) {
    if (!(await chrome.alarms.get('copias'))) await chrome.alarms.create('copias', { delayInMinutes: 0.5, periodInMinutes: 0.5 });
  } else {
    await chrome.alarms.clear('copias');
  }
  // 4. O documento invisível só fecha sem nada em andamento: fechado no meio da montagem, o
  // vídeo nunca chegava a Downloads (era o que acontecia nos computadores lentos até a 1.0.6).
  // A transcrição pelo áudio usa o mesmo documento.
  const transcrevendo = (await db.listarReunioes()).some((r) => r.automatico?.estado === 'fazendo');
  if (!ocupado && !proxima && !transcrevendo && (await chrome.offscreen.hasDocument())) await chrome.offscreen.closeDocument().catch(() => {});
}

// ----------------------------------- transcrição e resumo sozinhos (Gemini)
// As regras estão em lib/automatico.js; quem trabalha é o documento invisível, porque o Chrome
// encerra este service worker antes de o Gemini terminar de ouvir uma reunião longa.

let filaDoAutomatico = Promise.resolve();

function continuarAutomatico() {
  filaDoAutomatico = filaDoAutomatico
    .then(passoDoAutomatico)
    .catch((e) => console.warn('[Gravador] resumo', e))
    .then(() => void continuarNuvem()); // a transcrição que vai para a nuvem pode estar esperando esta
  return filaDoAutomatico;
}

async function marcarAutomatico(id, mudar) {
  await db.atualizarReuniao(id, (x) => (x.automatico ? { ...x, automatico: mudar(x.automatico) } : x));
  avisarTelas(id);
}

async function passoDoAutomatico() {
  // 1. O que parou no meio (navegador fechado, documento encerrado) volta para a fila.
  for (const r of await db.listarReunioes()) {
    if (r.automatico?.estado !== 'fazendo') continue;
    if (await chrome.offscreen.hasDocument()) {
      // Documento aberto e sem sinal há muito tempo: o computador dormiu. Quem já está fazendo continua (não é uma tentativa nova).
      if (Date.now() - r.automatico.em >= automatico.SEM_SINAL_MS) await comecarAutomatico(r.id);
    } else await marcarAutomatico(r.id, (a) => automatico.depoisDeFalhar(a, 'parou no meio', { cortado: true }));
  }
  // 2. Começa a próxima. 3. Enquanto houver alguma esperando a vez, um alarme volta aqui.
  const id = automatico.proximaAutomatica(await db.listarReunioes());
  if (id) await comecarAutomatico(id);
  if ((await db.listarReunioes()).some(automatico.automaticoAtivo)) {
    if (!(await chrome.alarms.get('automatico'))) await chrome.alarms.create('automatico', { delayInMinutes: 1, periodInMinutes: 1 });
  } else {
    await chrome.alarms.clear('automatico');
  }
}

async function comecarAutomatico(id) {
  // marcado antes de abrir o documento: assim as cópias não o fecham
  await marcarAutomatico(id, (a) => ({ ...a, estado: 'fazendo', etapa: 'transcrevendo', em: Date.now() }));
  try {
    await garantirOffscreen();
    const ok = await falarComOffscreen({ tipo: 'automatico', id });
    if (!ok?.recebido) throw new Error('não começou');
  } catch (e) {
    await marcarAutomatico(id, (a) => automatico.depoisDeFalhar(a, String(e?.message || e)));
  }
}

/** Botão "Tentar de novo" do resumo. */
async function pedirAutomatico(id) {
  await marcarAutomatico(id, (a) => (a.estado === 'fazendo' ? a : { estado: 'pendente', tentativas: 0 }));
  await continuarAutomatico();
}

async function aoAcabarAutomatico({ id, erro, definitivo, chave }) {
  const config = await lerConfig();
  await db.atualizarReuniao(id, (x) => {
    if (!x.automatico) return x;
    const nova = { ...x, automatico: erro ? automatico.depoisDeFalhar(x.automatico, erro, { definitivo, chave }) : { estado: 'pronto' } };
    // sem legendas, a transcrição só passou a existir agora
    if (config.salvarNoPc && x.copias && !x.copias.transcricao && copias.temFonte(nova, 'transcricao')) nova.copias = { ...x.copias, transcricao: copias.copiaNova() };
    return nova;
  });
  avisarTelas(id);
  await continuarAutomatico();
  await continuarCopias(); // salva a transcrição que esperava e fecha o documento se não houver mais nada
}

// --------------------------------- transcrição e resumo na nuvem da iBPO
// As regras estão em lib/na-nuvem.js. O envio é pequeno (só texto) e sai daqui mesmo.

let filaDaNuvem = Promise.resolve();

function continuarNuvem() {
  filaDaNuvem = filaDaNuvem.then(passoDaNuvem).catch((e) => console.warn('[Gravador] nuvem', e));
  return filaDaNuvem;
}

async function marcarNuvem(id, mudar) {
  const r = await db.atualizarReuniao(id, (x) => (x.nuvem ? { ...x, nuvem: mudar(x.nuvem, x) } : x));
  avisarTelas(id);
  return r;
}

async function passoDaNuvem() {
  if (!nuvem.SERVIDOR) return;
  for (;;) {
    const conta = (await nuvem.lerSessao())?.email;
    const reunioes = [...(await db.listarReunioes()), ...(await db.listarApagadas())];
    const r = naNuvem.proximaDaNuvem(reunioes, conta);
    if (r) {
      await chrome.alarms.create('nuvem', { delayInMinutes: 1 }); // se o Chrome encerrar isto no meio
      await (r.nuvem.estado === 'fora' ? tirarDaNuvem(r) : guardarNaNuvem(r, conta));
      continue;
    }
    const quando = naNuvem.quandoVoltar(reunioes, conta);
    if (quando) await chrome.alarms.create('nuvem', { when: Math.max(quando, Date.now() + 30_000) });
    else await chrome.alarms.clear('nuvem');
    return;
  }
}

async function guardarNaNuvem(r, conta) {
  const titulo = C.tituloParaMostrar(r, (await lerConfig()).seuNome); // o mesmo que a lista mostra
  try {
    // marcado antes de ir: se a resposta não chegar, dá para saber que pode haver algo lá
    const indo = await marcarNuvem(r.id, (n) => (n.estado === 'fora' ? n : { ...n, conta }));
    if (indo?.nuvem.escolha !== r.nuvem.escolha || indo.nuvem.estado === 'fora') return; // a pessoa apagou, ou acabou de escolher outra coisa
    await nuvem.guardarTranscricao(r, await db.lerFalas(r.id), { titulo, conta });
    await marcarNuvem(r.id, (n) => (n.escolha !== r.nuvem.escolha ? n : { estado: 'guardada', conta, escolha: n.escolha, sala: naNuvem.salaParaMandar(r), marca: naNuvem.marcaDoConteudo(r), em: Date.now() }));
  } catch (e) {
    if (e?.status === 401) return; // a sessão venceu: espera a pessoa entrar de novo
    await marcarNuvem(r.id, (n) => {
      if (n.escolha !== r.nuvem.escolha) return n; // enquanto isso, a pessoa escolheu de novo
      if (e?.outraConta) return { ...n, conta: r.nuvem.conta }; // trocou de conta agora mesmo: nada foi
      if (e?.status === 410) return { estado: 'fora', escolha: n.escolha }; // foi tirada pela Minha área
      return naNuvem.depoisDeNaoIr(n, e?.message || e, { definitivo: [400, 413].includes(e?.status) });
    });
  }
}

async function tirarDaNuvem(r) {
  const marcar = (mudar) => (r.apagada ? db.marcarApagada(r.id, mudar(r.nuvem)) : marcarNuvem(r.id, (n) => (n.escolha === r.nuvem.escolha ? mudar(n) : n)));
  try {
    await nuvem.tirarTranscricao(r);
    await marcar((n) => (r.apagada ? null : { estado: 'fora', escolha: n.escolha }));
  } catch (e) {
    if (e?.status === 401) return;
    await marcar((n) => {
      const nova = naNuvem.depoisDeNaoIr(n, e?.message || e);
      return r.apagada ? { ...r, nuvem: nova } : nova;
    });
  }
}

/** "Não enviar esta reunião", "Tirar da nuvem" e "Enviar para a nuvem". */
async function escolherNuvem(id, enviar, { esperar = false } = {}) {
  const r = await db.atualizarReuniao(id, (x) => {
    const nova = naNuvem.escolher(x.nuvem, enviar);
    // "Voltar a transcrever": a reunião não acabou, então vai quando terminar
    return { ...x, nuvem: esperar && enviar ? { ...nova, naoAntesDe: Date.now() + naNuvem.ESPERA_AO_TERMINAR_MS } : nova };
  });
  if (!r) throw new Error('a reunião não está mais na lista');
  avisarTelas(id);
  continuarNuvem();
}

async function garantirOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['BLOBS'],
      justification: 'Montar o arquivo da reunião para salvar no computador e separar o áudio para a transcrição.',
    });
  } catch (e) {
    if (!/single offscreen/i.test(String(e?.message))) throw e;
  }
}

function nomeDaCopia(r, parte) {
  const fim = { transcricao: ' - transcrição.txt', leve: ' (versão leve).webm', completo: r.modo === 'audio' ? ' (áudio).webm' : '.webm' };
  return `${C.PASTA_NO_PC}/${C.nomeDeArquivo(r.titulo, r.inicio)}${fim[parte]}`;
}

async function comecarCopia(id, parte) {
  const r = await marcarCopia(id, parte, (c) => ({ ...c, estado: 'montando', em: Date.now() }));
  const c = r?.copias?.[parte];
  if (!c) return;
  try {
    if (parte === 'transcricao') {
      const texto = '\ufeff' + C.transcricaoEmTexto(r, await db.lerFalas(id));
      await baixarCopia(r, parte, `data:text/plain;charset=utf-8,${encodeURIComponent(texto)}`);
    } else {
      // A resposta só confirma o recebido. O arquivo pronto chega numa mensagem à parte
      // ("copia-montada"), que acorda este service worker por mais que a montagem demore.
      await garantirOffscreen();
      const ok = await falarComOffscreen({ tipo: 'montar', id, parte, mime: parte === 'leve' ? r.mimeLeve : r.mime });
      if (!ok?.recebido) throw new Error('a montagem não começou');
    }
  } catch (e) {
    await marcarParada(id, parte, c, String(e?.message || e));
    copiarDeNovo = true;
  }
}

async function baixarCopia(r, parte, url) {
  const nome = nomeDaCopia(r, parte);
  // A transcrição que continuou depois de recarregar a página fica no lugar da que já tinha sido salva.
  const conflictAction = parte === 'transcricao' && r.arquivoDaTranscricao === nome ? 'overwrite' : 'uniquify';
  const downloadId = await chrome.downloads.download({ url, filename: nome, conflictAction, saveAs: false });
  await marcarCopia(r.id, parte, (c) => ({ ...c, estado: 'baixando', nome, downloadId, ...(url.startsWith('blob:') ? { url } : {}) }));
  copiarDeNovo = true; // o download pequeno pode ter terminado antes de o banco saber o número dele
}

async function aoMontarCopia({ id, parte, url, erro }) {
  const r = await db.lerReuniao(id);
  const c = r?.copias?.[parte];
  if (c?.estado !== 'montando') {
    if (url) falarComOffscreen({ tipo: 'soltar', url }).catch(() => {});
  } else if (url) {
    await baixarCopia(r, parte, url).catch((e) => marcarParada(id, parte, c, String(e?.message || e)));
  } else if (erro) {
    await marcarParada(id, parte, c, erro);
  } else {
    // o vídeo saiu do gravador antes da vez dele: não há mais o que copiar
    await db.atualizarReuniao(id, (x) => {
      const { [parte]: _, ...resto } = x.copias || {};
      return { ...x, copias: resto };
    });
    avisarTelas(id);
  }
  await continuarCopias();
}

/** Põe na fila as cópias da reunião que terminou (finalizar já as marcou). */
async function salvarNoPc(id) {
  const config = await lerConfig();
  await db.atualizarReuniao(id, (r) => (r.status !== 'pronta' || r.copias ? r : { ...r, copias: copias.copiasAoTerminar(r, config) }));
  await continuarAutomatico();
  await continuarCopias();
}

/** Botão "Baixar vídeo" ou "Tentar de novo": passa na frente da fila. */
async function pedirCopia(id, parte) {
  if (!copias.PARTES.includes(parte)) throw new Error('arquivo desconhecido');
  const r = await db.atualizarReuniao(id, (x) => {
    if (!copias.temFonte(x, parte) || ['montando', 'baixando'].includes(x.copias?.[parte]?.estado)) return x;
    return { ...x, copias: { ...x.copias, [parte]: copias.copiaNova({ pedida: true }) } };
  });
  if (!r || !copias.temFonte(r, parte)) throw new Error('não há arquivo guardado para esta reunião');
  avisarTelas(id);
  await continuarCopias();
}

async function cancelarCopia(id, parte) {
  const c = (await db.lerReuniao(id))?.copias?.[parte];
  if (!['pendente', 'montando', 'baixando'].includes(c?.estado)) return;
  await marcarCopia(id, parte, () => ({ estado: 'cancelada', tentativas: 0 }));
  if (c.downloadId != null) await chrome.downloads.cancel(c.downloadId).catch(() => {});
  if (c.url) falarComOffscreen({ tipo: 'soltar', url: c.url }).catch(() => {});
  await continuarCopias();
}

// Ao abrir o navegador: o vídeo completo espera um minuto, para não pesar na abertura. E as
// reuniões dos últimos dias que perderam a cópia nas versões até a 1.0.6 entram na fila.
async function retomarCopias() {
  const config = await lerConfig();
  const agora = Date.now();
  for (const r of await db.listarReunioes()) {
    if (copias.copiaAtiva(r, 'completo')) {
      await marcarCopia(r.id, 'completo', (c) => (c.pedida ? c : { ...c, naoAntesDe: agora + copias.ESPERA_AO_ABRIR_MS }));
      continue;
    }
    const recente = agora - (r.fim || r.inicio) < C.DIAS_COM_VIDEO_COMPLETO * 86_400_000;
    if (r.copias || r.status !== 'pronta' || r.semMidia || r.importadaEm || !recente || !config.salvarNoPc) continue;
    if (r.arquivoNoPc) {
      const [item] = await chrome.downloads.search({ id: r.downloadId ?? -1 });
      if (item?.state !== 'interrupted') continue;
    }
    // a transcrição não entra: ela já ia para Downloads antes do vídeo
    const novas = copias.copiasAoTerminar({ ...r, totalFalas: 0 }, config);
    // a pessoa pode ter pedido uma cópia enquanto isto conferia: o pedido dela vale
    await db.atualizarReuniao(r.id, (x) => (x.copias ? x : { ...x, copias: novas, arquivoNoPc: undefined, downloadId: undefined }));
  }
  await continuarCopias();
}

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta.state || delta.state.current === 'in_progress') return;
  // Fechar o navegador também aparece como "cancelado pela pessoa". A diferença: se daqui a 3
  // segundos o navegador ainda está aberto, foi a pessoa que cancelou, e a cópia não insiste.
  if (delta.error?.current === 'USER_CANCELED') {
    canceladasAgora.add(delta.id);
    setTimeout(async () => {
      for (const r of await db.listarReunioes()) {
        for (const parte of copias.PARTES) {
          const c = r.copias?.[parte];
          if (c?.estado === 'baixando' && c.downloadId === delta.id) await marcarCopia(r.id, parte, () => ({ estado: 'cancelada', tentativas: 0 }));
        }
      }
      canceladasAgora.delete(delta.id);
      continuarCopias();
    }, 3000);
    return;
  }
  continuarCopias();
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
      encerrou = false; // "Voltar a transcrever" pode usar a mesma ligação
      marcarAba(tabId, msg.reuniao.modo || 'video');
      enfileirar(() => registrarInicio(msg.reuniao, msg.tipo === 'retomar'));
    } else if (msg.tipo === 'video' && reuniaoId && msg.reuniao?.id === reuniaoId) {
      marcarAba(tabId, 'video');
      enfileirar(() => entrarVideo(msg.reuniao));
    } else if (msg.tipo === 'sinal' && reuniaoId) {
      // só texto: sem ninguém falando, nada chegaria, e a reunião pareceria abandonada
      const id = reuniaoId;
      enfileirar(() => db.atualizarReuniao(id, seguir));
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
        const vaiParaANuvem = r?.nuvem?.estado === 'pendente' && Boolean(r.totalFalas || r.automatico) && Boolean(await nuvem.lerSessao());
        responder({ tipo: 'salva', id, totalFalas: r?.totalFalas || 0, vaiParaANuvem, lead: r?.lead?.nome || '' });
        if (msg.motivo !== 'dispensou') await salvarNoPc(id).catch((e) => console.warn('[Gravador] cópia no PC', e));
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

// Só o endereço do CRM consegue falar com o gravador (externally_connectable, no manifest), e nunca de
// dentro de outro site. A sessão só é emprestada às páginas das reuniões, que não têm login próprio.
const PAGINA_DAS_REUNIOES = /^\/(reuniao\.html$|reunioes\/)/;
const DAS_PAGINAS = {
  async 'emprestar-sessao'(_, sender) {
    const { origin, pathname } = new URL(sender.url);
    return { sessao: origin === new URL(nuvem.MINHA_AREA).origin && PAGINA_DAS_REUNIOES.test(pathname) ? await nuvem.emprestarSessao().catch(() => '') : '' };
  },
  situacao: async () => ({
    versao: chrome.runtime.getManifest().version,
    conta: (await nuvem.lerSessao())?.email || '',
    esperando: naNuvem.esperandoConta(await db.listarReunioes()),
    podeSozinho: await nuvem.podeConectarSozinho(),
  }),
  async entrar(msg) {
    const automatico = msg.automatico === true;
    if (automatico && !(await nuvem.podeConectarSozinho())) return { ok: false };
    const ficaram = await nuvem.entrarDeFora(msg.sessao, { automatico });
    chrome.runtime.sendMessage({ tipo: 'mudou', entrou: true }).catch(() => {});
    continuarNuvem();
    return { ok: true, ficaram };
  },
};
chrome.runtime.onMessageExternal.addListener((msg, sender, responder) => {
  const atender = Object.hasOwn(DAS_PAGINAS, msg?.tipo ?? '') && DAS_PAGINAS[msg.tipo];
  if (!atender || sender.frameId !== 0) return false;
  atender(msg, sender).then(responder, (e) => responder({ erro: String(e?.message || e) }));
  return true;
});

/** De quem é a reunião desta sala. Sem conta, é o aviso do topo do Meet que oferece conectar. */
async function leadDaSala(sala) {
  if (!(await nuvem.podeConectarSozinho())) return { lead: (await nuvem.leadsDasReunioes([{ codigo: sala, inicio: Date.now() }])).leads[0] };
  return { semConta: true };
}

/** "Apagar o que foi escrito", no Meet. Nunca apaga a que ainda está em andamento, nem a que tem vídeo. */
async function apagarTranscricao(id) {
  const r = await db.lerReuniao(id);
  if (!r) return;
  if (r.status !== 'pronta' || r.modo !== 'texto') throw new Error('esta reunião não pode ser apagada por aqui');
  await db.apagarReuniao(id, naNuvem.restoDaApagada);
  avisarTelas(id);
  continuarNuvem(); // se alguma parte já tinha ido, sai de lá também
}

chrome.runtime.onMessage.addListener((msg, sender, responder) => {
  if (!msg || msg.alvo === 'offscreen') return false;
  if (msg.tipo === 'abrir-reunioes') {
    abrirReunioes(msg.id);
    return false;
  }
  if (msg.tipo === 'lead-da-sala' && msg.sala) {
    leadDaSala(msg.sala).then(responder, () => responder(null));
    return true;
  }
  if (msg.tipo === 'transcricao-da-sala' && msg.sala) {
    transcricaoDaSala(msg.sala).then(responder, () => responder(null));
    return true;
  }
  if (msg.tipo === 'apagar-transcricao' && msg.id) {
    apagarTranscricao(msg.id)
      .then(() => responder({ ok: true }))
      .catch((e) => responder({ ok: false, erro: String(e?.message || e) }));
    return true;
  }
  if (msg.tipo === 'conectar-conta' && Object.hasOwn(nuvem.CONECTAR, msg.por)) {
    chrome.tabs.create({ url: nuvem.CONECTAR[msg.por] });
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
  if (msg.tipo === 'baixar-no-pc' && msg.id) {
    pedirCopia(msg.id, msg.parte)
      .then(() => responder({ ok: true }))
      .catch((e) => responder({ ok: false, erro: String(e?.message || e) }));
    return true;
  }
  if (msg.tipo === 'cancelar-copia' && msg.id) {
    cancelarCopia(msg.id, msg.parte)
      .then(() => responder({ ok: true }))
      .catch((e) => responder({ ok: false, erro: String(e?.message || e) }));
    return true;
  }
  if (msg.tipo === 'copia-montada' && msg.id) {
    aoMontarCopia(msg).catch((e) => console.warn('[Gravador] cópia no PC', e));
    return false;
  }
  if (msg.tipo === 'pedir-automatico' && msg.id) {
    pedirAutomatico(msg.id)
      .then(() => responder({ ok: true }))
      .catch((e) => responder({ ok: false, erro: String(e?.message || e) }));
    return true;
  }
  if (msg.tipo === 'automatico-acabou' && msg.id) {
    aoAcabarAutomatico(msg).catch((e) => console.warn('[Gravador] resumo', e));
    return false;
  }
  if (msg.tipo === 'automatico-andou' && msg.id) {
    avisarTelas(msg.id);
    return false;
  }
  if (msg.tipo === 'nuvem-escolher' && msg.id) {
    escolherNuvem(msg.id, msg.enviar === true, { esperar: msg.esperar === true })
      .then(() => responder({ ok: true }))
      .catch((e) => responder({ ok: false, erro: String(e?.message || e) }));
    return true;
  }
  if (msg.tipo === 'nuvem-conferir') {
    continuarNuvem();
    return false;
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

async function gravandoAgora({ soVideo = false } = {}) {
  const reunioes = await db.listarReunioes();
  return reunioes.some((r) => r.status === 'gravando' && !(soVideo && r.modo === 'texto') && Date.now() - (r.ultimoSinalEm || r.inicio) < SEM_SINAL_MS);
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
  if (alarme.name === 'copias') continuarCopias();
  if (alarme.name === 'automatico') continuarAutomatico();
  if (alarme.name === 'nuvem') continuarNuvem();
  if (alarme.name === 'arrumar-espaco') deixarSoALeveDasAntigas().catch((e) => console.warn('[Gravador] versão leve', e));
});

async function aoIniciar() {
  await chrome.alarms.create('procurar-atualizacao', { delayInMinutes: 1, periodInMinutes: 360 });
  await chrome.alarms.create('arrumar-espaco', { delayInMinutes: 2, periodInMinutes: 180 });
  await conferirResultadoDaAtualizacao().catch(() => {});
  await fecharGravacoesSoltas().catch((e) => console.warn('[Gravador] gravações soltas', e));
  await continuarAutomatico();
  await retomarCopias().catch((e) => console.warn('[Gravador] cópias', e));
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await aoIniciar();
  if (reason === 'install') abrirReunioes(null, '?boas-vindas=1');
});

chrome.runtime.onStartup.addListener(aoIniciar);
