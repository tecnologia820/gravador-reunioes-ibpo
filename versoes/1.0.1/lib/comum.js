/*
 * Regras puras do Gravador de Reuniões iBPO.
 * Usadas pelo script do Meet, pelo service worker, pela tela "Minhas reuniões"
 * e pelos testes. Nada de DOM nem de chrome.* aqui, para poder testar no Node.
 */
(function (raiz) {
  'use strict';

  const CONFIG_PADRAO = Object.freeze({
    modo: 'video', // 'video' | 'audio'
    salvarNoPc: true, // copia o arquivo e a transcrição para Downloads/Reuniões iBPO
    seuNome: '', // troca o "Você" das legendas pelo nome da pessoa
    avisarNoChat: false, // escreve o aviso no chat do Meet ao começar a gravar
    textoDoAviso: 'Olá! Esta reunião está sendo gravada e transcrita pela iBPO.',
  });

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
    linhas.push('');
    for (const f of falas || []) {
      if (!String(f.texto || '').trim()) continue;
      linhas.push(`[${formatarTempo(f.inicioMs)}] ${f.quem || 'Sem nome'}: ${f.texto}`);
    }
    return linhas.join('\n');
  }

  function pedidoDeResumo(reuniao, falas) {
    return [
      'Abaixo está a transcrição de uma reunião da iBPO (as legendas automáticas do Google Meet podem ter erros de palavras).',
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

  const api = {
    CONFIG_PADRAO,
    PASTA_NO_PC,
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
    participantes,
    formatarTempo,
    formatarDuracao,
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
