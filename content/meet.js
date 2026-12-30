/*
 * Gravador de Reuniões iBPO — dentro do Google Meet.
 *
 * Ao entrar na chamada, a transcrição começa sozinha: liga as legendas do Meet e guarda só o texto
 * (o Chrome não deixa gravar a tela sem a pessoa clicar). O botão "Gravar" acrescenta o vídeo. Ao gravar:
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
  let ajustesLidos = false; // antes disso não dá para saber se é para transcrever sozinho
  let naoTranscrever = null; // { sala, em }: a pessoa disse "Não transcrever" nesta sala
  chrome.storage.local
    .get(['config', 'posicaoDoPainel', 'naoTranscrever'])
    .then(({ config: c, posicaoDoPainel, naoTranscrever: n }) => {
      config = { ...C.CONFIG_PADRAO, ...(c || {}) };
      naoTranscrever = n || null;
      ajustesLidos = true;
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

  /*
   * O Meet tem dois formatos de botão na barra, e nos dois o aria-pressed diz se as legendas estão ligadas:
   *  - "Ativar legendas (c)": o clique liga direto;
   *  - "Legendas e tradução" (visto em dez/2026): o clique só abre um menu, e o "Ativar legendas" fica dentro dele.
   */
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
    if (b) return b.getAttribute('aria-pressed') === 'true';
    // sem o botão, só a área "Legendas" conta: o bloco interno usado na leitura pode existir com elas desligadas
    return [...document.querySelectorAll('[role="region"][aria-label]')].some((r) => ROTULO_LEGENDA.test(r.getAttribute('aria-label')));
  }

  const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

  // Espera até `teste()` devolver algo; no fim do prazo, devolve o que houver.
  async function esperarPor(teste, ms) {
    const fim = Date.now() + ms;
    while (!teste() && Date.now() < fim) await dormir(100);
    return teste();
  }

  const soAbreMenu = (b) => b.hasAttribute('aria-haspopup');

  // O "Ativar legendas" que aparece dentro de um menu aberto (nunca o "Desativar").
  function itemDeLigarLegendas() {
    for (const b of document.querySelectorAll('[role="dialog"] button, [role="menu"] button, [role="menuitem"], [role="menuitemcheckbox"]')) {
      if (b.getAttribute('aria-checked') === 'true' || !b.getClientRects().length) continue;
      if (C.rotuloLigaLegendas(b.getAttribute('aria-label') || C.linhasUteis(b.innerText).join(' '))) return b;
    }
    return null;
  }

  // "Mais opções para Fulano" (o de cada pessoa) não serve.
  function botaoMaisOpcoes() {
    const botoes = [...document.querySelectorAll('button[aria-label][aria-haspopup]')];
    return botoes.find((b) => /^(mais opções|more options|más opciones)$/i.test(b.getAttribute('aria-label').trim())) || null;
  }

  // Atalho do próprio Meet. É liga/desliga: só vale com a certeza de que elas estão desligadas.
  function apertarTeclaC() {
    for (const tipo of ['keydown', 'keypress', 'keyup']) {
      document.body.dispatchEvent(
        new KeyboardEvent(tipo, { key: 'c', code: 'KeyC', keyCode: 67, which: 67, bubbles: true, cancelable: true }),
      );
    }
  }

  async function ligarPeloMenu(botao) {
    const jaAberto = botao.getAttribute('aria-expanded') === 'true';
    if (!jaAberto) botao.click();
    const item = await esperarPor(itemDeLigarLegendas, 1500);
    item?.click();
    const ligou = item ? await esperarPor(legendasLigadas, 2500) : false;
    // fecha o menu que o gravador abriu (não um que a pessoa já tinha aberto); a animação do Meet leva quase 1 s
    const fechado = () => !botao.isConnected || botao.getAttribute('aria-expanded') !== 'true';
    for (let i = 0; !jaAberto && !fechado() && i < 2; i++) {
      botao.click();
      await esperarPor(fechado, 1500);
    }
    return ligou;
  }

  let ligandoLegendas = null;

  // Uma tentativa por vez: duas juntas apertariam a tecla C duas vezes, e a segunda desligaria.
  function ligarLegendas() {
    ligandoLegendas ??= tentarLigarLegendas()
      .catch((e) => {
        console.warn(LOG, 'ligar legendas', e);
        return legendasLigadas();
      })
      .finally(() => (ligandoLegendas = null));
    return ligandoLegendas;
  }

  async function tentarLigarLegendas() {
    if (legendasLigadas()) return true;
    const direto = botaoDeLegendas();
    if (direto && !soAbreMenu(direto)) {
      direto.click();
      if (await esperarPor(legendasLigadas, 2000)) return true;
    }
    apertarTeclaC();
    if (await esperarPor(legendasLigadas, 2000)) return true;
    const menu = botaoDeLegendas();
    if (menu && soAbreMenu(menu)) return ligarPeloMenu(menu);
    const mais = menu ? null : botaoMaisOpcoes(); // em janela pequena o botão pode ir para lá
    return mais ? ligarPeloMenu(mais) : legendasLigadas();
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

  // O nome do evento do Google Agenda aparece no canto de baixo do Meet só DEPOIS de entrar
  // (por isso ele é lido de novo ao parar). O Meet não tem seletor estável: vale o primeiro
  // que trouxer um texto diferente do código da sala.
  function tituloDoMeet() {
    const codigo = C.codigoDaSala(location.href);
    const candidatos = [
      document.querySelector('[data-meeting-title]')?.getAttribute('data-meeting-title'),
      document.querySelector('.u6vdEc')?.textContent,
    ];
    for (const t of candidatos) {
      const limpo = String(t || '').replace(/\s+/g, ' ').trim();
      if (limpo && limpo.toLowerCase() !== codigo && limpo.length <= 200) return limpo;
    }
    return '';
  }

  // ------------------------------------------------------- estado

  let g = gravacaoNova();
  let jaGravou = false; // nesta chamada: se a gravação parar, o aviso do topo diz que parou
  let paradaDeProposito = false; // parou de gravar sem sair da chamada: a transcrição não recomeça sozinha
  let foraDaChamada = 0; // segundos seguidos sem o botão de sair (o vigia, no fim do arquivo)
  const crm = { lead: '', semConta: undefined }; // o que se sabe da conta e do lead desta sala

  function gravacaoNova() {
    return {
      estado: 'pronto', // pronto | transcrevendo | iniciando | gravando | parando | salvando | salva
      soTexto: false, // transcrevendo sem vídeo (continua valendo enquanto o Chrome pede para compartilhar)
      registrada: false, // já existe em Minhas reuniões: a de só texto nasce na primeira fala
      continua: false, // continua a transcrição que parou há pouco nesta mesma sala
      dispensada: false, // "Não transcrever"
      avisados: false, // o aviso já foi para o chat
      id: null,
      inicio: 0,
      gravandoDesde: 0, // quando o vídeo começou (pode ser depois da transcrição)
      seq: 0,
      modo: 'video',
      mime: '',
      gravador: null,
      leve: null, // gravador da versão leve (540p, 3 quadros/s)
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
      legendasJaLigaram: false,
      totalSalvo: 0,
      ultimaFalaEm: 0,
      ligandoAte: 0, // até quando dizer "ligando as legendas"
      semLegendaDesde: 0,
      erroAoGuardar: '',
      erroEm: 0,
    };
  }

  // As legendas estão sendo lidas agora, com ou sem vídeo?
  const captando = () => g.estado === 'gravando' || g.soTexto;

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
      ...(g.gravandoDesde > g.inicio ? { videoDesdeMs: g.gravandoDesde - g.inicio } : {}),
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
    else if (msg?.tipo === 'erro') {
      Object.assign(g, { erroAoGuardar: String(msg.mensagem || 'erro desconhecido'), erroEm: Date.now() });
      balao('erro', `Problema ao guardar a gravação: ${msg.mensagem}`);
    }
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
    if (!falas.length) return;
    registrar();
    enfileirar(() => postar({ tipo: 'falas', falas }));
  }

  /** A reunião só de texto entra em Minhas reuniões quando alguém fala: entrar e sair não deixa nada na lista. */
  function registrar() {
    if (g.registrada) return;
    g.registrada = true;
    const msg = { tipo: g.continua ? 'retomar' : 'inicio', reuniao: dadosDaReuniao() };
    enfileirar(() => postar(msg));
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
        g.ultimaFalaEm = Date.now();
        g.sujas.add(id);
      }
    }
  }

  // Durante a gravação: insiste até ligar. Se já tinham ligado e alguém desligou, religa só mais 2 vezes.
  function ligarLegendasSePreciso() {
    if (legendasLigadas()) {
      if (!g.legendasJaLigaram) {
        g.legendasJaLigaram = true;
        g.tentativasDeLegenda = 0;
      }
      return;
    }
    const t = Date.now();
    if (ligandoLegendas || !estaNaChamada()) return;
    if (g.soTexto && !botaoDeLegendas() && !botaoMaisOpcoes()) {
      // Sala de espera, ou a barra ainda não apareceu: só a tecla C, de vez em quando, sem gastar as tentativas.
      if (t - g.inicio < 5000 || t - g.ultimaTentativaDeLegenda < 30000) return;
      g.ultimaTentativaDeLegenda = t;
      ligarLegendas();
      return;
    }
    if (t - g.ultimaTentativaDeLegenda < 12000) return;
    if (g.tentativasDeLegenda >= (g.legendasJaLigaram ? 2 : 8)) return;
    g.ultimaTentativaDeLegenda = t;
    g.tentativasDeLegenda++;
    ligarLegendas();
  }

  // Ao começar a gravar: liga e só então diz o que aconteceu de verdade.
  async function ligarLegendasAoComecar(gravacao, temMicrofone) {
    esconderBalao(); // o de "clique em Compartilhar" já cumpriu o papel
    gravacao.ultimaTentativaDeLegenda = Date.now();
    gravacao.tentativasDeLegenda++;
    gravacao.ligandoAte = Date.now() + 15000;
    const ligou = await ligarLegendas();
    gravacao.ligandoAte = 0;
    render();
    if (g !== gravacao || g.estado !== 'gravando') return;
    // O aviso no chat fica no balão (o painel só tem o essencial); nos Ajustes dá para deixar automático.
    const avisar = config.avisarNoChat || g.avisados ? null : { texto: 'Avisar no chat', acao: () => avisarNoChatComRetorno() };
    if (!temMicrofone) {
      balao('erro', 'Gravando, mas sem o seu microfone: a sua voz pode não entrar no arquivo (a transcrição continua).', 0, avisar);
    } else if (ligou) {
      balao('sucesso', 'Gravando. As legendas do Meet foram ligadas: é delas que sai a transcrição.', 10000, avisar);
    } else {
      balao('erro', 'Gravando, mas as legendas do Meet não ligaram. Vou continuar tentando; se puder, aperte a tecla C na reunião.', 0, avisar);
    }
    // depois das legendas: com o chat aberto, o Meet recebe a tecla C como texto
    if (config.avisarNoChat) setTimeout(() => avisarNoChatComRetorno(), 800);
  }

  function situacaoDasLegendas() {
    const n = [...g.falas.values()].filter((f) => f.texto).length;
    if (n) return 'ok';
    if (!legendasLigadas()) return botaoDeLegendas() ? 'desligadas' : 'sem-botao';
    const regiao = regiaoDeLegendas();
    const temTexto = regiao && C.linhasUteis(regiao.innerText).join(' ').length > 40;
    if (temTexto && Date.now() - g.inicio > 60000) return 'sem-leitura';
    return 'esperando';
  }

  // Como as legendas estão AGORA (a de cima conta a reunião inteira: com uma fala lida, ela é sempre "ok").
  // O botão do Meet some por instantes quando a tela muda: só vale como desligada depois de 2,5 s.
  function legendasAgora() {
    if (legendasLigadas()) {
      g.semLegendaDesde = 0;
      return captando() && situacaoDasLegendas() === 'sem-leitura' ? 'sem-leitura' : 'ligadas';
    }
    if (!captando()) return 'desligadas';
    const agora = Date.now();
    if (agora < g.ligandoAte) return 'ligando';
    g.semLegendaDesde ||= agora;
    return g.legendasJaLigaram && agora - g.semLegendaDesde < 2500 ? 'ligadas' : 'desligadas';
  }

  // ----------------------------------------------- só a transcrição

  let conferindoSala = false;
  let pedida = false; // a pessoa clicou em transcrever: vale mesmo com o começo automático desligado

  function podeTranscreverSozinho() {
    if (!ajustesLidos || (config.transcreverSozinho === false && !pedida) || conferindoSala || g.dispensada) return false;
    // depois de "Parar", só volta se a pessoa pedir; a que acabou porque a chamada caiu recomeça na volta
    if (g.estado !== 'pronto' && !(g.estado === 'salva' && g.modo === 'texto')) return false;
    return !paradaDeProposito && !C.naoTranscreverAinda(naoTranscrever, C.codigoDaSala(location.href));
  }

  async function comecarTranscricao() {
    const sala = C.codigoDaSala(location.href);
    const antes = g;
    const estado = g.estado;
    conferindoSala = true;
    const aberta = await chrome.runtime.sendMessage({ tipo: 'transcricao-da-sala', sala }).catch(() => null);
    conferindoSala = false;
    // enquanto conferia, a pessoa pode ter clicado em Gravar ou saído
    if (g !== antes || g.estado !== estado || !estaNaChamada()) return;
    if (g.porta) g.porta.disconnect();
    esconderBalao();
    const agora = Date.now();
    g = Object.assign(gravacaoNova(), {
      estado: 'transcrevendo',
      soTexto: true,
      modo: 'texto',
      id: aberta?.id || crypto.randomUUID(),
      inicio: aberta?.inicio || agora,
      proximaFala: aberta?.proximaFala || 0,
      continua: Boolean(aberta),
      ligandoAte: agora + 15000,
    });
    g.timers.push(setInterval(tiqueDoTexto, 700), setInterval(enviarFalas, 2500), setInterval(() => g.registrada && enfileirar(() => postar({ tipo: 'sinal' })), 20000));
    render();
  }

  function tiqueDoTexto() {
    if (!g.soTexto) return;
    if (!contextoValido()) {
      // extensão atualizada no meio: o aviso do topo manda recarregar; daqui em diante nada seria guardado
      g.timers.forEach(clearInterval);
      return;
    }
    lerETentarLigar();
    // Nos Ajustes, "Avisar no chat" ligado: espera outra pessoa falar, porque quem entra depois não vê a mensagem.
    if (config.avisarNoChat && !g.avisados && !g.avisando && [...g.falas.values()].some((f) => f.texto && !['Você', 'Sem nome', config.seuNome].includes(f.quem))) {
      g.avisando = true;
      avisarNoChatComRetorno();
    }
    render();
  }

  // Fim da transcrição sem vídeo. Sem nenhuma fala, não há o que guardar.
  function pararTexto(motivo) {
    if (!g.soTexto) return;
    g.timers.forEach(clearInterval);
    g.timers = [];
    try {
      lerLegendas();
    } catch {
      /* segue */
    }
    enviarFalas();
    g.soTexto = false;
    if (motivo === 'dispensou' && g.continua) registrar(); // o "não" vale também para a parte de antes
    if (!g.registrada) {
      g = Object.assign(gravacaoNova(), { dispensada: g.dispensada });
      return render();
    }
    g.motivo = motivo;
    encerrar();
  }

  /** "Não transcrever", no aviso do topo. O que já foi escrito fica só no computador, até a pessoa decidir. */
  function pararDeTranscrever() {
    lembrarNaoTranscrever({ sala: C.codigoDaSala(location.href), em: Date.now() });
    g.dispensada = true;
    pararTexto('dispensou');
    if (g.estado === 'pronto') balao('sucesso', 'Certo: esta reunião não está sendo transcrita.', 0, { texto: 'Voltar a transcrever', acao: () => voltarATranscrever() });
  }

  function voltarATranscrever(id) {
    if (!contextoValido()) return balao('erro', 'A extensão foi atualizada. Recarregue a página do Meet (F5) para transcrever.');
    lembrarNaoTranscrever(null);
    pedida = true;
    paradaDeProposito = false;
    if (id) chrome.runtime.sendMessage({ tipo: 'nuvem-escolher', id, enviar: true, esperar: true }).catch(() => {});
    if (g.estado === 'pronto' || g.estado === 'salva') Object.assign(g, { dispensada: false, estado: 'pronto' }); // o vigia recomeça em até 1 segundo
  }

  function lembrarNaoTranscrever(n) {
    naoTranscrever = n;
    chrome.storage.local.set({ naoTranscrever: n }).catch(() => {});
  }

  async function apagarTexto(id) {
    const r = await chrome.runtime.sendMessage({ tipo: 'apagar-transcricao', id }).catch(() => null);
    if (r?.ok) balao('sucesso', 'Apagado: não ficou nada desta reunião.', 8000);
    else balao('erro', 'Não consegui apagar por aqui. Abra a reunião e use Mais › Apagar reunião.', 0, { texto: 'Abrir', acao: () => abrirReunioes(id) });
  }

  // ---------------------------------------------------------- gravação

  // Sempre vídeo e áudio (o modo "só áudio" saiu na 1.0.2; as reuniões antigas nele continuam abrindo).
  function escolherFormato() {
    const opcoes = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'];
    return opcoes.find((t) => MediaRecorder.isTypeSupported(t)) || '';
  }

  // O gravador do Chrome só fecha um trecho quando tem imagem nova E som novo. Com a tela parada
  // (câmeras desligadas, aba escondida, janela minimizada) a captura da guia não manda quadro
  // nenhum, e ele segura a reunião inteira na memória da aba até o fim: quem saía da chamada e
  // fechava a aba na hora ficava só com os primeiros segundos do vídeo. Aqui, sem imagem nova
  // há quase 1 segundo, o último quadro é repetido, e os pedaços seguem indo de 4 em 4 segundos.
  function manterImagemAndando(trilha) {
    const semRepetidor = { trilha, parar() {} };
    if (!trilha || typeof MediaStreamTrackProcessor !== 'function' || typeof MediaStreamTrackGenerator !== 'function') return semRepetidor;
    let leitor;
    let gerador;
    let escritor;
    try {
      leitor = new MediaStreamTrackProcessor({ track: trilha }).readable.getReader();
      gerador = new MediaStreamTrackGenerator({ kind: 'video' });
      escritor = gerador.writable.getWriter();
    } catch (e) {
      console.warn(LOG, 'repetidor de quadros', e);
      return semRepetidor;
    }
    gerador.contentHint = trilha.contentHint;
    let vivo = true;
    let ultimo = null; // cópia do último quadro, para repetir
    let tempo = -1; // timestamp (µs) do último quadro escrito
    let escritoEm = 0;
    let lousa = null;
    let repetidos = 0;
    // A cópia é desenhada do zero: um clone do quadro levaria junto a hora da captura antiga, e o
    // gravador do Chrome travava de vez com a imagem "voltando no tempo".
    const copiaDoUltimo = (timestamp) => {
      const largura = ultimo.displayWidth;
      const altura = ultimo.displayHeight;
      if (!lousa || lousa.width !== largura || lousa.height !== altura) lousa = new OffscreenCanvas(largura, altura);
      lousa.getContext('2d').drawImage(ultimo, 0, 0, largura, altura);
      return new VideoFrame(lousa, { timestamp });
    };
    const escrever = (quadro) => {
      // o tempo nunca volta: um quadro real que chega logo depois de uma repetição vai para depois dela
      if (quadro.timestamp <= tempo) {
        const ajustado = new VideoFrame(quadro, { timestamp: tempo + 1000 });
        quadro.close();
        quadro = ajustado;
      }
      tempo = quadro.timestamp;
      escritoEm = performance.now();
      escritor.write(quadro).catch(() => quadro.close());
    };
    const timer = setInterval(() => {
      if (!vivo || !ultimo || performance.now() - escritoEm < 900) return;
      try {
        escrever(copiaDoUltimo(tempo + Math.round((performance.now() - escritoEm) * 1000)));
        repetidos++;
      } catch (e) {
        console.warn(LOG, 'repetidor de quadros', e);
      }
    }, 1000);
    const parar = () => {
      if (!vivo) return;
      vivo = false;
      if (repetidos) console.info(LOG, `imagem parada: ${repetidos} quadros repetidos`);
      clearInterval(timer);
      ultimo?.close();
      ultimo = null;
      leitor.cancel().catch(() => {});
      gerador.stop();
    };
    (async () => {
      try {
        for (;;) {
          const { value: quadro, done } = await leitor.read();
          if (done) break;
          if (!vivo) {
            quadro.close();
            break;
          }
          ultimo?.close();
          ultimo = quadro.clone();
          escrever(quadro);
        }
      } catch (e) {
        if (vivo) console.warn(LOG, 'repetidor de quadros', e);
      }
      parar();
    })();
    return { trilha: gerador, parar };
  }

  // Versão leve (540p, 3 quadros/s, ~25 MB por hora) gravada junto com a normal: é a que fica
  // depois de 3 dias. Se o navegador não conseguir, a gravação normal segue sem ela.
  async function gravarVersaoLeve(video, audio) {
    const L = C.VERSAO_LEVE;
    const mime = L.formatos.find((t) => MediaRecorder.isTypeSupported(t));
    if (!video || !audio || !mime) return null;
    const faixas = [video.clone(), audio.clone()];
    const [imagem] = faixas;
    try {
      await imagem.applyConstraints({ width: { max: L.largura }, height: { max: L.altura }, frameRate: { max: L.quadros } });
    } catch {
      await imagem.applyConstraints({ frameRate: { max: L.quadros } }).catch(() => {});
    }
    imagem.contentHint = 'text'; // tela compartilhada: nitidez antes de movimento
    const repetidor = manterImagemAndando(imagem);
    let rec;
    try {
      rec = new MediaRecorder(new MediaStream([repetidor.trilha, faixas[1]]), { mimeType: mime, videoBitsPerSecond: L.videoBps, audioBitsPerSecond: L.audioBps });
    } catch (e) {
      repetidor.parar();
      faixas.forEach((x) => x.stop());
      throw e;
    }
    let seq = 0;
    const leve = { rec, faixas, repetidor, mime: rec.mimeType || mime };
    leve.parou = new Promise((ok) => {
      rec.onstop = ok;
      rec.onerror = (ev) => {
        console.warn(LOG, 'versão leve', ev.error);
        ok();
      };
    });
    rec.ondataavailable = (ev) => {
      if (!ev.data || !ev.data.size) return;
      const n = seq++;
      enfileirar(async () => postar({ tipo: 'pedaco', leve: true, seq: n, mime: leve.mime, dados: await emBase64(ev.data) }));
    };
    rec.start(6000);
    return leve;
  }

  function pararVersaoLeve() {
    const leve = g.leve;
    if (!leve) return Promise.resolve();
    try {
      if (leve.rec.state !== 'inactive') leve.rec.stop();
    } catch {
      /* já parada */
    }
    // o último pedaço chega antes do onstop; 3 s de limite para não segurar o fim da gravação
    return Promise.race([leve.parou, new Promise((ok) => setTimeout(ok, 3000))]);
  }

  function soltarVersaoLeve() {
    g.leve?.repetidor.parar();
    g.leve?.faixas.forEach((t) => t.stop());
  }

  async function comecar() {
    if (!['pronto', 'transcrevendo', 'salva'].includes(g.estado)) return;
    if (!contextoValido()) return balao('erro', 'A extensão foi atualizada. Recarregue a página do Meet (F5) para gravar.');
    if (!g.soTexto) {
      if (g.porta) g.porta.disconnect();
      g = gravacaoNova();
    }
    // A chamada pode acabar com a janela do Chrome ainda aberta: a transcrição já foi salva, e a resposta não vale mais.
    const esta = g;
    const desistiu = () => g !== esta || g.estado !== 'iniciando';
    const voltar = () => {
      g.estado = g.soTexto ? 'transcrevendo' : 'pronto'; // sem o vídeo, a transcrição segue
      render();
    };
    aviso.recolhido = '';
    g.estado = 'iniciando';
    render();
    balao('info', 'Na janela do Chrome, deixe ligado “Compartilhar áudio da guia” e clique em Compartilhar.', 0);

    let ctx = null;
    try {
      ctx = new AudioContext(); // criado no clique, para o Chrome deixar tocar
    } catch {
      /* cria depois */
    }

    let tela;
    try {
      tela = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { max: 1280 }, height: { max: 720 }, frameRate: { ideal: 15, max: 15 } },
        audio: { suppressLocalAudioPlayback: false, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
        surfaceSwitching: 'exclude',
        systemAudio: 'exclude',
        monitorTypeSurfaces: 'exclude',
      });
    } catch (e) {
      ctx?.close().catch(() => {});
      if (desistiu()) return;
      voltar();
      return balao(
        'erro',
        e?.name === 'NotAllowedError'
          ? 'A gravação não começou: é preciso clicar em “Compartilhar” na janela do Chrome.'
          : `Não consegui começar a gravar (${e?.message || e}).`,
      );
    }

    if (desistiu()) return soltarMidia(tela, null, ctx);
    const audioDaAba = tela.getAudioTracks();
    if (!audioDaAba.length) {
      tela.getTracks().forEach((t) => t.stop());
      ctx?.close().catch(() => {});
      voltar();
      return balao('erro', 'Faltou o áudio: na janela do Chrome, deixe ligado “Compartilhar áudio da guia”. Sem ele, as vozes dos outros não entram.');
    }

    let mic = null;
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      g.avisos.push('sem-microfone');
    }
    if (desistiu()) return soltarMidia(tela, mic, ctx);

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
      // a versão leve recebe a imagem original (ela mesma a reduz e passa pelo repetidor dela)
      g.repetidor = manterImagemAndando(video);
      if (video) faixas.unshift(g.repetidor.trilha);
      // Sem som novo o gravador também segura tudo: o áudio do Chrome não pode ficar suspenso.
      ctx.onstatechange = () => {
        if (g.ctx === ctx && ctx.state === 'suspended' && (g.estado === 'gravando' || g.estado === 'iniciando')) ctx.resume().catch(() => {});
      };
      const mime = escolherFormato();
      const gravador = new MediaRecorder(new MediaStream(faixas), {
        ...(mime ? { mimeType: mime } : {}),
        videoBitsPerSecond: 1_000_000,
        audioBitsPerSecond: 96_000,
      });
      const agora = Date.now();
      // Já havia falas: o vídeo entra na mesma reunião, e os tempos delas continuam contando do começo.
      if (g.soTexto) enviarFalas();
      const naMesma = g.registrada;
      Object.assign(g, { id: g.id || crypto.randomUUID(), inicio: naMesma ? g.inicio : agora, gravandoDesde: agora, modo: 'video', mime: gravador.mimeType || mime, gravador, tela, mic, ctx });
      g.ultimoPedacoEm = agora;

      gravador.ondataavailable = (ev) => {
        if (!ev.data || !ev.data.size) return;
        g.ultimoPedacoEm = Date.now();
        enviarPedaco(ev.data);
      };
      gravador.onstop = () => pararVersaoLeve().then(encerrar);
      gravador.onerror = (ev) => {
        balao('erro', `A gravação parou com erro: ${ev.error?.message || 'desconhecido'}.`);
        parar('erro');
      };
      // "Parar compartilhamento" na barra do Chrome encerra a gravação.
      for (const t of tela.getTracks()) t.addEventListener('ended', () => parar('parou'));

      if (naMesma) enfileirar(() => postar({ tipo: 'video', reuniao: dadosDaReuniao() }));
      else postar({ tipo: 'inicio', reuniao: dadosDaReuniao() });
      g.registrada = true;
      gravador.start(4000);
      try {
        g.leve = await gravarVersaoLeve(video, destino.stream.getAudioTracks()[0]);
      } catch (e) {
        console.warn(LOG, 'versão leve não começou', e);
      }
      g.timers.forEach(clearInterval); // os da transcrição sem vídeo
      Object.assign(g, { estado: 'gravando', soTexto: false, timers: [setInterval(tique, 700), setInterval(enviarFalas, 2500)] });
      ligarLegendasAoComecar(g, Boolean(mic));
    } catch (e) {
      console.error(LOG, e);
      soltarVersaoLeve();
      g.repetidor?.parar();
      soltarMidia(tela, mic, ctx);
      voltar();
      balao('erro', `Não consegui começar a gravar (${e?.message || e}).`);
    }
    render();
  }

  function tique() {
    if (g.estado !== 'gravando') return;
    if (g.ctx?.state === 'suspended') g.ctx.resume().catch(() => {});
    const parado = Date.now() - g.ultimoPedacoEm;
    if (parado > 15000 && !g.avisouParado) {
      g.avisouParado = true;
      console.warn(LOG, `nenhum pedaço do vídeo há ${Math.round(parado / 1000)} s (imagem ${g.repetidor?.trilha?.readyState}, áudio ${g.ctx?.state})`);
    } else if (parado < 15000) g.avisouParado = false;
    const mudo = microfoneMudo();
    if (g.ganhoMic) g.ganhoMic.gain.value = mudo === true ? 0 : 1; // mudo no Meet = mudo na gravação
    lerETentarLigar();
    render();
  }

  function lerETentarLigar() {
    try {
      lerLegendas();
    } catch (e) {
      console.warn(LOG, 'legendas', e);
    }
    ligarLegendasSePreciso();
    if (g.registrada) informarLegendas();
  }

  // O que aconteceu com as legendas fica guardado na reunião: sem falas, a tela diz o porquê.
  function informarLegendas() {
    const situacao = situacaoDasLegendas();
    if (situacao === g.legendasInformadas) return;
    g.legendasInformadas = situacao;
    enfileirar(async () => postar({ tipo: 'legendas', situacao }));
  }

  // Saiu da chamada e fechou a aba na hora: o último pedaço (até 4 s de vídeo) ainda está indo para
  // o gravador. Nesse instante, em geral menos de 1 segundo, o Chrome pergunta antes de fechar.
  addEventListener('beforeunload', (e) => {
    if (g.soTexto || g.modo === 'texto') return enviarFalas(); // só texto: vai na hora, sem perguntar nada
    if (g.estado === 'parando' || (g.estado === 'salvando' && !g.entregue)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  function parar(motivo) {
    if (g.estado !== 'gravando') return;
    g.estado = 'parando';
    g.motivo = motivo;
    jaGravou = true;
    paradaDeProposito = motivo !== 'saiu';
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
        pararVersaoLeve(); // as duas param juntas; o onstop da normal espera a leve → encerrar()
        g.gravador.stop(); // o último pedaço chega antes do onstop
        return;
      }
    } catch {
      /* cai no encerrar */
    }
    pararVersaoLeve().then(encerrar);
  }

  function encerrar() {
    if (g.estado === 'salvando' || g.estado === 'salva') return;
    g.estado = 'salvando';
    render();
    const id = g.id;
    const motivo = g.motivo || 'parou';
    const duracaoMs = Date.now() - g.inicio;
    enviarFalas();
    const { titulo } = dadosDaReuniao();
    // "entregue" = o último pedaço e o fim já foram para o gravador: até lá, fechar a aba pergunta antes
    enfileirar(() => postar({ tipo: 'fim', motivo, duracaoMs, titulo })).then(() => {
      if (g.id === id) g.entregue = true;
    });
    soltarVersaoLeve();
    g.repetidor?.parar();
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
    const falas = `${n} ${n === 1 ? 'fala' : 'falas'}`;
    if (g.dispensada) {
      balao('sucesso', `Parei a transcrição. O que já tinha sido escrito (${falas}) está só neste computador e não vai para a nuvem.`, 0, { texto: 'Apagar o que foi escrito', acao: () => apagarTexto(id) }, { texto: 'Voltar a transcrever', acao: () => voltarATranscrever(id) });
      return fecharPorta();
    }
    const salva = g.modo === 'texto' ? `Transcrição salva, com ${falas}. O vídeo não foi gravado.` : n ? `Reunião salva, com ${n} ${n === 1 ? 'fala transcrita' : 'falas transcritas'}.` : 'Reunião salva.';
    const abrir = { texto: 'Abrir', acao: () => abrirReunioes(id) };
    const mostraPor = msg.vaiParaANuvem ? 25000 : 12000;
    if (msg.vaiParaANuvem) balao('sucesso', `${salva} A transcrição vai para ${msg.lead ? `a ficha de ${msg.lead} no CRM em 5 minutos.` : 'a nuvem da iBPO em 5 minutos; se for de um lead do CRM, aparece na ficha dele.'}`, mostraPor, { texto: 'Não enviar esta reunião', acao: () => naoEnviar(id) }, abrir);
    else balao('sucesso', salva, mostraPor, abrir);
    fecharPorta();
    setTimeout(() => {
      if (g.estado === 'salva' && g.id === id) {
        g.estado = 'pronto';
        render();
      }
    }, mostraPor);
  }

  function fecharPorta() {
    try {
      g.porta?.disconnect();
    } catch {
      /* já fechada */
    }
    g.porta = null;
    render();
  }

  async function naoEnviar(id) {
    const r = await chrome.runtime.sendMessage({ tipo: 'nuvem-escolher', id, enviar: false }).catch(() => null);
    if (r?.ok) balao('sucesso', 'Certo: esta reunião não vai para a nuvem. Ela fica só neste computador.', 10000, { texto: 'Abrir', acao: () => abrirReunioes(id) });
    else balao('erro', 'Não consegui mudar por aqui. Abra a reunião e clique em “Não enviar esta reunião”.', 0, { texto: 'Abrir', acao: () => abrirReunioes(id) });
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
    const texto = g.soTexto ? C.AVISO_SO_TRANSCRICAO : String(config.textoDoAviso || C.CONFIG_PADRAO.textoDoAviso).trim();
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
    const quem = g;
    const oQue = g.soTexto ? 'transcrita' : 'gravada';
    const ok = await avisarNoChat().catch(() => false);
    if (ok && oQue === 'transcrita') quem.avisados = true;
    render();
    balao(
      ok ? 'sucesso' : 'erro',
      ok ? 'Aviso enviado no chat da reunião.' : `Não consegui escrever no chat. Avise os participantes de viva voz que a reunião está sendo ${oQue}.`,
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
    parar: 'M7 7h10v10H7z',
    certo: 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z',
    legenda:
      'M19 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM11 11H9.5v-.5h-2v3h2V13H11v1a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1zm7 0h-1.5v-.5h-2v3h2V13H18v1a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1z',
    abrir: 'M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z',
    recolher: 'M7.4 15.4 12 10.8l4.6 4.6L18 14l-6-6-6 6z',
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
    .caixa { position: relative; z-index: 2; }
    /* O aviso no alto, no centro: cartão grande enquanto falta algo; uma linha quando está tudo certo. */
    .aviso { position: fixed; z-index: 1; top: 12px; left: 50%; transform: translateX(-50%); width: max-content; max-width: calc(100vw - 16px);
      --fundo: #202124; --letra: #e8eaed; --fraca: #bdc1c6; --ponto: #ff5147; --linha: rgba(255,255,255,.14); --botao: #0b63f6; --no-botao: #fff; color: var(--letra); font-size: 14px; line-height: 1.4; }
    .aviso[hidden] { display: none; }
    .aviso[data-tom="perigo"] { --fundo: #b3261e; --letra: #fff; --fraca: #ffe3e0; --ponto: #fff; --linha: rgba(255,255,255,.3); --botao: #fff; --no-botao: #8c1d18; }
    .aviso[data-tom="atencao"] { --fundo: #fdd663; --letra: #202124; --fraca: #3c3a2f; --ponto: #b3261e; --linha: rgba(32,33,36,.22); --botao: #202124; --no-botao: #fff; }
    .aviso[data-tom="neutro"] { --ponto: #8ab4f8; }
    .aviso-cartao { width: 600px; max-width: 100%; padding: 14px 16px 16px; border-radius: 16px; background: var(--fundo); box-shadow: 0 10px 30px rgba(0,0,0,.45), inset 0 0 0 1px var(--linha); animation: aviso-chega .25s ease-out; }
    .aviso-curto { display: none; height: 34px; padding: 0 10px 0 14px; gap: 8px; border-radius: 17px; background: var(--fundo); color: var(--letra); font-size: 13px; font-weight: 600; max-width: 100%;
      box-shadow: 0 6px 18px rgba(0,0,0,.35), inset 0 0 0 1px var(--linha); }
    .aviso.recolhido .aviso-cartao { display: none; }
    .aviso.recolhido .aviso-curto { display: inline-flex; }
    .aviso-curto > span:nth-child(2) { overflow: hidden; text-overflow: ellipsis; }
    @keyframes aviso-chega { from { opacity: 0; transform: translateY(-10px); } }
    .aviso-topo { display: flex; align-items: flex-start; gap: 10px; }
    .aviso-ponto { width: 12px; height: 12px; border-radius: 50%; background: var(--ponto); flex: none; animation: pulsa 1.4s ease-in-out infinite; }
    .aviso-topo .aviso-ponto { margin-top: 7px; }
    .aviso[data-tom="neutro"] .aviso-ponto { animation: none; }
    .aviso-titulo { flex: 1; font-size: 18px; font-weight: 700; line-height: 1.35; }
    .aviso-tempo { font-variant-numeric: tabular-nums; font-weight: 600; }
    .aviso-topo .aviso-tempo { padding-top: 2px; font-size: 15px; }
    .aviso-tempo:empty, .aviso-itens:empty, .aviso-acoes:empty, .aviso-mini:empty { display: none; }
    .aviso-recolher { width: 28px; height: 28px; padding: 0; justify-content: center; border-radius: 14px; flex: none; }
    .aviso-recolher:hover, .aviso-curto:hover .aviso-recolher { background: var(--linha); }
    .aviso-frase { margin: 4px 0 0 22px; color: var(--letra); }
    .aviso-itens { list-style: none; margin: 12px 0 0; padding: 10px 0 0 22px; border-top: 1px solid var(--linha); display: grid; gap: 5px; }
    .aviso-itens li { display: flex; align-items: baseline; gap: 8px; color: var(--fraca); }
    .aviso-itens b { color: var(--letra); font-weight: 600; }
    .aviso-marca { width: 14px; flex: none; text-align: center; font-weight: 800; color: var(--letra); }
    .aviso[data-tom="certo"] li[data-bem="true"] .aviso-marca { color: #81c995; }
    .aviso[data-tom="certo"] li[data-bem="false"] .aviso-marca { color: #fdd663; }
    .aviso-mini { flex: none; }
    .aviso-acao-mini { height: auto; padding: 0 2px; font-weight: 700; text-decoration: underline; text-underline-offset: 2px; color: var(--letra); }
    .aviso-acoes { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0 0 22px; }
    .aviso-acao { height: 38px; padding: 0 16px; border-radius: 19px; font-weight: 600; box-shadow: inset 0 0 0 1px var(--linha); }
    .aviso-acao:hover { background: var(--linha); }
    .aviso-acao.principal { background: var(--botao); color: var(--no-botao); box-shadow: none; }
    .aviso-acao.principal:hover { filter: brightness(.93); }
    .aviso button:focus-visible { outline: 2px solid var(--letra); outline-offset: 2px; }
    @media (max-width: 560px) { .aviso-titulo { font-size: 16px; } .aviso-itens, .aviso-acoes, .aviso-frase { margin-left: 0; } .aviso-itens { padding-left: 0; } }
    @media (prefers-reduced-motion: reduce) { .aviso-cartao, .aviso-ponto { animation: none; } }
    .painel { display: flex; align-items: center; gap: 4px; height: 40px; padding: 0 4px; border-radius: 20px;
      background: rgba(32,33,36,.96); color: #e8eaed; font-size: 13px; font-weight: 500; user-select: none;
      box-shadow: 0 6px 18px rgba(0,0,0,.35), inset 0 0 0 1px rgba(255,255,255,.08); }
    /* A logo é a alça: arrastar por ela muda o painel de lugar. */
    .marca { display: inline-flex; align-items: center; height: 32px; padding: 0 6px 0 9px; border-radius: 16px;
      font-weight: 800; font-size: 15px; letter-spacing: -.4px; color: #fff; line-height: 1; cursor: grab; touch-action: none; }
    .marca:hover { background: rgba(255,255,255,.06); }
    .marca:active { cursor: grabbing; }
    .marca b { color: #4d8dff; }
    button { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 10px;
      border-radius: 16px; color: inherit; white-space: nowrap; transition: background-color .15s, color .15s; }
    button:focus-visible { outline: 2px solid #8ab4f8; outline-offset: 1px; }
    button svg { fill: currentColor; flex: none; }
    .gravar { background: #0b63f6; color: #fff; padding: 0 14px 0 11px; font-weight: 600; }
    .gravar:hover { background: #2a77ff; }
    .lead { display: none; max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0 10px 0 6px; color: #bdc1c6; }
    .painel.com-lead:is([data-estado="pronto"], [data-estado="transcrevendo"]) .lead { display: inline-block; }
    .painel[data-estado="transcrevendo"] .lead { max-width: 142px; } /* o ícone das legendas ocupa o resto */
    .ponto { width: 10px; height: 10px; border-radius: 50%; background: #ff5147; flex: none; }
    .gravar .ponto { box-shadow: 0 0 0 2px #fff; }
    .rec { display: inline-flex; align-items: center; gap: 8px; padding: 0 4px 0 2px; font-variant-numeric: tabular-nums; font-weight: 600; font-size: 14px; }
    .pulsa { animation: pulsa 1.4s ease-in-out infinite; }
    @keyframes pulsa { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: .35; transform: scale(.8); } }
    .legendas { color: #9aa0a6; font-weight: 500; }
    .legendas.so-icone { width: 32px; padding: 0; justify-content: center; }
    .legendas[data-situacao="ok"] { color: #81c995; }
    .legendas[data-situacao="desligadas"], .legendas[data-situacao="sem-botao"], .legendas[data-situacao="sem-leitura"] { color: #fdd663; background: rgba(253,214,99,.1); }
    .legendas:hover, .abrir-salva:hover { background: rgba(255,255,255,.08); }
    .parar { background: rgba(242,139,130,.16); color: #f6aea9; font-weight: 600; padding: 0 12px 0 9px; }
    .parar:hover { background: rgba(242,139,130,.28); }
    .ok { color: #81c995; gap: 6px; align-items: center; padding: 0 6px; font-weight: 600; }
    .ok svg { fill: currentColor; }
    .abrir-salva { color: #8ab4f8; font-weight: 600; }
    .espera { gap: 8px; align-items: center; padding: 0 10px; }
    .giro { width: 14px; height: 14px; border: 2px solid rgba(255,255,255,.25); border-top-color: #8ab4f8; border-radius: 50%; animation: giro .8s linear infinite; }
    @keyframes giro { to { transform: rotate(360deg); } }
    .so-pronto, .so-espera, .so-gravando, .so-salva { display: none !important; }
    .painel:is([data-estado="pronto"], [data-estado="transcrevendo"]) .so-pronto,
    .painel[data-estado="transcrevendo"] .legendas,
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
    .balao-corpo { display: flex; gap: 8px; align-items: flex-start; }
    .balao-corpo.duas { flex-direction: column; gap: 6px; }
    .balao-corpo.duas .balao-acoes { margin-left: -8px; }
    .balao-texto { padding-top: 2px; }
    .balao-acoes { display: flex; gap: 4px; }
    .balao-acoes[hidden] { display: none; }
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
      // Só o essencial, como o tl;dv: a logo (que arrasta) e Gravar. "Minhas reuniões" abre pelo ícone da extensão.
      (ui.alca = el('span', { class: 'marca', title: 'Gravador de Reuniões iBPO · arraste para mudar de lugar' }, 'i', el('b', { texto: 'bpo' }))),
      (ui.gravar = el('button', { class: 'gravar so-pronto', title: 'Gravar o vídeo desta reunião', onclick: () => comecar() }, el('span', { class: 'ponto' }), 'Gravar')),
      (ui.lead = el('span', { class: 'lead' })),
      el('span', { class: 'espera so-espera' }, el('span', { class: 'giro' }), (ui.textoEspera = el('span', { texto: 'Confirme no Chrome…' }))),
      el('span', { class: 'rec so-gravando' }, el('span', { class: 'ponto pulsa' }), (ui.tempo = el('span', { texto: '00:00' }))),
      (ui.legendas = el('button', { class: 'legendas so-gravando so-icone', onclick: () => aoClicarLegendas() }, icone('legenda', 17), (ui.textoLegendas = el('span', { hidden: true })))),
      el('button', { class: 'parar so-gravando', title: 'Parar e salvar', onclick: () => parar('parou') }, icone('parar', 16), 'Parar'),
      el('span', { class: 'ok so-salva' }, icone('certo', 17), 'Salva'),
      el('button', { class: 'abrir-salva so-salva', onclick: () => abrirReunioes(g.id) }, 'Abrir'),
    );
    ui.balao = el(
      'div',
      { class: 'balao', hidden: true, role: 'status' },
      (ui.balaoCorpo = el('div', { class: 'balao-corpo' }, (ui.balaoTexto = el('span', { class: 'balao-texto' })), (ui.balaoAcoes = el('div', { class: 'balao-acoes', hidden: true })))),
      el('button', { class: 'balao-fechar', title: 'Fechar', onclick: () => esconderBalao() }, icone('fechar', 16)),
    );
    ui.aviso = montarAviso();
    raiz.append(ui.aviso.caixa, el('div', { class: 'caixa' }, ui.balao, ui.painel));
    document.body.appendChild(host);
    prepararArrasto();
    aplicarPosicao();
    render();
    mostrarLead();
  }

  document.addEventListener('visibilitychange', () => !document.hidden && ui && crm.semConta && contextoValido() && mostrarLead());

  /**
   * O nome do lead ao lado de Gravar: o link desta sala é de um compromisso dele no CRM. Sem lead, nada aparece.
   * Sem conta, o aviso do topo oferece conectar; confere de novo quando a pessoa volta para esta aba.
   */
  async function mostrarLead() {
    const sala = C.codigoDaSala(location.href);
    const r = sala && (await chrome.runtime.sendMessage({ tipo: 'lead-da-sala', sala }).catch(() => null));
    if (crm.semConta && r && !r.semConta && ['pronto', 'transcrevendo'].includes(g.estado)) balao('sucesso', 'Conta conectada. Pode gravar.', 6000);
    if (r && sala === C.codigoDaSala(location.href)) Object.assign(crm, { semConta: Boolean(r.semConta), lead: r.lead?.nome || '' });
    atualizarAviso();
    if (!r?.lead || !ui || sala !== C.codigoDaSala(location.href)) return;
    ui.lead.textContent = r.lead.nome;
    ui.lead.title = `Reunião de ${r.lead.nome}: a gravação aparece na ficha do lead no CRM`;
    ui.painel.classList.add('com-lead');
    aplicarPosicao();
  }

  function desmontar() {
    host?.remove();
    host = null;
    ui = null;
    jaGravou = false;
    paradaDeProposito = pedida = false;
    g.dispensada = false;
    Object.assign(aviso, { chave: '', recolhido: '' });
    Object.assign(crm, { lead: '', semConta: undefined });
  }

  async function aoClicarLegendas() {
    const s = situacaoDasLegendas();
    if (!legendasLigadas()) {
      g.tentativasDeLegenda = 0;
      g.ultimaTentativaDeLegenda = Date.now();
      const gravacao = g;
      gravacao.ligandoAte = Date.now() + 15000;
      render();
      const ligou = await ligarLegendas();
      gravacao.ligandoAte = 0;
      render();
      if (!ligou) balao('erro', 'Não consegui ligar as legendas. No Meet, clique em “Legendas e tradução” › “Ativar legendas” ou aperte a tecla C.', 10000);
    } else if (s === 'sem-leitura') {
      copiarDiagnostico();
    } else {
      balao('info', 'A transcrição sai das legendas do Meet. Deixe o idioma das legendas em português nas configurações do Meet.', 8000);
    }
  }

  let timerDoBalao = null;
  function balao(tipo, texto, ms = 8000, ...pedidas) {
    const acoes = pedidas.filter(Boolean);
    if (!ui) montar();
    if (!ui) return;
    clearTimeout(timerDoBalao);
    ui.balao.dataset.tipo = tipo;
    ui.balaoTexto.textContent = texto;
    ui.balaoAcoes.hidden = !acoes.length;
    ui.balaoAcoes.replaceChildren(...acoes.map((a) => el('button', { class: 'balao-acao', onclick: () => (esconderBalao(), a.acao()) }, a.texto)));
    ui.balaoCorpo.classList.toggle('duas', acoes.length > 1);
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

  // Situação da transcrição: no painel, só o ícone (verde = transcrevendo); texto curto só quando precisa de ação.
  const DICAS_LEGENDA = {
    ok: (n) => `Transcrevendo · ${n} ${n === 1 ? 'fala' : 'falas'}`,
    esperando: () => 'Aguardando falas nas legendas do Meet',
    desligadas: () => 'Legendas desligadas: clique para ligar',
    'sem-botao': () => 'Legendas desligadas: clique para ligar',
    'sem-leitura': () => 'Não consigo ler as legendas: clique para copiar um diagnóstico e mandar ao suporte',
  };
  const TEXTOS_LEGENDA = { desligadas: 'Ligar legendas', 'sem-botao': 'Ligar legendas', 'sem-leitura': 'Sem leitura' };

  function render() {
    if (!ui) return;
    ui.painel.dataset.estado = g.estado;
    ui.textoEspera.textContent = g.estado === 'iniciando' ? 'Confirme no Chrome…' : 'Salvando…';
    if (captando()) {
      ui.tempo.textContent = C.formatarTempo(Date.now() - g.gravandoDesde);
      const s = { desligadas: 'desligadas', ligando: 'esperando' }[legendasAgora()] || situacaoDasLegendas();
      const n = [...g.falas.values()].filter((f) => f.texto).length;
      const texto = TEXTOS_LEGENDA[s] || '';
      ui.legendas.dataset.situacao = s;
      ui.legendas.classList.toggle('so-icone', !texto);
      ui.textoLegendas.hidden = !texto;
      ui.textoLegendas.textContent = texto;
      ui.legendas.title = DICAS_LEGENDA[s](n);
      ui.legendas.setAttribute('aria-label', DICAS_LEGENDA[s](n));
    }
    atualizarAviso();
  }

  // ------------------------------------------------- aviso no topo

  /*
   * No alto e no centro da reunião: diz se ela está sendo gravada, o que falta e como resolver. Grande enquanto
   * falta alguma coisa; com tudo certo, encolhe sozinho para uma linha (ele aparece no vídeo gravado).
   * Recolhido pela pessoa, fica na linha até a situação mudar. As frases estão em C.avisoDaReuniao.
   */
  const aviso = { chave: '', recolhido: '', encolheEm: 0 };

  function situacaoDaReuniao() {
    const agora = Date.now();
    const gravando = g.estado === 'gravando';
    const trilhaDoMic = g.mic?.getAudioTracks()[0];
    return {
      recarregar: !contextoValido(),
      estado: g.estado,
      // gravando, o botão de sair pode sumir por um instante; fora disso, quem saiu não precisa ler que ela "parou"
      naChamada: gravando ? foraDaChamada < 2 : estaNaChamada(),
      jaGravou,
      soTexto: g.soTexto,
      avisados: g.avisados,
      legendas: legendasAgora(),
      falas: [...g.falas.values()].filter((f) => f.texto).length,
      semFalaMs: g.ultimaFalaEm ? agora - g.ultimaFalaEm : 0,
      microfone: !gravando ? '' : trilhaDoMic?.readyState !== 'live' ? 'sem' : microfoneMudo() ? 'mudo' : 'ok',
      paradoMs: gravando ? agora - g.ultimoPedacoEm : 0,
      erroAoGuardar: captando() && agora - g.erroEm < 60000 ? g.erroAoGuardar : '',
      ...crm,
    };
  }

  const ACOES_DO_AVISO = {
    gravar: () => comecar(),
    parar: () => parar('parou'),
    legendas: () => aoClicarLegendas(),
    diagnostico: () => copiarDiagnostico(),
    conectar: () => chrome.runtime.sendMessage({ tipo: 'conectar-conta', por: 'crm' }).catch(() => {}),
    recolher: () => recolherAviso(),
    avisar: () => avisarNoChatComRetorno(),
    transcrever: () => (esconderBalao(), voltarATranscrever()),
    'nao-transcrever': () => pararDeTranscrever(),
  };

  function recolherAviso() {
    aviso.recolhido = aviso.chave;
    atualizarAviso();
  }

  function abrirAviso() {
    Object.assign(aviso, { recolhido: '', encolheEm: Date.now() + 20000 });
    atualizarAviso();
  }

  function montarAviso() {
    const botao = (a, classe) => el('button', { class: classe, onclick: () => ACOES_DO_AVISO[a.tipo]() }, a.texto);
    const linha = () => {
      const l = { marca: el('span', { class: 'aviso-marca', 'aria-hidden': 'true' }), nome: el('b'), texto: el('span'), acao: el('span', { class: 'aviso-mini' }) };
      l.li = el('li', {}, l.marca, el('span', {}, l.nome, ' ', l.texto), l.acao);
      return l;
    };
    const a = { linhas: [], acoes: '' };
    a.curto = el('button', { class: 'aviso-curto', title: 'Ver os detalhes', onclick: abrirAviso }, el('span', { class: 'aviso-ponto' }), (a.textoCurto = el('span')), (a.tempoCurto = el('span', { class: 'aviso-tempo' })), icone('abrir', 18));
    a.cartao = el(
      'div',
      { class: 'aviso-cartao' },
      el('div', { class: 'aviso-topo' }, el('span', { class: 'aviso-ponto' }), (a.titulo = el('span', { class: 'aviso-titulo', role: 'status' })), (a.tempo = el('span', { class: 'aviso-tempo' })), el('button', { class: 'aviso-recolher', title: 'Encolher este aviso', 'aria-label': 'Encolher este aviso', onclick: recolherAviso }, icone('recolher', 20))),
      (a.frase = el('p', { class: 'aviso-frase' })),
      (a.itens = el('ul', { class: 'aviso-itens' })),
      (a.botoes = el('div', { class: 'aviso-acoes' })),
    );
    a.caixa = el('section', { class: 'aviso', hidden: true, 'aria-label': 'Situação da gravação desta reunião' }, a.curto, a.cartao);
    a.linha = linha;
    a.botao = botao;
    return a;
  }

  // Escreve só o que mudou: roda a cada segundo, e refazer os botões atrapalharia quem está clicando.
  const escrever = (e, texto) => e.textContent !== texto && (e.textContent = texto);

  function atualizarAviso() {
    const a = ui?.aviso;
    if (!a) return;
    const d = C.avisoDaReuniao(situacaoDaReuniao());
    a.caixa.hidden = !d;
    if (!d) return;
    const agora = Date.now();
    if (d.chave !== aviso.chave) Object.assign(aviso, { chave: d.chave, recolhido: '', encolheEm: agora + 10000 });
    else if (d.recolheSozinho && agora > aviso.encolheEm && !aviso.recolhido && !a.caixa.matches(':hover')) aviso.recolhido = d.chave;
    a.caixa.dataset.tom = d.tom;
    a.caixa.dataset.situacao = d.chave;
    a.caixa.classList.toggle('recolhido', aviso.recolhido === d.chave);
    const tempo = d.tempo ? C.formatarTempo(agora - g.gravandoDesde) : '';
    escrever(a.titulo, d.titulo);
    escrever(a.textoCurto, d.curto);
    escrever(a.tempo, tempo);
    escrever(a.tempoCurto, tempo);
    escrever(a.frase, d.frase);
    while (a.linhas.length < d.itens.length) a.linhas.push(a.linha());
    if (a.itens.childElementCount !== d.itens.length) a.itens.replaceChildren(...a.linhas.slice(0, d.itens.length).map((l) => l.li));
    d.itens.forEach((item, i) => {
      const l = a.linhas[i];
      l.li.dataset.bem = String(item.bem);
      escrever(l.marca, item.bem === true ? '✓' : item.bem === false ? '✕' : '–');
      escrever(l.nome, `${item.nome}:`);
      escrever(l.texto, item.texto);
      if (l.acao.dataset.tipo !== (item.acao?.tipo || '')) {
        l.acao.dataset.tipo = item.acao?.tipo || '';
        l.acao.replaceChildren(...(item.acao ? [a.botao(item.acao, 'aviso-acao-mini')] : []));
      }
    });
    const acoes = JSON.stringify(d.acoes);
    if (a.acoes !== acoes) {
      a.acoes = acoes;
      a.botoes.replaceChildren(...d.acoes.map((x) => a.botao(x, x.principal ? 'aviso-acao principal' : 'aviso-acao')));
    }
    // se a pessoa arrastou o painel para o alto da tela, o aviso fica logo abaixo dele e do balão dele
    const p = ui.painel.getBoundingClientRect();
    const meio = window.innerWidth / 2;
    const metade = a.caixa.offsetWidth / 2 + 8;
    const topo = p.top < 90 && p.right > meio - metade && p.left < meio + metade ? Math.max(p.bottom, ui.balao.getBoundingClientRect().bottom) + 10 : 12;
    a.caixa.style.top = `${Math.round(topo)}px`;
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

  // Clicou em "Sair da chamada": confere de 250 em 250 ms por 5 s, em vez de esperar o vigia (até 2 s).
  // Quem sai e fecha a aba na hora fica com o vídeo até o fim; enquanto o último pedaço vai para o
  // gravador, fechar a aba pergunta antes (beforeunload, acima).
  const SAIR = /sair da chamada|encerrar (a )?chamada|leave call|end call|salir de la llamada|finalizar la llamada/i;
  document.addEventListener(
    'click',
    (e) => {
      const vivo = () => ['gravando', 'transcrevendo'].includes(g.estado);
      if (!vivo()) return;
      const botao = e.target?.closest?.('button, [role="button"], [role="menuitem"]');
      if (!botao || !SAIR.test(botao.getAttribute('aria-label') || botao.textContent || '')) return;
      const ate = Date.now() + 5000;
      const conferir = setInterval(() => {
        if (!vivo() || Date.now() > ate) clearInterval(conferir);
        else if (!estaNaChamada()) {
          clearInterval(conferir);
          g.estado === 'gravando' ? parar('saiu') : pararTexto('saiu');
        }
      }, 250);
    },
    true,
  );

  setInterval(() => {
    if (!contextoValido()) {
      foraDaChamada = estaNaChamada() ? 0 : foraDaChamada + 1;
      atualizarAviso(); // extensão atualizada: o aviso manda recarregar a página
      return;
    }
    if (estaNaChamada()) {
      foraDaChamada = 0;
      if (!host) montar();
      if (podeTranscreverSozinho()) comecarTranscricao();
    } else if (host) {
      foraDaChamada++;
      if (foraDaChamada >= 2) {
        if (g.estado === 'gravando') parar('saiu'); // saiu da reunião = para e salva
        else if (g.soTexto) pararTexto('saiu');
        else if (g.estado === 'pronto') desmontar();
      }
    }
    if (g.estado === 'gravando') render();
    else atualizarAviso();
  }, 1000);

})();
