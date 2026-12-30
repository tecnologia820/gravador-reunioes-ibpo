/*
 * Regras puras do Gravador de Reuniões iBPO.
 * Usadas pelo script do Meet, pelo service worker, pela tela "Minhas reuniões"
 * e pelos testes. Nada de DOM nem de chrome.* aqui, para poder testar no Node.
 */
(function (raiz) {
  'use strict';

  const CONFIG_PADRAO = Object.freeze({
    salvarNoPc: true, // copia o arquivo e a transcrição para Downloads/Reuniões iBPO
    copiaCompleta: true, // além da versão leve, copia também o vídeo completo (pesado em notebook antigo)
    seuNome: '', // troca o "Você" das legendas pelo nome da pessoa
    transcreverSozinho: true, // ao entrar na reunião, a transcrição começa sem clicar em nada (só o texto, sem vídeo)
    avisarNoChat: false, // escreve o aviso no chat do Meet ao começar a gravar
    textoDoAviso: 'Olá! Esta reunião está sendo gravada e transcrita pela iBPO.',
    automatico: true, // com a chave do Gemini, transcreve pelo áudio e resume sozinho ao terminar
    soLeveDepoisDeDias: true, // depois de DIAS_COM_VIDEO_COMPLETO, guarda aqui só a versão leve do vídeo
  });

  // Versão leve gravada junto com o vídeo (escolha da iBPO em 21/12/2026: 540p, 3 quadros/s).
  // AV1 faz o menor arquivo com a mesma nitidez; VP9 e VP8 ficam de reserva para navegador sem AV1.
  const VERSAO_LEVE = Object.freeze({
    largura: 960,
    altura: 540,
    quadros: 3,
    videoBps: 120_000,
    audioBps: 24_000,
    formatos: ['video/webm;codecs=av01,opus', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus'],
  });
  const DIAS_COM_VIDEO_COMPLETO = 3;

  /** A reunião já pode ficar só com a versão leve neste computador? */
  function hojeFicaSoALeve(r, config = {}, agora = Date.now()) {
    if (!r || config.soLeveDepoisDeDias === false) return false;
    if (r.status !== 'pronta' || r.semMidia || r.soLeve || !(r.tamanhoLeve > 0)) return false;
    // a cópia do completo em Downloads ainda não chegou: ele é o único que existe
    if (r.copias?.completo && !['pronta', 'cancelada'].includes(r.copias.completo.estado)) return false;
    return agora - (r.fim || r.inicio || agora) >= DIAS_COM_VIDEO_COMPLETO * 86_400_000;
  }

  /** Bytes que a reunião ocupa na extensão (o vídeo completo some quando fica só a leve). */
  function tamanhoGuardado(r) {
    if (!r || r.semMidia) return 0;
    return (r.soLeve ? 0 : r.tamanho || 0) + (r.tamanhoLeve || 0);
  }

  /** Reunião com vídeo (ou áudio) guardado e sem versão leve: gravada antes da 1.0.4. */
  // O que o gravador viu das legendas durante a reunião (lista em reuniao.legendas).
  const SITUACOES_DAS_LEGENDAS = Object.freeze(['ok', 'esperando', 'desligadas', 'sem-botao', 'sem-leitura']);

  // "Ativar legendas" sim; "Desativar legendas", "Legendas e tradução" e "Ativar a tradução" não.
  function rotuloLigaLegendas(rotulo) {
    return /^\s*(ativar|ligar|activar|turn on|enable)\b.{0,20}(legenda|caption|subt[ií]tulo)/i.test(String(rotulo || ''));
  }

  // Por que uma reunião terminou sem nenhuma fala: a transcrição sai das legendas do Meet.
  function motivoSemTranscricao(r) {
    const vistas = new Set(r?.legendas || []);
    if (vistas.has('sem-leitura')) {
      return 'As legendas estavam ligadas, mas o gravador não conseguiu ler o texto delas (o Meet pode ter mudado). Avise quem cuida do gravador.';
    }
    if (vistas.has('esperando')) {
      return 'As legendas estavam ligadas, mas nenhuma fala apareceu nelas. Confira se o idioma das legendas do Meet está em português.';
    }
    if (vistas.has('sem-botao')) {
      return 'O gravador não achou o botão de legendas do Meet (com a janela estreita, ele fica escondido em “Mais opções”), e a transcrição sai delas. Na próxima, ligue as legendas ou aperte a tecla C no começo da reunião.';
    }
    if (vistas.has('desligadas')) {
      return 'As legendas do Meet ficaram desligadas nesta reunião, e a transcrição sai delas. Na próxima, deixe as legendas ligadas (botão “Legendas e tradução” ou tecla C).';
    }
    return 'A transcrição sai das legendas do Meet. Elas precisam estar ligadas (botão “Legendas e tradução” ou tecla C) e no idioma certo.';
  }

  /** "720p", "540p"… pelo tamanho da imagem (a janela do Meet raramente é 16:9 exata, então vale o lado que limita). */
  function nomeDaQualidade(largura, altura) {
    const linhas = Math.max(Number(altura) || 0, ((Number(largura) || 0) * 9) / 16);
    if (!linhas) return '';
    const padroes = [1080, 720, 540, 480, 360, 240];
    return `${padroes.reduce((m, p) => (Math.abs(p - linhas) < Math.abs(m - linhas) ? p : m))}p`;
  }

  function precisaDaLeve(r) {
    return Boolean(r && r.status === 'pronta' && !r.semMidia && !r.soLeve && !(r.tamanhoLeve > 0) && r.tamanho > 0);
  }

  // O Chrome só deixa a extensão salvar sozinha dentro de Downloads.
  const PASTA_NO_PC = 'Reuniões iBPO';

  // ---------------------------------------------------------------- texto

  function palavras(texto) {
    return String(texto || '').split(/\s+/).filter(Boolean);
  }

  function normalizar(palavra) {
    return String(palavra)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\p{L}\p{N}]/gu, '');
  }

  // "fala" e "falar" contam como a mesma palavra: o Meet corrige a última
  // palavra enquanto a pessoa fala.
  function parecidas(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    return (a.length >= 2 && b.startsWith(a)) || (b.length >= 2 && a.startsWith(b));
  }

  /*
   * Onde o texto novo se encaixa no antigo (índice em palavras), ou -1.
   * O Meet reescreve a legenda de quem está falando: ela cresce, troca a
   * última palavra e, em falas longas, corta o começo. Procuramos o primeiro
   * ponto do texto antigo a partir do qual o novo "continua" (70% das
   * palavras da parte em comum batem).
   */
  function alinhar(antigo, novo) {
    const a = palavras(antigo).map(normalizar);
    const n = palavras(novo).map(normalizar);
    if (!a.length || !n.length) return -1;
    for (let i = 0; i < a.length; i++) {
      if (!parecidas(a[i], n[0])) continue;
      const comum = Math.min(a.length - i, n.length);
      let iguais = 0;
      for (let j = 0; j < comum; j++) if (parecidas(a[i + j], n[j])) iguais++;
      if (iguais >= Math.ceil(comum * 0.7)) return i;
    }
    return -1;
  }

  function mesclarTexto(antigo, novo) {
    const a = palavras(antigo);
    const n = palavras(novo);
    if (!a.length) return n.join(' ');
    if (!n.length) return a.join(' ');
    const i = alinhar(antigo, novo);
    if (i >= 0) {
      // Se o novo é só um pedaço do que já temos (o Meet cortou o fim), fica o antigo.
      if (a.length - i > n.length && palavras(novo).every((p, j) => parecidas(normalizar(a[i + j]), normalizar(p)))) {
        return a.join(' ');
      }
      return a.slice(0, i).concat(n).join(' ');
    }
    // Correção que mexeu no começo: a maior parte das palavras na mesma posição bate.
    const an = a.map(normalizar);
    const nn = n.map(normalizar);
    const menor = Math.min(an.length, nn.length);
    let iguais = 0;
    for (let j = 0; j < menor; j++) if (parecidas(an[j], nn[j])) iguais++;
    if (menor >= 3 && iguais >= Math.ceil(menor * 0.6)) return n.join(' ');
    // Sem relação: o novo continua a fala.
    return a.concat(n).join(' ');
  }

  function continuaTexto(antigo, novo) {
    return alinhar(antigo, novo) >= 0;
  }

  // Texto de ícone do Google (ligaduras do Material Icons): "arrow_downward", "settings".
  const ICONE = /^[a-z]+(_[a-z]+)*$/;
  const ICONES_SOLTOS = new Set(['settings', 'close', 'more_vert', 'expand_more', 'expand_less', 'mic', 'mic_off', 'language']);

  function linhaDeIcone(linha) {
    return ICONES_SOLTOS.has(linha) || (linha.includes('_') && ICONE.test(linha));
  }

  // Linhas de texto de verdade (sem vazias e sem texto de ícone).
  function linhasUteis(texto) {
    return String(texto || '')
      .split(/\n+/)
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter((l) => l && !linhaDeIcone(l));
  }

  /*
   * Bloco de legenda lido como texto: 1ª linha = quem fala, o resto = a fala.
   * Com uma linha só, não dá para saber quem fala (quem = '').
   */
  function lerLinhasDaLegenda(textoDoBloco) {
    const linhas = linhasUteis(textoDoBloco);
    if (!linhas.length) return { quem: '', texto: '' };
    if (linhas.length === 1) return { quem: '', texto: linhas[0] };
    return { quem: linhas[0], texto: linhas.slice(1).join(' ').replace(/\s+/g, ' ').trim() };
  }

  const VOCE = /^(você|voce|you|tú|tu|vous)$/i;

  function nomeDeQuemFala(quem, seuNome) {
    const limpo = String(quem || '').replace(/\s+/g, ' ').trim();
    if (VOCE.test(limpo)) return String(seuNome || '').trim() || 'Você';
    return limpo;
  }

  // --------------------------------------------------------------- reunião

  function codigoDaSala(url) {
    const m = /meet\.google\.com\/([a-z]{3,4}-[a-z]{4}-[a-z]{3,4})/i.exec(String(url || ''));
    return m ? m[1].toLowerCase() : '';
  }

  function tituloDaReuniao(tituloDaAba, tituloDoMeet, codigo) {
    const doMeet = String(tituloDoMeet || '').trim();
    if (doMeet) return doMeet;
    const daAba = String(tituloDaAba || '')
      .replace(/^\s*(google\s+)?meet\s*[-–—:|]\s*/i, '')
      .replace(/\s*[-–—|]\s*(google\s+)?meet\s*$/i, '')
      .trim();
    if (daAba && daAba.toLowerCase() !== 'meet' && daAba.toLowerCase() !== String(codigo || '').toLowerCase()) return daAba;
    return codigo ? `Reunião ${codigo}` : 'Reunião';
  }

  // Título que o gravador inventou por falta do nome do evento: "Reunião abc-defg-hij"
  // (até a 1.0.2) ou vazio. Esses podem ser trocados por um nome melhor; o que a pessoa
  // escreveu ou o nome do evento no Meet nunca são trocados.
  function tituloEhAutomatico(titulo, codigo) {
    const t = String(titulo || '').trim().toLowerCase();
    if (!t || t === 'reunião') return true;
    if (/^reunião [a-z]{3,4}-[a-z]{4}-[a-z]{3,4}$/.test(t)) return true;
    return Boolean(codigo) && t === `reunião ${String(codigo).toLowerCase()}`;
  }

  const EU = /^(você|voce|you)$/i;

  // "Reunião com Ana Souza", "… com Ana e Bruno", "… com Ana, Bruno e mais 2" (sem a própria pessoa).
  function tituloPelasPessoas(pessoas, seuNome) {
    const eu = String(seuNome || '').trim().toLowerCase();
    const outros = [];
    for (const p of pessoas || []) {
      const nome = String(p || '').trim();
      if (!nome || EU.test(nome) || (eu && nome.toLowerCase() === eu) || outros.includes(nome)) continue;
      outros.push(nome);
    }
    if (!outros.length) return '';
    if (outros.length === 1) return `Reunião com ${outros[0]}`;
    if (outros.length === 2) return `Reunião com ${outros[0]} e ${outros[1]}`;
    return `Reunião com ${outros[0]}, ${outros[1]} e mais ${outros.length - 2}`;
  }

  /** O nome a mostrar: o do evento ou o que a pessoa deu; senão, quem estava; senão, a hora. */
  function tituloParaMostrar(r, seuNome) {
    if (!r) return 'Reunião';
    if (r.tituloEditado || !tituloEhAutomatico(r.titulo, r.codigo)) return String(r.titulo).trim();
    const pelasPessoas = tituloPelasPessoas(r.participantes, seuNome);
    if (pelasPessoas) return pelasPessoas;
    const d = new Date(r.inicio || Date.now());
    return `Reunião das ${dois(d.getHours())}:${dois(d.getMinutes())}`;
  }

  // ---------------------------------------------------------------- filtros

  /** [início, fim) do período em ms, no fuso do computador; null = qualquer data. */
  function intervaloDoPeriodo(periodo, agora = Date.now(), de = '', ate = '') {
    const d = new Date(agora);
    const [a, m, dia] = [d.getFullYear(), d.getMonth(), d.getDate()];
    const t = (...x) => new Date(...x).getTime();
    const data = (texto, somar = 0) => {
      const p = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(texto || ''));
      return p ? t(Number(p[1]), Number(p[2]) - 1, Number(p[3]) + somar) : null;
    };
    switch (periodo) {
      case 'hoje':
        return [t(a, m, dia), t(a, m, dia + 1)];
      case '7dias':
        return [t(a, m, dia - 6), t(a, m, dia + 1)];
      case 'mes':
        return [t(a, m, 1), t(a, m + 1, 1)];
      case 'mes-passado':
        return [t(a, m - 1, 1), t(a, m, 1)];
      case 'datas': {
        let ini = data(de);
        let fim = data(ate, 1);
        if (ini == null && fim == null) return null;
        if (ini != null && fim != null && ini >= fim) [ini, fim] = [data(ate), data(de, 1)];
        return [ini ?? -Infinity, fim ?? Infinity];
      }
      default:
        return null;
    }
  }

  function filtrarReunioes(reunioes, filtros = {}, agora = Date.now()) {
    const faixa = intervaloDoPeriodo(filtros.periodo, agora, filtros.de, filtros.ate);
    const pessoa = String(filtros.pessoa || '').trim();
    return (reunioes || []).filter(
      (r) => (!faixa || (r.inicio >= faixa[0] && r.inicio < faixa[1])) && (!pessoa || (r.participantes || []).includes(pessoa)),
    );
  }

  /** Pessoas que aparecem nas reuniões (menos a própria), da mais frequente para a menos. */
  function pessoasDasReunioes(reunioes, seuNome) {
    const eu = String(seuNome || '').trim().toLowerCase();
    const conta = new Map();
    for (const r of reunioes || []) {
      for (const p of new Set(r.participantes || [])) {
        const nome = String(p || '').trim();
        if (!nome || EU.test(nome) || (eu && nome.toLowerCase() === eu)) continue;
        conta.set(nome, (conta.get(nome) || 0) + 1);
      }
    }
    return [...conta.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'pt-BR')).map(([nome]) => nome);
  }

  function participantes(falas) {
    const vistos = [];
    for (const f of falas || []) {
      const nome = String(f.quem || '').trim();
      if (nome && !vistos.includes(nome)) vistos.push(nome);
    }
    return vistos;
  }

  // ------------------------------------------------------------- formatos

  const dois = (n) => String(n).padStart(2, '0');

  function formatarTempo(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h ? `${h}:${dois(m)}:${dois(s)}` : `${dois(m)}:${dois(s)}`;
  }

  function formatarDuracao(ms) {
    const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (total < 60) return `${total} s`;
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    return h ? `${h} h ${dois(m)} min` : `${m} min`;
  }

  // ------------------------------------ transcrição que começa sozinha

  // O que vai para o chat enquanto só há a transcrição: "sendo gravada" não seria verdade.
  const AVISO_SO_TRANSCRICAO = 'Olá! Esta reunião está sendo transcrita pela iBPO.';

  /** Quem disse "Não transcrever" não quer que ela recomece ao recarregar a página ou entrar de novo na mesma sala. */
  const NAO_TRANSCREVER_POR_MS = 6 * 3_600_000;
  const naoTranscreverAinda = (n, sala, agora = Date.now()) => Boolean(n && sala && n.sala === sala && agora - n.em < NAO_TRANSCREVER_POR_MS);

  /**
   * Recarregou a página, caiu a internet ou saiu e voltou: é a mesma reunião, e a transcrição continua nela.
   * Só vale para a que tem apenas o texto (com vídeo, o arquivo já foi fechado) e parou há pouco.
   */
  const CONTINUA_ATE_MS = 15 * 60_000;
  const SEM_SINAL_DA_TRANSCRICAO_MS = 60_000; // com sinal mais novo que isto, ela está aberta em outra aba
  function podeContinuar(r, sala, agora = Date.now()) {
    if (!r || !sala || r.codigo !== sala || r.modo !== 'texto') return false;
    if (r.status !== 'pronta' && agora - (r.ultimoSinalEm || r.inicio) < SEM_SINAL_DA_TRANSCRICAO_MS) return false;
    return agora - ((r.status === 'pronta' && r.fim) || r.ultimoSinalEm || r.inicio) < CONTINUA_ATE_MS;
  }

  /** O vídeo pode começar no meio da transcrição. Os tempos das falas contam do começo dela; estes contam do vídeo. */
  const duracaoDoVideo = (r) => Math.max(0, (r?.duracaoMs || 0) - (r?.videoDesdeMs || 0));
  const falasNoTempoDoVideo = (r, falas) => {
    const desde = r?.videoDesdeMs || 0;
    return desde ? falas.map((f) => ({ ...f, inicioMs: Math.max(0, f.inicioMs - desde), fimMs: Math.max(0, f.fimMs - desde) })) : falas;
  };

  // ------------------------------------------- o aviso no topo do Meet

  const AJUDA_COMPARTILHAR = 'Na janela do Chrome, deixe ligado “Compartilhar áudio da guia” e clique em Compartilhar.';

  /**
   * O que o aviso do topo da reunião diz, para cada situação. Pura: quem lê o Meet e desenha é o content/meet.js.
   * `chave` muda quando a situação muda (é o que reabre um aviso recolhido); `tom`: perigo | atencao | certo | neutro.
   * Em `itens`, `bem`: true = certo, false = falta, null = só informação. Devolve null quando não há o que avisar.
   */
  function avisoDaReuniao(d) {
    const { estado, naChamada = true, legendas = 'desligadas', falas = 0, semFalaMs = 0 } = d;
    if (d.recarregar) {
      if (!naChamada) return null;
      return {
        chave: 'recarregar',
        tom: 'perigo',
        titulo: 'O gravador foi atualizado: esta reunião NÃO está sendo gravada',
        curto: 'NÃO está sendo gravada: recarregue a página',
        frase: 'Recarregue esta página (tecla F5), entre de novo na reunião e clique em Gravar.',
        itens: [],
        acoes: [],
      };
    }

    const doCrm = [];
    if (d.semConta) doCrm.push({ nome: 'Conta da iBPO', texto: 'não conectada: a transcrição fica só neste computador', bem: false, acao: { tipo: 'conectar', texto: 'Conectar' } });
    else if (d.lead) doCrm.push({ nome: 'CRM', texto: ['gravando', 'transcrevendo'].includes(estado) ? `vai para a ficha de ${d.lead}` : `é a reunião de ${d.lead}`, bem: true });
    else if (d.semConta === false) doCrm.push({ nome: 'CRM', texto: 'este link não é de um compromisso: não vai para a ficha de um lead', bem: null });

    if (estado === 'iniciando') {
      return {
        chave: 'iniciando',
        tom: 'atencao',
        titulo: 'Falta confirmar: a reunião ainda NÃO está sendo gravada',
        curto: 'Falta confirmar na janela do Chrome',
        frase: d.soTexto ? `${AJUDA_COMPARTILHAR} A transcrição continua.` : AJUDA_COMPARTILHAR,
        itens: [],
        acoes: [],
      };
    }
    if (estado === 'parando' || estado === 'salvando') {
      return { chave: 'salvando', tom: 'neutro', titulo: 'Salvando a reunião…', curto: 'Salvando a reunião…', frase: 'Não feche esta aba ainda.', itens: [], acoes: [] };
    }
    if (!naChamada) return null; // saiu da reunião: quem conta como ficou é o balão do painel

    const transcricao = {
      ligando: { texto: 'começa assim que as legendas ligarem', bem: null },
      desligadas: { texto: 'NÃO está sendo captada', bem: false },
      'sem-leitura': { texto: 'NÃO está sendo captada', bem: false },
      ligadas: !falas
        ? { texto: 'esperando alguém falar', bem: null }
        : semFalaMs >= 120000
          ? { texto: `${falas} ${falas === 1 ? 'fala' : 'falas'}, a última há ${formatarDuracao(semFalaMs)}`, bem: null }
          : { texto: `sendo captada, ${falas} ${falas === 1 ? 'fala' : 'falas'}`, bem: true },
    }[legendas];
    const textoDasLegendas = {
      ligando: { texto: 'ligando…', bem: null },
      desligadas: { texto: 'desligadas: você precisa ligar', bem: false },
      'sem-leitura': { texto: 'ligadas, mas não consigo ler o texto', bem: false },
      ligadas: { texto: 'ligadas, deixe assim até o fim', bem: true },
    }[legendas];
    const resolverLegendas = legendas === 'sem-leitura' ? { tipo: 'diagnostico', texto: 'Copiar diagnóstico' } : { tipo: 'legendas', texto: 'Ligar legendas' };

    // ---------- a transcrição começou sozinha, e o vídeo não: fica grande até a pessoa escolher
    if (estado === 'transcrevendo') {
      const captando = legendas === 'ligadas' || legendas === 'ligando';
      const itens = [
        { nome: 'Vídeo e áudio', texto: 'NÃO estão sendo gravados', bem: false },
        { nome: 'Transcrição', ...transcricao, acao: { tipo: 'nao-transcrever', texto: 'Não transcrever' } },
        { nome: 'Legendas do Meet', ...textoDasLegendas },
        d.avisados
          ? { nome: 'Participantes', texto: 'avisados no chat', bem: true }
          : { nome: 'Participantes', texto: 'avise que a reunião é transcrita', bem: null, acao: { tipo: 'avisar', texto: 'Avisar no chat' } },
        ...doCrm,
      ];
      if (d.erroAoGuardar || !captando) {
        return {
          chave: d.erroAoGuardar ? 'nao-guarda' : 'sem-nada',
          tom: 'perigo',
          titulo: d.erroAoGuardar ? 'Atenção: a transcrição pode NÃO estar sendo guardada' : 'Esta reunião NÃO está sendo gravada nem transcrita',
          curto: d.erroAoGuardar ? 'A transcrição pode NÃO estar sendo guardada' : 'NÃO está sendo gravada nem transcrita',
          frase: d.erroAoGuardar
            ? `Motivo: ${d.erroAoGuardar}. Clique em Gravar agora ou recarregue a página (tecla F5).`
            : legendas === 'sem-leitura'
              ? 'As legendas estão ligadas, mas não consigo ler o texto delas. Clique em Gravar agora para guardar o vídeo, e mande o diagnóstico para o suporte da iBPO.'
              : `A transcrição sai das legendas do Meet, e elas estão desligadas. Clique em Gravar agora. ${AJUDA_COMPARTILHAR}`,
          itens,
          acoes: [{ tipo: 'gravar', texto: 'Gravar agora', principal: true }, ...(d.erroAoGuardar ? [] : [resolverLegendas]), { tipo: 'recolher', texto: 'Não vou gravar' }],
        };
      }
      return {
        chave: 'sem-video',
        tom: 'atencao',
        titulo: legendas === 'ligando' ? 'Ligando a transcrição. O vídeo NÃO está sendo gravado' : 'Transcrevendo, mas o vídeo NÃO está sendo gravado',
        curto: legendas === 'ligando' ? 'Ligando a transcrição. O vídeo NÃO está sendo gravado' : 'Transcrevendo. O vídeo NÃO está sendo gravado',
        frase: `A transcrição começa sozinha. Para guardar também o vídeo, clique em Gravar agora. ${AJUDA_COMPARTILHAR}`,
        itens,
        acoes: [
          { tipo: 'gravar', texto: 'Gravar agora', principal: true },
          { tipo: 'recolher', texto: 'Só a transcrição' },
        ],
      };
    }

    if (estado !== 'gravando') {
      const parou = Boolean(d.jaGravou);
      return {
        chave: parou ? 'parou' : 'sem-gravar',
        tom: 'perigo',
        titulo: parou ? 'A gravação parou: esta reunião NÃO está mais sendo gravada' : 'Esta reunião NÃO está sendo gravada',
        curto: parou ? 'A gravação parou: NÃO está mais sendo gravada' : 'Esta reunião NÃO está sendo gravada',
        frase: parou ? 'O que já foi gravado está salvo. O que for falado agora não fica guardado.' : `Clique em Gravar agora. ${AJUDA_COMPARTILHAR}`,
        itens: [
          { nome: 'Vídeo e áudio', texto: 'não estão sendo gravados', bem: false },
          { nome: 'Transcrição', texto: 'não está sendo captada', bem: false, acao: { tipo: 'transcrever', texto: 'Só transcrever' } },
          legendas === 'ligadas'
            ? { nome: 'Legendas do Meet', texto: 'ligadas, mas nada está sendo guardado', bem: null }
            : { nome: 'Legendas do Meet', texto: 'desligadas: ligam sozinhas quando você grava ou transcreve', bem: false },
          ...doCrm,
        ],
        acoes: [
          { tipo: 'gravar', texto: parou ? 'Gravar de novo' : 'Gravar agora', principal: true },
          { tipo: 'recolher', texto: parou ? 'Já terminei' : 'Não vou gravar' },
        ],
      };
    }

    // ---------- gravando: o problema mais grave dá o título; a lista mostra todos
    const parado = d.paradoMs >= 30000;
    const semMicrofone = d.microfone === 'sem';
    const video = d.erroAoGuardar
      ? { texto: 'não estão sendo guardados', bem: false }
      : parado
        ? { texto: `nada novo guardado há ${formatarDuracao(d.paradoMs)}`, bem: false }
        : { texto: 'gravando', bem: true };
    const microfone = {
      sem: { texto: 'sem acesso: a sua voz pode não entrar no vídeo', bem: false },
      mudo: { texto: 'mudo no Meet: a sua voz não entra agora', bem: null },
    }[d.microfone] || { texto: 'a sua voz está entrando', bem: true };
    const itens = [{ nome: 'Vídeo e áudio', ...video }, { nome: 'Transcrição', ...transcricao }, { nome: 'Legendas do Meet', ...textoDasLegendas }, { nome: 'Seu microfone', ...microfone }, ...doCrm];
    const comum = { itens, acoes: [], tempo: true };

    if (d.erroAoGuardar || parado) {
      return {
        ...comum,
        chave: 'nao-guarda',
        tom: 'perigo',
        titulo: 'Atenção: a gravação pode NÃO estar sendo guardada',
        curto: 'A gravação pode NÃO estar sendo guardada',
        frase: d.erroAoGuardar ? `Motivo: ${d.erroAoGuardar}. Pare e grave de novo.` : 'Pare e grave de novo. O que já foi guardado não se perde.',
        acoes: [{ tipo: 'parar', texto: 'Parar e salvar', principal: true }],
      };
    }
    if (legendas === 'desligadas' || legendas === 'sem-leitura') {
      const ler = legendas === 'sem-leitura';
      return {
        ...comum,
        chave: ler ? 'sem-leitura' : 'sem-legendas',
        tom: 'atencao',
        titulo: 'Gravando, mas a transcrição NÃO está sendo captada',
        curto: 'Gravando, mas SEM transcrição',
        frase: ler
          ? 'As legendas estão ligadas, mas não consigo ler o texto delas. O vídeo continua normal. Copie o diagnóstico e mande para o suporte da iBPO.'
          : 'As legendas do Meet estão desligadas, e é delas que sai o texto. Clique em Ligar legendas ou aperte a tecla C.',
        acoes: [{ ...resolverLegendas, principal: true }],
      };
    }
    if (semMicrofone) {
      return {
        ...comum,
        chave: 'sem-microfone',
        tom: 'atencao',
        titulo: 'Gravando, mas SEM o seu microfone',
        curto: 'Gravando, mas SEM o seu microfone',
        frase: 'A sua voz pode não entrar no vídeo; a transcrição continua. Libere o microfone no ícone ao lado do endereço do site, pare e grave de novo.',
        acoes: [{ tipo: 'recolher', texto: 'Entendi' }],
      };
    }
    return {
      ...comum,
      chave: legendas === 'ligando' ? 'ligando' : 'gravando',
      tom: 'certo',
      titulo: 'Esta reunião está sendo gravada',
      curto: transcricao.bem ? 'Esta reunião está sendo gravada e transcrita' : 'Esta reunião está sendo gravada',
      frase:
        legendas === 'ligando'
          ? 'Ligando as legendas do Meet: é delas que sai a transcrição.'
          : d.semConta
            ? 'Pode seguir com a reunião. Para a transcrição ir para a nuvem, conecte a sua conta.'
            : 'Tudo certo: pode seguir com a reunião.',
      recolheSozinho: legendas !== 'ligando',
    };
  }

  function formatarTamanho(bytes) {
    const b = Number(bytes) || 0;
    if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
    if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
    return `${(b / 1024 / 1024 / 1024).toFixed(2).replace('.', ',')} GB`;
  }

  function formatarData(ms) {
    const d = new Date(ms);
    return `${dois(d.getDate())}/${dois(d.getMonth() + 1)}/${d.getFullYear()} ${dois(d.getHours())}:${dois(d.getMinutes())}`;
  }

  // "2026-12-21 11h44 - Proposta Cliente X" (sem caracteres que o Windows recusa).
  function nomeDeArquivo(titulo, inicio) {
    const d = new Date(inicio);
    const data = `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())} ${dois(d.getHours())}h${dois(d.getMinutes())}`;
    const limpo = String(titulo || 'Reunião')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80)
      .replace(/[. ]+$/, '');
    return `${data} - ${limpo || 'Reunião'}`;
  }

  function transcricaoEmTexto(reuniao, falas) {
    const r = reuniao || {};
    const linhas = [
      `Reunião: ${r.titulo || 'Reunião'}`,
      `Data: ${formatarData(r.inicio)}${r.duracaoMs ? ` · Duração: ${formatarDuracao(r.duracaoMs)}` : ''}`,
    ];
    const pessoas = participantes(falas);
    if (pessoas.length) linhas.push(`Participantes: ${pessoas.join(', ')}`);
    if (r.videoDesdeMs >= 1000) linhas.push(`O vídeo começa em: ${formatarTempo(r.videoDesdeMs)}`);
    linhas.push('');
    for (const f of falas || []) {
      if (!String(f.texto || '').trim()) continue;
      linhas.push(`[${formatarTempo(f.inicioMs)}] ${f.quem || 'Sem nome'}: ${f.texto}`);
    }
    return linhas.join('\n');
  }

  function pedidoDeResumo(reuniao, falas) {
    const origem =
      reuniao?.transcricaoDe === 'audio'
        ? 'feita pelo áudio, pode ter erros de palavras; “Pessoa 1”, “Pessoa 2” são as vozes, na ordem em que falaram'
        : 'as legendas automáticas do Google Meet podem ter erros de palavras';
    return [
      `Abaixo está a transcrição de uma reunião da iBPO (${origem}).`,
      'Faça um resumo em português com:',
      '1. Contexto do cliente e da empresa;',
      '2. Dores e problemas citados;',
      '3. O que foi combinado e decisões;',
      '4. Próximos passos, com responsável e prazo quando houver;',
      '5. Pontos de atenção para a passagem de bastão.',
      '',
      transcricaoEmTexto(reuniao, falas),
    ].join('\n');
  }

  // Cor estável por pessoa (índice 0–7 da paleta da tela).
  function corDaPessoa(nome) {
    let h = 0;
    for (const ch of String(nome || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return h % 8;
  }

  function iniciais(nome) {
    const partes = String(nome || '?').trim().split(/\s+/).filter(Boolean);
    if (!partes.length) return '?';
    const primeira = partes[0][0] || '?';
    const ultima = partes.length > 1 ? partes[partes.length - 1][0] : '';
    return (primeira + ultima).toUpperCase();
  }

  // Busca sem acento e sem caixa: todas as palavras precisam aparecer.
  function casaBusca(texto, busca) {
    const alvo = String(texto || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const termos = String(busca || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .split(/\s+/)
      .filter(Boolean);
    return termos.every((t) => alvo.includes(t));
  }

  // Compara versões "1.2.10" > "1.2.9".
  function versaoMaior(a, b) {
    const pa = String(a || '0').split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b || '0').split('.').map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d) return d > 0;
    }
    return false;
  }

  // Caminho de arquivo de atualização: só "pasta/arquivo.ext", sem subir de pasta.
  function caminhoSeguro(caminho) {
    const c = String(caminho || '');
    if (!c || c.startsWith('/') || c.includes('\\') || c.includes('..') || /^[a-z]+:/i.test(c)) return false;
    return c.split('/').every((parte) => /^[\w\-. ]+$/.test(parte) && parte !== '.' && parte !== '..');
  }

  // ------------------------------------------------- importar de Downloads

  /**
   * Arquivo salvo pelo gravador em Downloads › Reuniões iBPO:
   * "2026-12-21 16h34 - Título.webm", "… (áudio).webm", "… (versão leve).webm",
   * "… - transcrição.txt", e o " (1)" que o Chrome põe em nome repetido.
   */
  function lerNomeDoArquivo(nome) {
    const m = /^(.*)\.(webm|txt)$/i.exec(String(nome || '').normalize('NFC'));
    if (!m) return null;
    const tipo = m[2].toLowerCase() === 'txt' ? 'transcricao' : 'video';
    let base = m[1].replace(/ \(\d+\)$/, '');
    if (tipo === 'transcricao') {
      if (!/ - transcrição$/i.test(base)) return null;
      base = base.replace(/ - transcrição$/i, '');
    }
    const audio = / \(áudio\)$/i.test(base);
    const leve = / \(versão leve\)$/i.test(base);
    base = base.replace(/ \((áudio|versão leve)\)$/i, '').replace(/ \(\d+\)$/, '');
    const d = /^(\d{4})-(\d{2})-(\d{2}) (\d{2})h(\d{2}) - (.+)$/.exec(base);
    if (!d) return null;
    const inicio = new Date(+d[1], +d[2] - 1, +d[3], +d[4], +d[5]).getTime();
    if (!Number.isFinite(inicio)) return null;
    return { nome, tipo, audio, leve, inicio, titulo: d[6].trim() };
  }

  /**
   * Junta vídeo e transcrição de cada reunião (pelo minuto de início, que está no nome).
   * Prefere o vídeo completo ao leve. Devolve da mais antiga à mais nova, e os nomes ignorados.
   */
  function agruparArquivosDeReuniao(nomes) {
    const grupos = new Map();
    const ignorados = [];
    for (const nome of nomes || []) {
      const a = lerNomeDoArquivo(nome);
      if (!a) {
        ignorados.push(nome);
        continue;
      }
      const g = grupos.get(a.inicio) || { inicio: a.inicio, titulo: a.titulo, video: null, transcricao: null };
      if (a.tipo === 'transcricao') {
        if (!g.transcricao) g.transcricao = a.nome;
        g.titulo = a.titulo;
      } else if (!g.video || (g.video.leve && !a.leve)) {
        g.video = { nome: a.nome, audio: a.audio, leve: a.leve };
      }
      grupos.set(a.inicio, g);
    }
    return { grupos: [...grupos.values()].sort((a, b) => a.inicio - b.inicio), ignorados };
  }

  /** A reunião do arquivo já está na lista? (mesmo minuto de início) */
  function jaEstaNaLista(reunioes, inicio) {
    const minuto = Math.floor(inicio / 60000);
    return (reunioes || []).some((r) => Math.floor((r.inicio || 0) / 60000) === minuto);
  }

  function duracaoDoTexto(texto) {
    const t = String(texto || '').trim();
    let m = /^(\d+) s$/.exec(t);
    if (m) return +m[1] * 1000;
    m = /^(\d+) h (\d+) min$/.exec(t);
    if (m) return (+m[1] * 60 + +m[2]) * 60000;
    m = /^(\d+) min$/.exec(t);
    if (m) return +m[1] * 60000;
    return 0;
  }

  /** Lê de volta o .txt da transcrição (o mesmo formato de transcricaoEmTexto). */
  function lerTranscricaoEmTexto(texto) {
    const linhas = String(texto || '')
      .replace(/^\ufeff/, '')
      .split(/\r?\n/);
    const saida = { titulo: '', inicio: null, duracaoMs: 0, participantes: [], falas: [] };
    for (const linha of linhas) {
      const fala = /^\[(?:(\d+):)?(\d{1,2}):(\d{2})\] (.*?): (.*)$/.exec(linha);
      if (fala) {
        const ms = ((+(fala[1] || 0) * 60 + +fala[2]) * 60 + +fala[3]) * 1000;
        saida.falas.push({ quem: fala[4] === 'Sem nome' ? '' : fala[4], texto: fala[5], inicioMs: ms });
        continue;
      }
      if (saida.falas.length) {
        // texto que continuou na linha de baixo
        if (linha.trim()) saida.falas[saida.falas.length - 1].texto += `\n${linha}`;
        continue;
      }
      let m = /^Reunião: (.*)$/.exec(linha);
      if (m) saida.titulo = m[1].trim();
      m = /^Data: (\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})(?: · Duração: (.+))?$/.exec(linha);
      if (m) {
        saida.inicio = new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]).getTime();
        saida.duracaoMs = duracaoDoTexto(m[6]);
      }
      m = /^O vídeo começa em: (?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(linha);
      if (m) saida.videoDesdeMs = ((+(m[1] || 0) * 60 + +m[2]) * 60 + +m[3]) * 1000;
      m = /^Participantes: (.*)$/.exec(linha);
      if (m) saida.participantes = m[1].split(', ').map((x) => x.trim()).filter(Boolean);
    }
    saida.falas = saida.falas.map((f, i, todas) => ({
      id: i,
      ...f,
      fimMs: i + 1 < todas.length ? Math.max(f.inicioMs, todas[i + 1].inicioMs) : f.inicioMs + 3000,
    }));
    if (!saida.participantes.length) saida.participantes = participantes(saida.falas);
    return saida;
  }

  const api = {
    CONFIG_PADRAO,
    precisaDaLeve,
    nomeDaQualidade,
    SITUACOES_DAS_LEGENDAS,
    rotuloLigaLegendas,
    motivoSemTranscricao,
    lerNomeDoArquivo,
    agruparArquivosDeReuniao,
    jaEstaNaLista,
    lerTranscricaoEmTexto,
    PASTA_NO_PC,
    VERSAO_LEVE,
    DIAS_COM_VIDEO_COMPLETO,
    hojeFicaSoALeve,
    tamanhoGuardado,
    palavras,
    normalizar,
    alinhar,
    mesclarTexto,
    continuaTexto,
    linhaDeIcone,
    linhasUteis,
    lerLinhasDaLegenda,
    nomeDeQuemFala,
    codigoDaSala,
    tituloDaReuniao,
    tituloEhAutomatico,
    tituloPelasPessoas,
    tituloParaMostrar,
    intervaloDoPeriodo,
    filtrarReunioes,
    pessoasDasReunioes,
    participantes,
    formatarTempo,
    formatarDuracao,
    avisoDaReuniao,
    AVISO_SO_TRANSCRICAO,
    naoTranscreverAinda,
    podeContinuar,
    duracaoDoVideo,
    falasNoTempoDoVideo,
    formatarTamanho,
    formatarData,
    nomeDeArquivo,
    transcricaoEmTexto,
    pedidoDeResumo,
    corDaPessoa,
    iniciais,
    casaBusca,
    versaoMaior,
    caminhoSeguro,
  };

  raiz.GravadorComum = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
