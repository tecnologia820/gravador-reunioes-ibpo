/*
 * Gravador de Reuniões iBPO — dentro do Google Meet.
 *
 * Mostra o botão "Gravar" quando a pessoa está na chamada. Ao gravar:
 *  - pede ao Chrome a captura DESTA aba (a pessoa confirma "Compartilhar");
 *  - mistura o áudio da aba (os outros) com o microfone (a própria pessoa),
 *    respeitando o "mudo" do Meet;
 *  - liga as legendas do Meet e anota cada fala com quem falou e quando;
 *  - manda tudo, aos pedaços, para o service worker guardar no computador;
 *  - para sozinho quando a pessoa sai da chamada.
 *
 * A tela do Meet não é uma API: quando o Google muda o layout, os seletores
 * abaixo (sempre por aria-label primeiro, que muda menos) podem precisar de ajuste.
 */
(() => {
  'use strict';
  if (window.__gravadorIbpoCarregado) return;
  window.__gravadorIbpoCarregado = true;

  const C = globalThis.GravadorComum;
  const LOG = '[Gravador iBPO]';

  const contextoValido = () => {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  };

  // ------------------------------------------------------------- ajustes

  let config = { ...C.CONFIG_PADRAO };
  chrome.storage.local
    .get(['config', 'posicaoDoPainel'])
    .then(({ config: c, posicaoDoPainel }) => {
      config = { ...C.CONFIG_PADRAO, ...(c || {}) };
      if (posicaoDoPainel) posicao = posicaoDoPainel;
      aplicarPosicao();
      render();
    })
    .catch(() => {});
  chrome.storage.onChanged.addListener((mud, area) => {
    if (area === 'local' && mud.config) {
      config = { ...C.CONFIG_PADRAO, ...(mud.config.newValue || {}) };
      render();
    }
  });
  function salvarConfig(parcial) {
    config = { ...config, ...parcial };
    chrome.storage.local.set({ config }).catch(() => {});
    render();
  }

  // ---------------------------------------------------- leitura do Meet

  const ROTULO_SAIR = /sair da chamada|leave call|salir de la llamada|sair da reunião/i;
  const ROTULO_LEGENDA = /legenda|caption|subt[ií]tulo/i;
  const ROTULO_MIC = /microfone|microphone|micrófono/i;

  function botaoDeSair() {
    for (const b of document.querySelectorAll('button[aria-label]')) {
      if (ROTULO_SAIR.test(b.getAttribute('aria-label'))) return b;
    }
    for (const i of document.querySelectorAll('button i, button span')) {
      if (i.childElementCount === 0 && i.textContent.trim() === 'call_end') return i.closest('button');
    }
    return null;
  }

  const estaNaChamada = () => Boolean(botaoDeSair());

  function microfoneMudo() {
    for (const b of document.querySelectorAll('[data-is-muted]')) {
      if (ROTULO_MIC.test(b.getAttribute('aria-label') || '')) return b.getAttribute('data-is-muted') === 'true';
    }
    return null;
  }

  function botaoDeLegendas() {
    for (const b of document.querySelectorAll('button[aria-pressed][aria-label]')) {
      if (ROTULO_LEGENDA.test(b.getAttribute('aria-label'))) return b;
    }
    return null;
  }

  function regiaoDeLegendas() {
    for (const r of document.querySelectorAll('[role="region"][aria-label]')) {
      if (ROTULO_LEGENDA.test(r.getAttribute('aria-label'))) return r;
    }
    return document.querySelector('div[jsname="dsyhDe"]');
  }

  function legendasLigadas() {
    const b = botaoDeLegendas();
    return b ? b.getAttribute('aria-pressed') === 'true' : Boolean(regiaoDeLegendas());
  }

  function ligarLegendas() {
    const b = botaoDeLegendas();
    if (b && b.getAttribute('aria-pressed') !== 'true') {
      b.click();
      return true;
    }
    return false;
  }

  /*
   * Cada fala na área de legendas tem a foto de quem fala. Subimos da foto até
   * o menor bloco que tenha o nome e o texto (2+ linhas), sem passar para um
   * bloco que já tenha outra foto (outra pessoa).
   */
  function blocosDaLegenda(regiao) {
    const achados = [];
    const vistos = new Set();
    for (const img of regiao.querySelectorAll('img')) {
      let el = img.parentElement;
      while (el && el !== regiao && el.querySelectorAll('img').length === 1) {
        const linhas = C.linhasUteis(el.innerText);
        if (linhas.length >= 2) {
          if (!vistos.has(el)) {
            vistos.add(el);
            achados.push({ el, quem: linhas[0], texto: linhas.slice(1).join(' ') });
          }
          break;
        }
        el = el.parentElement;
      }
    }
    if (achados.length) return achados;

    // Plano B: legenda sem foto. Cada filho com texto do contêiner é um bloco.
    let lista = regiao;
    while (lista.children.length === 1 && lista.firstElementChild.children.length) lista = lista.firstElementChild;
    for (const filho of lista.children) {
      const { quem, texto } = C.lerLinhasDaLegenda(filho.innerText);
      if (texto) achados.push({ el: filho, quem, texto });
    }
    return achados;
  }

  function tituloDoMeet() {
    const el = document.querySelector('[data-meeting-title]');
    return el ? el.getAttribute('data-meeting-title') : '';
  }

  // ------------------------------------------------------- estado

  let g = gravacaoNova();

  function gravacaoNova() {
    return {
      estado: 'pronto', // pronto | iniciando | gravando | parando | salvando | salva
      id: null,
      inicio: 0,
      seq: 0,
      modo: 'video',
      mime: '',
      gravador: null,
      tela: null,
      mic: null,
      ctx: null,
      ganhoMic: null,
      timers: [],
      filaDeEnvio: Promise.resolve(),
      porta: null,
      motivo: '',
      avisos: [],
      falas: new Map(),
      falaDoElemento: new WeakMap(),
      elementoDaFala: new Map(),
      proximaFala: 0,
      sujas: new Set(),
      ultimoQuem: '',
      tentativasDeLegenda: 0,
      ultimaTentativaDeLegenda: 0,
      totalSalvo: 0,
    };
  }

  function dadosDaReuniao() {
    const codigo = C.codigoDaSala(location.href);
    return {
      id: g.id,
      titulo: C.tituloDaReuniao(document.title, tituloDoMeet(), codigo),
      codigo,
      url: location.origin + location.pathname,
      inicio: g.inicio,
      modo: g.modo,
      mime: g.mime,
      avisos: g.avisos,
    };
  }

  // ---------------------------------------- conversa com o service worker

  function conectar() {
    const porta = chrome.runtime.connect({ name: 'gravacao' });
    porta.onMessage.addListener(aoReceber);
    porta.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (g.porta === porta) g.porta = null;
    });
    g.porta = porta;
    return porta;
  }

  function postar(msg) {
    if (!contextoValido()) throw new Error('A extensão foi recarregada. Recarregue a página do Meet (F5).');
    if (!g.porta) {
      conectar();
      if (msg.tipo !== 'inicio') g.porta.postMessage({ tipo: 'retomar', reuniao: dadosDaReuniao() });
    }
    try {
      g.porta.postMessage(msg);
    } catch {
      // O service worker reiniciou: reconecta e continua de onde parou.
      conectar();
      g.porta.postMessage({ tipo: 'retomar', reuniao: dadosDaReuniao() });
      g.porta.postMessage(msg);
    }
  }

  function aoReceber(msg) {
    if (msg?.tipo === 'salva' && msg.id === g.id) mostrarSalva(msg);
    else if (msg?.tipo === 'erro') balao('erro', `Problema ao guardar a gravação: ${msg.mensagem}`);
  }

  function enfileirar(trabalho) {
    g.filaDeEnvio = g.filaDeEnvio.then(trabalho).catch((e) => {
      console.warn(LOG, e);
      if (/recarregada/.test(String(e?.message))) balao('erro', e.message);
    });
    return g.filaDeEnvio;
  }

  function emBase64(blob) {
    return new Promise((ok, falhou) => {
      const leitor = new FileReader();
      leitor.onload = () => {
        const url = String(leitor.result);
        const marca = url.indexOf(';base64,');
        ok(marca >= 0 ? url.slice(marca + 8) : '');
      };
      leitor.onerror = () => falhou(leitor.error);
      leitor.readAsDataURL(blob);
    });
  }

  function enviarPedaco(blob) {
    const seq = g.seq++;
    const mime = g.mime || blob.type;
    enfileirar(async () => postar({ tipo: 'pedaco', seq, mime, dados: await emBase64(blob) }));
  }

  function enviarFalas() {
    if (!g.sujas.size || !g.id) return;
    const falas = [...g.sujas].map((id) => ({ ...g.falas.get(id) })).filter((f) => f.texto);
    g.sujas.clear();
    if (falas.length) enfileirar(() => postar({ tipo: 'falas', falas }));
  }

  // ----------------------------------------------------- transcrição

  function falaParaContinuar(quem, texto) {
    // O Meet às vezes redesenha o bloco: se uma fala recente da mesma pessoa
    // perdeu o elemento e o texto novo continua o dela, é a mesma fala.
    for (let id = g.proximaFala - 1; id >= Math.max(0, g.proximaFala - 3); id--) {
      const f = g.falas.get(id);
      const el = g.elementoDaFala.get(id);
      if (f && f.quem === quem && el && !el.isConnected && C.continuaTexto(f.texto, texto)) return id;
    }
    return null;
  }

  function lerLegendas() {
    const regiao = regiaoDeLegendas();
    if (!regiao) return;
    const agora = Date.now() - g.inicio;
    for (const { el, quem: q, texto } of blocosDaLegenda(regiao)) {
      if (!texto) continue;
      const quem = C.nomeDeQuemFala(q, config.seuNome) || g.ultimoQuem || 'Sem nome';
      g.ultimoQuem = quem;
      let id = g.falaDoElemento.get(el);
      if (id === undefined) {
        id = falaParaContinuar(quem, texto);
        if (id === null) {
          id = g.proximaFala++;
          // A legenda aparece ~1,5 s depois da fala.
          g.falas.set(id, { id, quem, texto: '', inicioMs: Math.max(0, agora - 1500), fimMs: agora });
        }
        g.falaDoElemento.set(el, id);
        g.elementoDaFala.set(id, el);
      }
      const fala = g.falas.get(id);
      const novo = C.mesclarTexto(fala.texto, texto);
      if (novo !== fala.texto || fala.quem !== quem) {
        fala.texto = novo;
        fala.quem = quem;
        fala.fimMs = agora;
        g.sujas.add(id);
      }
    }
  }

  function ligarLegendasSePreciso(agoraMesmo) {
    if (legendasLigadas()) return;
    const t = Date.now();
    if (!agoraMesmo && (t - g.ultimaTentativaDeLegenda < 15000 || g.tentativasDeLegenda >= 3)) return;
    g.ultimaTentativaDeLegenda = t;
    g.tentativasDeLegenda++;
    ligarLegendas();
  }

  function situacaoDasLegendas() {
    if (!legendasLigadas()) return 'desligadas';
    const n = [...g.falas.values()].filter((f) => f.texto).length;
    if (n) return 'ok';
    const regiao = regiaoDeLegendas();
    const temTexto = regiao && C.linhasUteis(regiao.innerText).join(' ').length > 40;
    if (temTexto && Date.now() - g.inicio > 60000) return 'sem-leitura';
    return 'esperando';
  }

  // ---------------------------------------------------------- gravação

  function escolherFormato(modo) {
    const opcoes =
      modo === 'audio'
        ? ['audio/webm;codecs=opus', 'audio/webm']
        : ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'];
    return opcoes.find((t) => MediaRecorder.isTypeSupported(t)) || '';
  }

  async function comecar() {
    if (g.estado !== 'pronto' && g.estado !== 'salva') return;
    if (!contextoValido()) return balao('erro', 'A extensão foi atualizada. Recarregue a página do Meet (F5) para gravar.');
    if (g.porta) g.porta.disconnect();
    g = gravacaoNova();
    g.estado = 'iniciando';
    render();
    balao('info', 'Na janela do Chrome, deixe ligado “Compartilhar áudio da guia” e clique em Compartilhar.', 0);

    const modo = config.modo === 'audio' ? 'audio' : 'video';
    let ctx = null;
    try {
      ctx = new AudioContext(); // criado no clique, para o Chrome deixar tocar
    } catch {
      /* cria depois */
    }

    let tela;
    try {
      tela = await navigator.mediaDevices.getDisplayMedia({
        video:
          modo === 'audio'
            ? { width: { max: 320 }, height: { max: 240 }, frameRate: { max: 1 } }
            : { width: { max: 1280 }, height: { max: 720 }, frameRate: { ideal: 15, max: 15 } },
        audio: { suppressLocalAudioPlayback: false, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
        surfaceSwitching: 'exclude',
        systemAudio: 'exclude',
        monitorTypeSurfaces: 'exclude',
      });
    } catch (e) {
      ctx?.close().catch(() => {});
      g.estado = 'pronto';
      render();
      return balao(
        'erro',
        e?.name === 'NotAllowedError'
          ? 'A gravação não começou: é preciso clicar em “Compartilhar” na janela do Chrome.'
          : `Não consegui começar a gravar (${e?.message || e}).`,
      );
    }

    const audioDaAba = tela.getAudioTracks();
    if (!audioDaAba.length) {
      tela.getTracks().forEach((t) => t.stop());
      ctx?.close().catch(() => {});
      g.estado = 'pronto';
      render();
      return balao('erro', 'Faltou o áudio: na janela do Chrome, deixe ligado “Compartilhar áudio da guia”. Sem ele, as vozes dos outros não entram.');
    }

    let mic = null;
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      g.avisos.push('sem-microfone');
    }

    try {
      if (!ctx) ctx = new AudioContext();
      await ctx.resume().catch(() => {});
      const destino = ctx.createMediaStreamDestination();
      ctx.createMediaStreamSource(new MediaStream(audioDaAba)).connect(destino);
      if (mic) {
        g.ganhoMic = ctx.createGain();
        ctx.createMediaStreamSource(mic).connect(g.ganhoMic);
        g.ganhoMic.connect(destino);
      }
      const [video] = tela.getVideoTracks();
      const faixas = [...destino.stream.getAudioTracks()];
      if (modo === 'video' && video) faixas.unshift(video);
      const mime = escolherFormato(modo);
      const gravador = new MediaRecorder(new MediaStream(faixas), {
        ...(mime ? { mimeType: mime } : {}),
        ...(modo === 'video' ? { videoBitsPerSecond: 1_000_000 } : {}),
        audioBitsPerSecond: 96_000,
      });
      Object.assign(g, { id: crypto.randomUUID(), inicio: Date.now(), modo, mime: gravador.mimeType || mime, gravador, tela, mic, ctx });

      gravador.ondataavailable = (ev) => {
        if (ev.data && ev.data.size) enviarPedaco(ev.data);
      };
      gravador.onstop = () => encerrar();
      gravador.onerror = (ev) => {
        balao('erro', `A gravação parou com erro: ${ev.error?.message || 'desconhecido'}.`);
        parar('erro');
      };
      // "Parar compartilhamento" na barra do Chrome encerra a gravação.
      for (const t of tela.getTracks()) t.addEventListener('ended', () => parar('parou'));

      postar({ tipo: 'inicio', reuniao: dadosDaReuniao() });
      gravador.start(4000);
      g.estado = 'gravando';
      g.timers.push(setInterval(tique, 700), setInterval(enviarFalas, 2500));
      ligarLegendasSePreciso(true);
      balao(
        mic ? 'sucesso' : 'erro',
        mic
          ? 'Gravando. As legendas do Meet foram ligadas: é delas que sai a transcrição.'
          : 'Gravando, mas sem o seu microfone: a sua voz pode não entrar no arquivo (a transcrição continua).',
        mic ? 6000 : 0,
      );
      if (config.avisarNoChat) setTimeout(() => avisarNoChatComRetorno(), 1500);
    } catch (e) {
      console.error(LOG, e);
      soltarMidia(tela, mic, ctx);
      g.estado = 'pronto';
      balao('erro', `Não consegui começar a gravar (${e?.message || e}).`);
    }
    render();
  }

  function tique() {
    if (g.estado !== 'gravando') return;
    const mudo = microfoneMudo();
    if (g.ganhoMic) g.ganhoMic.gain.value = mudo === true ? 0 : 1; // mudo no Meet = mudo na gravação
    try {
      lerLegendas();
    } catch (e) {
      console.warn(LOG, 'legendas', e);
    }
    ligarLegendasSePreciso(false);
    render();
  }

  function parar(motivo) {
    if (g.estado !== 'gravando') return;
    g.estado = 'parando';
    g.motivo = motivo;
    g.timers.forEach(clearInterval);
    g.timers = [];
    try {
      lerLegendas();
    } catch {
      /* segue */
    }
    enviarFalas();
    render();
    try {
      if (g.gravador && g.gravador.state !== 'inactive') {
        g.gravador.stop(); // o último pedaço chega antes do onstop → encerrar()
        return;
      }
    } catch {
      /* cai no encerrar */
    }
    encerrar();
  }

  function encerrar() {
    if (g.estado === 'salvando' || g.estado === 'salva') return;
    g.estado = 'salvando';
    render();
    const id = g.id;
    const motivo = g.motivo || 'parou';
    const duracaoMs = Date.now() - g.inicio;
    enviarFalas();
    enfileirar(() => postar({ tipo: 'fim', motivo, duracaoMs }));
    soltarMidia(g.tela, g.mic, g.ctx);
    // Se o service worker não responder, ele mesmo fecha a gravação depois.
    setTimeout(() => {
      if (g.estado === 'salvando' && g.id === id) mostrarSalva({ id, totalFalas: g.proximaFala });
    }, 20000);
  }

  function soltarMidia(tela, mic, ctx) {
    tela?.getTracks().forEach((t) => t.stop());
    mic?.getTracks().forEach((t) => t.stop());
    ctx?.close().catch(() => {});
  }

  function mostrarSalva(msg) {
    if (g.estado === 'salva') return;
    g.estado = 'salva';
    const id = g.id;
    const n = Number(msg.totalFalas) || 0;
    balao('sucesso', n ? `Reunião salva, com ${n} ${n === 1 ? 'fala transcrita' : 'falas transcritas'}.` : 'Reunião salva.', 12000, {
      texto: 'Abrir',
      acao: () => abrirReunioes(id),
    });
    try {
      g.porta?.disconnect();
    } catch {
      /* já fechada */
    }
    g.porta = null;
    render();
    setTimeout(() => {
      if (g.estado === 'salva' && g.id === id) {
        g.estado = 'pronto';
        render();
      }
    }, 12000);
  }

  function abrirReunioes(id) {
    if (!contextoValido()) return balao('erro', 'A extensão foi atualizada. Recarregue a página do Meet (F5).');
    chrome.runtime.sendMessage({ tipo: 'abrir-reunioes', id }).catch(() => {});
  }

  // -------------------------------------------------- aviso no chat

  function esperar(teste, ms) {
    return new Promise((ok) => {
      const fim = Date.now() + ms;
      const vez = () => {
        let v = null;
        try {
          v = teste();
        } catch {
          v = null;
        }
        if (v) return ok(v);
        if (Date.now() > fim) return ok(null);
        setTimeout(vez, 100);
      };
      vez();
    });
  }

  function campoDoChat() {
    for (const t of document.querySelectorAll('textarea')) {
      if (/mensagem|message|mensaje/i.test(`${t.getAttribute('aria-label') || ''} ${t.placeholder || ''}`)) return t;
    }
    return null;
  }

  function botaoDoChat() {
    for (const b of document.querySelectorAll('button[aria-label]')) {
      const r = b.getAttribute('aria-label');
      if (/chat/i.test(r) && !/enviar|send/i.test(r)) return b;
    }
    return null;
  }

  function botaoDeEnviar(campo) {
    let el = campo.parentElement;
    for (let i = 0; i < 6 && el; i++, el = el.parentElement) {
      for (const b of el.querySelectorAll('button[aria-label]')) {
        if (/enviar|send/i.test(b.getAttribute('aria-label'))) return b;
      }
    }
    return null;
  }

  async function avisarNoChat() {
    const texto = String(config.textoDoAviso || C.CONFIG_PADRAO.textoDoAviso).trim();
    let campo = campoDoChat();
    let abriu = false;
    if (!campo) {
      const b = botaoDoChat();
      if (!b) return false;
      b.click();
      abriu = true;
      campo = await esperar(campoDoChat, 3000);
    }
    if (!campo) return false;
    campo.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(campo, texto);
    campo.dispatchEvent(new Event('input', { bubbles: true }));
    await esperar(() => false, 200);
    const enviar = botaoDeEnviar(campo);
    if (enviar && !enviar.disabled && enviar.getAttribute('aria-disabled') !== 'true') enviar.click();
    else campo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    const saiu = await esperar(() => campo.value.trim() === '', 2500);
    if (abriu) botaoDoChat()?.click();
    return Boolean(saiu);
  }

  async function avisarNoChatComRetorno() {
    const ok = await avisarNoChat().catch(() => false);
    balao(
      ok ? 'sucesso' : 'erro',
      ok ? 'Aviso de gravação enviado no chat da reunião.' : 'Não consegui escrever no chat. Avise os participantes de viva voz que a reunião está sendo gravada.',
      ok ? 5000 : 10000,
    );
  }

  // ---------------------------------------------------- diagnóstico

  // Estrutura da área de legendas, SEM o texto falado, para ajustar os
  // seletores quando o Google mudar o Meet.
  function diagnostico() {
    const linhas = [`Gravador iBPO ${chrome.runtime.getManifest().version} · ${new Date().toISOString()} · ${navigator.userAgent}`];
    linhas.push(`legendas ligadas: ${legendasLigadas()} · botão de legenda: ${Boolean(botaoDeLegendas())} · na chamada: ${estaNaChamada()}`);
    linhas.push('botões: ' + [...document.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label')).slice(0, 60).join(' | '));
    const regiao = regiaoDeLegendas();
    const anda = (el, prof) => {
      if (!el || linhas.length > 400 || prof > 14) return;
      const attrs = ['role', 'aria-label', 'jsname', 'class']
        .filter((a) => el.getAttribute && el.getAttribute(a) != null)
        .map((a) => `${a}="${String(el.getAttribute(a)).slice(0, 60)}"`)
        .join(' ');
      const letras = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('').length;
      linhas.push(`${'  '.repeat(prof)}<${el.tagName.toLowerCase()}${attrs ? ' ' + attrs : ''}>${letras ? ` (${letras} letras)` : ''}`);
      for (const f of el.children) anda(f, prof + 1);
    };
    if (regiao) anda(regiao, 0);
    else linhas.push('(área de legendas não encontrada)');
    return linhas.join('\n');
  }

  async function copiarDiagnostico() {
    const texto = diagnostico();
    try {
      await navigator.clipboard.writeText(texto);
    } catch {
      const t = document.createElement('textarea');
      t.value = texto;
      document.body.appendChild(t);
      t.select();
      document.execCommand('copy');
      t.remove();
    }
    balao('info', 'Diagnóstico copiado (sem o que foi falado). Cole e mande para o suporte da iBPO.', 8000);
  }

  // ------------------------------------------------------------- tela

  const SVG = 'http://www.w3.org/2000/svg';
  const ICONES = {
    alca: 'M9 6a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm0 6a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm0 6a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm9-12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm0 6a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm0 6a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z',
    video: 'M17 10.5V7a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11z',
    mic: 'M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11z',
    lista: 'M4 5h16v2H4zm0 6h16v2H4zm0 6h10v2H4z',
    parar: 'M7 7h10v10H7z',
    certo: 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z',
    legenda:
      'M19 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM11 11H9.5v-.5h-2v3h2V13H11v1a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1zm7 0h-1.5v-.5h-2v3h2V13H18v1a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1z',
    chat: 'M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zM6 9h12v2H6zm8 5H6v-2h8zm4-6H6V6h12z',
    fechar: 'M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z',
  };

  function icone(nome, tam = 18) {
    const s = document.createElementNS(SVG, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('width', String(tam));
    s.setAttribute('height', String(tam));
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

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: "Google Sans", Roboto, "Segoe UI", Arial, sans-serif; }
    .caixa { position: relative; }
    .painel { display: flex; align-items: center; gap: 4px; height: 44px; padding: 0 6px 0 2px; border-radius: 22px;
      background: rgba(32,33,36,.96); color: #e8eaed; font-size: 13px; font-weight: 500; user-select: none;
      box-shadow: 0 6px 18px rgba(0,0,0,.35), inset 0 0 0 1px rgba(255,255,255,.08); }
    .alca { width: 18px; height: 32px; display: grid; place-items: center; color: #80868b; cursor: grab; border-radius: 8px; touch-action: none; }
    .alca:active { cursor: grabbing; }
    .alca svg { fill: currentColor; }
    .marca { font-weight: 800; font-size: 15px; letter-spacing: -.4px; color: #fff; padding: 0 6px 0 0; line-height: 1; }
    .marca b { color: #4d8dff; }
    button { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 10px;
      border-radius: 16px; color: inherit; white-space: nowrap; transition: background-color .15s, color .15s; }
    button:focus-visible { outline: 2px solid #8ab4f8; outline-offset: 1px; }
    button svg { fill: currentColor; flex: none; }
    .gravar { background: #0b63f6; color: #fff; padding: 0 14px 0 11px; font-weight: 600; }
    .gravar:hover { background: #2a77ff; }
    .ponto { width: 10px; height: 10px; border-radius: 50%; background: #ff5147; flex: none; }
    .gravar .ponto { box-shadow: 0 0 0 2px #fff; }
    .modo { display: inline-flex; background: rgba(255,255,255,.07); border-radius: 16px; padding: 2px; }
    .modo button { height: 28px; width: 32px; padding: 0; justify-content: center; border-radius: 14px; color: #9aa0a6; }
    .modo button[aria-checked="true"] { background: rgba(138,180,248,.22); color: #d2e3fc; }
    .rec { display: inline-flex; align-items: center; gap: 8px; padding: 0 8px 0 6px; font-variant-numeric: tabular-nums; font-weight: 600; font-size: 14px; }
    .pulsa { animation: pulsa 1.4s ease-in-out infinite; }
    @keyframes pulsa { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: .35; transform: scale(.8); } }
    .legendas { color: #bdc1c6; font-weight: 500; }
    .legendas[data-situacao="ok"] { color: #81c995; }
    .legendas[data-situacao="desligadas"], .legendas[data-situacao="sem-leitura"] { color: #fdd663; }
    .legendas:hover, .aviso:hover, .biblioteca:hover, .modo button:hover, .abrir-salva:hover { background: rgba(255,255,255,.08); }
    .aviso, .biblioteca { width: 32px; padding: 0; justify-content: center; color: #bdc1c6; }
    .parar { background: rgba(242,139,130,.16); color: #f6aea9; font-weight: 600; }
    .parar:hover { background: rgba(242,139,130,.28); }
    .ok { color: #81c995; gap: 6px; align-items: center; padding: 0 6px; font-weight: 600; }
    .ok svg { fill: currentColor; }
    .abrir-salva { color: #8ab4f8; font-weight: 600; }
    .espera { gap: 8px; align-items: center; padding: 0 10px; }
    .giro { width: 14px; height: 14px; border: 2px solid rgba(255,255,255,.25); border-top-color: #8ab4f8; border-radius: 50%; animation: giro .8s linear infinite; }
    @keyframes giro { to { transform: rotate(360deg); } }
    .so-pronto, .so-espera, .so-gravando, .so-salva { display: none !important; }
    .painel[data-estado="pronto"] .so-pronto,
    .painel[data-estado="iniciando"] .so-espera, .painel[data-estado="parando"] .so-espera, .painel[data-estado="salvando"] .so-espera,
    .painel[data-estado="gravando"] .so-gravando,
    .painel[data-estado="salva"] .so-salva { display: inline-flex !important; }
    .balao { position: absolute; left: 0; bottom: calc(100% + 10px); width: max-content; max-width: 360px; display: flex; gap: 8px; align-items: flex-start;
      padding: 11px 8px 11px 14px; border-radius: 12px; background: #303134; color: #e8eaed; font-size: 13px; line-height: 1.45;
      box-shadow: 0 8px 24px rgba(0,0,0,.45); border-left: 3px solid #8ab4f8; }
    .balao.embaixo { bottom: auto; top: calc(100% + 10px); }
    .balao[hidden] { display: none; }
    .balao[data-tipo="erro"] { border-left-color: #fdd663; }
    .balao[data-tipo="sucesso"] { border-left-color: #81c995; }
    .balao-texto { padding-top: 2px; }
    .balao-acao { color: #8ab4f8; font-weight: 600; height: 24px; padding: 0 8px; }
    .balao-acao:hover { background: rgba(138,180,248,.12); }
    .balao-fechar { width: 24px; height: 24px; padding: 0; justify-content: center; border-radius: 12px; color: #9aa0a6; }
    .balao-fechar:hover { background: rgba(255,255,255,.08); }
  `;

  let host = null;
  let ui = null;
  let posicao = null; // { left, top } em px

  function montar() {
    if (host || !document.body) return;
    host = el('div', { id: 'gravador-reunioes-ibpo' });
    host.style.setProperty('position', 'fixed', 'important');
    host.style.setProperty('z-index', '2147483000', 'important');
    const raiz = host.attachShadow({ mode: 'open' });
    try {
      const folha = new CSSStyleSheet();
      folha.replaceSync(CSS);
      raiz.adoptedStyleSheets = [folha];
    } catch {
      raiz.append(el('style', { texto: CSS }));
    }

    ui = {};
    ui.painel = el(
      'div',
      { class: 'painel', 'data-estado': 'pronto', role: 'toolbar', 'aria-label': 'Gravador de reuniões iBPO' },
      (ui.alca = el('span', { class: 'alca', title: 'Arraste para mudar de lugar' }, icone('alca', 16))),
      el('span', { class: 'marca', 'aria-hidden': 'true' }, 'i', el('b', { texto: 'bpo' })),
      (ui.gravar = el('button', { class: 'gravar so-pronto', title: 'Gravar e transcrever esta reunião', onclick: () => comecar() }, el('span', { class: 'ponto' }), 'Gravar')),
      el(
        'div',
        { class: 'modo so-pronto', role: 'radiogroup', 'aria-label': 'O que gravar' },
        (ui.modoVideo = el('button', { role: 'radio', title: 'Gravar vídeo e áudio', onclick: () => salvarConfig({ modo: 'video' }) }, icone('video', 17))),
        (ui.modoAudio = el('button', { role: 'radio', title: 'Gravar só o áudio (arquivo bem menor)', onclick: () => salvarConfig({ modo: 'audio' }) }, icone('mic', 17))),
      ),
      el('span', { class: 'espera so-espera' }, el('span', { class: 'giro' }), (ui.textoEspera = el('span', { texto: 'Confirme no Chrome…' }))),
      el('span', { class: 'rec so-gravando' }, el('span', { class: 'ponto pulsa' }), (ui.tempo = el('span', { texto: '00:00' }))),
      (ui.legendas = el('button', { class: 'legendas so-gravando', onclick: () => aoClicarLegendas() }, icone('legenda', 17), (ui.textoLegendas = el('span')))),
      el('button', { class: 'aviso so-gravando', title: 'Avisar no chat que a reunião está sendo gravada', onclick: () => avisarNoChatComRetorno() }, icone('chat', 17)),
      el('button', { class: 'parar so-gravando', title: 'Parar e salvar', onclick: () => parar('parou') }, icone('parar', 16), 'Parar'),
      el('span', { class: 'ok so-salva' }, icone('certo', 17), 'Salva'),
      el('button', { class: 'abrir-salva so-salva', onclick: () => abrirReunioes(g.id) }, 'Abrir'),
      el('button', { class: 'biblioteca', title: 'Minhas reuniões', onclick: () => abrirReunioes(null) }, icone('lista', 18)),
    );
    ui.balao = el(
      'div',
      { class: 'balao', hidden: true, role: 'status' },
      (ui.balaoTexto = el('span', { class: 'balao-texto' })),
      (ui.balaoAcao = el('button', { class: 'balao-acao', hidden: true })),
      el('button', { class: 'balao-fechar', title: 'Fechar', onclick: () => esconderBalao() }, icone('fechar', 16)),
    );
    raiz.append(el('div', { class: 'caixa' }, ui.balao, ui.painel));
    document.body.appendChild(host);
    prepararArrasto();
    aplicarPosicao();
    render();
  }

  function desmontar() {
    host?.remove();
    host = null;
    ui = null;
  }

  function aoClicarLegendas() {
    const s = situacaoDasLegendas();
    if (s === 'desligadas') {
      g.tentativasDeLegenda = 0;
      if (!ligarLegendas()) balao('erro', 'Não achei o botão de legendas. Ligue no Meet (ícone “CC” ou tecla C).', 8000);
    } else if (s === 'sem-leitura') {
      copiarDiagnostico();
    } else {
      balao('info', 'A transcrição sai das legendas do Meet. Deixe o idioma das legendas em português nas configurações do Meet.', 8000);
    }
  }

  let timerDoBalao = null;
  function balao(tipo, texto, ms = 8000, acao = null) {
    if (!ui) montar();
    if (!ui) return;
    clearTimeout(timerDoBalao);
    ui.balao.dataset.tipo = tipo;
    ui.balaoTexto.textContent = texto;
    ui.balaoAcao.hidden = !acao;
    ui.balaoAcao.onclick = acao
      ? () => {
          esconderBalao();
          acao.acao();
        }
      : null;
    if (acao) ui.balaoAcao.textContent = acao.texto;
    ui.balao.hidden = false;
    ajustarLadoDoBalao();
    if (ms) timerDoBalao = setTimeout(esconderBalao, ms);
  }

  function esconderBalao() {
    if (ui) ui.balao.hidden = true;
  }

  function ajustarLadoDoBalao() {
    if (!host || !ui) return;
    ui.balao.classList.toggle('embaixo', host.getBoundingClientRect().top < 150);
  }

  const TEXTOS_LEGENDA = {
    ok: (n) => `Transcrevendo · ${n} ${n === 1 ? 'fala' : 'falas'}`,
    esperando: () => 'Aguardando falas…',
    desligadas: () => 'Legendas desligadas · ligar',
    'sem-leitura': () => 'Não consigo ler as legendas',
  };

  function render() {
    if (!ui) return;
    ui.painel.dataset.estado = g.estado;
    const audio = config.modo === 'audio';
    ui.modoVideo.setAttribute('aria-checked', String(!audio));
    ui.modoAudio.setAttribute('aria-checked', String(audio));
    ui.gravar.title = audio ? 'Gravar o áudio e transcrever esta reunião' : 'Gravar vídeo e áudio e transcrever esta reunião';
    ui.textoEspera.textContent = g.estado === 'iniciando' ? 'Confirme no Chrome…' : 'Salvando…';
    if (g.estado === 'gravando') {
      ui.tempo.textContent = C.formatarTempo(Date.now() - g.inicio);
      const s = situacaoDasLegendas();
      const n = [...g.falas.values()].filter((f) => f.texto).length;
      ui.legendas.dataset.situacao = s;
      ui.textoLegendas.textContent = TEXTOS_LEGENDA[s](n);
      ui.legendas.title =
        s === 'sem-leitura'
          ? 'Clique para copiar um diagnóstico e mandar ao suporte'
          : s === 'desligadas'
            ? 'Clique para ligar as legendas do Meet'
            : 'A transcrição sai das legendas do Meet';
    }
  }

  // ------------------------------------------------------------ arrasto

  function aplicarPosicao() {
    if (!host) return;
    const larg = host.offsetWidth || 320;
    const alt = host.offsetHeight || 44;
    let left = posicao?.left ?? 16;
    let top = posicao?.top ?? window.innerHeight - 164;
    left = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - larg - 8));
    top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - alt - 8));
    host.style.setProperty('left', `${left}px`, 'important');
    host.style.setProperty('top', `${top}px`, 'important');
    ajustarLadoDoBalao();
  }

  function prepararArrasto() {
    let inicio = null;
    ui.alca.addEventListener('pointerdown', (e) => {
      const r = host.getBoundingClientRect();
      inicio = { x: e.clientX, y: e.clientY, left: r.left, top: r.top };
      ui.alca.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    ui.alca.addEventListener('pointermove', (e) => {
      if (!inicio) return;
      posicao = { left: inicio.left + e.clientX - inicio.x, top: inicio.top + e.clientY - inicio.y };
      aplicarPosicao();
    });
    const soltar = () => {
      if (!inicio) return;
      inicio = null;
      chrome.storage.local.set({ posicaoDoPainel: posicao }).catch(() => {});
    };
    ui.alca.addEventListener('pointerup', soltar);
    ui.alca.addEventListener('pointercancel', soltar);
  }

  window.addEventListener('resize', () => aplicarPosicao());

  // ------------------------------------------------- vigia da chamada

  let foraDaChamada = 0;
  setInterval(() => {
    if (!contextoValido()) return; // extensão atualizada: o botão avisa para recarregar a página
    if (estaNaChamada()) {
      foraDaChamada = 0;
      if (!host) montar();
    } else if (host) {
      foraDaChamada++;
      if (foraDaChamada >= 2) {
        if (g.estado === 'gravando') parar('saiu'); // saiu da reunião = para e salva
        else if (g.estado === 'pronto') desmontar();
      }
    }
    if (g.estado === 'gravando') render();
  }, 1000);

})();
