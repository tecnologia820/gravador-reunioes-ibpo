/*
 * Transcrição pelo áudio com o Gemini (teste): não depende das legendas do Meet.
 *
 * O áudio (Opus) é copiado de dentro da gravação, sem recodificar, e vai em
 * trechos de até 14 min com a chave que a pessoa colou nos Ajustes: o Gemini
 * Transcribe só separa quem fala em áudios de até 15 min. Os trechos se
 * sobrepõem por 90 s, e é nesse pedaço em comum que as vozes de um trecho são
 * casadas com as do anterior.
 *
 * O áudio vai dentro do próprio pedido (nenhum arquivo fica hospedado) e com
 * store: false (o Google não guarda o pedido nem a resposta na conta).
 */
import { LeitorWebm, montarWebm } from './webm.js';

export const MODELO = 'gemini-transcribe-1';
const API = 'https://generativelanguage.googleapis.com/v1beta';

const TRECHO_MS = 14 * 60_000;
const SOBREPOSICAO_MS = 90_000;
const MAX_BYTES_DO_TRECHO = 12 * 1024 * 1024; // vira 16 MB em base64; o pedido aceita 20 MB
const TRECHOS_AO_MESMO_TEMPO = 3;
const TENTATIVAS = 4;
const DOLAR_POR_MINUTO = 0.0032; // tabela do Google para o Gemini Transcribe 1 (12/2026)

// Termos do dia a dia que o reconhecimento costuma errar.
const VOCABULARIO = ['iBPO', 'BPO', 'BPO Financeiro', 'DRE', 'CNPJ', 'NFS-e', 'Simples Nacional', 'Lucro Presumido', 'Lucro Real', 'pró-labore', 'Omie', 'Conta Azul'];

export class ErroDoGemini extends Error {
  constructor(mensagem, { chave = false, repetir = false, esperaMs = 0, status = 0 } = {}) {
    super(mensagem);
    this.name = 'ErroDoGemini';
    this.chave = chave; // problema na chave: a tela leva aos Ajustes
    this.repetir = repetir; // passageiro: vale tentar de novo
    this.esperaMs = esperaMs; // quanto o Google pediu para esperar
    this.status = status; // código HTTP, 0 quando nem houve resposta
  }
}

// -------------------------------------------------------------- áudio

/** Tira os blocos de áudio Opus da gravação. `pedacos`: iterável assíncrono de Uint8Array. */
export async function separarAudio(pedacos, { cancelado = () => false } = {}) {
  const leitor = new LeitorWebm();
  const blocos = [];
  let trilha = null;
  for await (const pedaco of pedacos) {
    if (cancelado()) throw new Error('cancelado');
    for (const q of leitor.empurrar(pedaco)) {
      trilha = trilha || leitor.trilhas.find((t) => t.tipo === 2 && t.codec === 'A_OPUS') || null;
      // cópia: q.dados aponta para o pedaço inteiro (vídeo junto), que assim sai da memória
      if (trilha && q.trilha === trilha.numero) blocos.push({ tempoMs: q.tempoMs, dados: q.dados.slice() });
    }
  }
  if (!trilha || !blocos.length) throw new Error('esta gravação não tem áudio');
  return { trilha: { codec: 'A_OPUS', taxa: trilha.taxa || 48000, canais: trilha.canais || 1, privado: trilha.privado || null }, blocos };
}

/** Divide os blocos em trechos que se sobrepõem. Puro: devolve `[{ inicioMs, fimMs, blocos }]`. */
export function dividirEmTrechos(blocos, { trechoMs = TRECHO_MS, sobreposicaoMs = SOBREPOSICAO_MS, maxBytes = MAX_BYTES_DO_TRECHO } = {}) {
  if (!blocos.length) return [];
  const comeco = blocos[0].tempoMs;
  const total = blocos[blocos.length - 1].tempoMs - comeco;
  const bytes = blocos.reduce((s, b) => s + b.dados.length, 0);
  // áudio pesado (reunião antiga, sem a versão leve): trechos menores para caber no pedido
  const maxMs = bytes > maxBytes ? Math.min(trechoMs, Math.floor((maxBytes / bytes) * total * 0.9)) : trechoMs;
  const passo = Math.max(maxMs - sobreposicaoMs, maxMs / 2);
  const trechos = [];
  for (let inicio = comeco; ; inicio += passo) {
    const fim = inicio + maxMs;
    const dentro = blocos.filter((b) => b.tempoMs >= inicio && b.tempoMs < fim);
    if (dentro.length) trechos.push({ inicioMs: dentro[0].tempoMs, fimMs: dentro[dentro.length - 1].tempoMs, blocos: dentro });
    if (fim > comeco + total) return trechos;
  }
}

/** Um trecho como arquivo WebM só de áudio, começando do zero. */
export function arquivoDoTrecho(trilha, trecho) {
  const partes = montarWebm({
    audio: trilha,
    blocos: trecho.blocos.map((b) => ({ trilha: 'audio', tempoMs: b.tempoMs - trecho.inicioMs, chave: true, dados: b.dados })),
    duracaoMs: trecho.fimMs - trecho.inicioMs,
  });
  return new Blob(partes, { type: 'audio/webm' });
}

async function emBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let texto = '';
  for (let i = 0; i < bytes.length; i += 0x8000) texto += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(texto);
}

// ------------------------------------------------------------- resposta

const emMs = (offset) => Math.round((parseFloat(offset) || 0) * 1000);

/**
 * As palavras da resposta, com quem falou e quando. O texto é recortado do original pelas
 * posições (em bytes UTF-8), que trazem a pontuação; sem elas, vale o texto da palavra.
 */
export function lerPalavras(resposta, inicioMs = 0) {
  const palavras = [];
  for (const passo of resposta?.steps || resposta?.outputs || []) {
    for (const conteudo of passo?.content || []) {
      const anotacoes = (conteudo?.annotations || []).filter((a) => a?.type === 'word_info');
      const bytes = new TextEncoder().encode(conteudo?.text || '');
      const temPosicao = anotacoes.length > 0 && anotacoes.every((a) => Number.isInteger(a.end_index) && a.end_index <= bytes.length);
      anotacoes.forEach((a, i) => {
        let texto = String(a.text || '');
        if (temPosicao) {
          const de = a.start_index || 0; // zero não vem na resposta
          const ate = i + 1 < anotacoes.length ? anotacoes[i + 1].start_index || 0 : bytes.length;
          if (ate > de) texto = new TextDecoder().decode(bytes.subarray(de, ate));
        }
        texto = texto.replace(/\s+/g, ' ').trim();
        if (!texto) return;
        const ini = inicioMs + emMs(a.start_offset);
        palavras.push({ texto, voz: a.speaker || 'spk:0', inicioMs: ini, fimMs: Math.max(ini, inicioMs + emMs(a.end_offset)) });
      });
    }
  }
  return palavras;
}

const emComum = (a, b) => Math.max(0, Math.min(a.fimMs, b.fimMs) - Math.max(a.inicioMs, b.inicioMs));

/** Junta as palavras dos trechos e dá um número só a cada voz da reunião. */
export function juntarTrechos(trechos) {
  let juntas = [];
  let proxima = 0;
  trechos.forEach((t, n) => {
    const nomes = new Map(); // voz do trecho → voz da reunião
    let palavras = t.palavras;
    if (n > 0) {
      const de = t.inicioMs;
      const ate = trechos[n - 1].fimMs;
      const antes = juntas.filter((p) => p.fimMs > de);
      const pares = new Map();
      for (const p of palavras) {
        if (p.inicioMs >= ate) break;
        for (const a of antes) {
          const ms = emComum(p, a);
          if (ms) pares.set(`${p.voz}|${a.voz}`, (pares.get(`${p.voz}|${a.voz}`) || 0) + ms);
        }
      }
      const usadas = new Set();
      for (const [par, ms] of [...pares].sort((x, y) => y[1] - x[1])) {
        const [voz, global] = par.split('|');
        if (ms < 300 || nomes.has(voz) || usadas.has(global)) continue;
        nomes.set(voz, Number(global));
        usadas.add(global);
      }
      // cada metade da sobreposição vem do trecho em que ela está mais longe da borda
      const corte = (de + ate) / 2;
      juntas = juntas.filter((p) => p.inicioMs < corte);
      palavras = palavras.filter((p) => p.inicioMs >= corte);
    }
    for (const p of palavras) {
      if (!nomes.has(p.voz)) nomes.set(p.voz, proxima++);
      juntas.push({ ...p, voz: nomes.get(p.voz) });
    }
    proxima = Math.max(proxima, ...[...nomes.values()].map((v) => v + 1), 0);
  });
  return juntas;
}

/** Agrupa as palavras em falas: muda a voz, há uma pausa, ou a fala ficou longa e a frase acabou. */
export function emFalas(palavras, { pausaMs = 2500, tamanho = 280 } = {}) {
  const falas = [];
  let atual = null;
  for (const p of palavras) {
    const frasePronta = atual && atual.texto.length >= tamanho && /[.?!…]$/.test(atual.texto);
    if (!atual || atual.voz !== p.voz || p.inicioMs - atual.fimMs > pausaMs || frasePronta || atual.texto.length > tamanho * 4) {
      atual = { id: falas.length, voz: p.voz, texto: p.texto, inicioMs: p.inicioMs, fimMs: p.fimMs };
      falas.push(atual);
    } else {
      atual.texto += ` ${p.texto}`;
      atual.fimMs = Math.max(atual.fimMs, p.fimMs);
    }
  }
  return falas;
}

/**
 * Dá nome às vozes. Com legendas na mesma reunião, cada voz leva o nome de quem falava no
 * mesmo momento; sem elas (ou na dúvida), fica "Pessoa 1", "Pessoa 2"… na ordem em que falam.
 */
export function darNomes(falas, legendas = []) {
  const nomes = new Map();
  const soma = new Map();
  for (const f of falas) {
    if (!soma.has(f.voz)) soma.set(f.voz, new Map());
    for (const l of legendas) {
      const ms = l.quem ? emComum(f, l) : 0;
      if (ms) soma.get(f.voz).set(l.quem, (soma.get(f.voz).get(l.quem) || 0) + ms);
    }
  }
  let semNome = 0;
  for (const [voz, tempos] of soma) {
    const ordenados = [...tempos].sort((a, b) => b[1] - a[1]);
    const total = ordenados.reduce((s, [, ms]) => s + ms, 0);
    const [melhor, ms] = ordenados[0] || [];
    nomes.set(voz, melhor && ms >= 1500 && ms >= total * 0.55 ? melhor : `Pessoa ${++semNome}`);
  }
  return falas.map(({ voz, ...f }) => ({ ...f, quem: nomes.get(voz) }));
}

export function custoEstimado(duracaoMs) {
  const minutos = Math.max(0, duracaoMs || 0) / 60_000;
  const repetidos = (Math.max(0, Math.ceil((minutos * 60_000 - TRECHO_MS) / (TRECHO_MS - SOBREPOSICAO_MS))) * SOBREPOSICAO_MS) / 60_000;
  return (minutos + repetidos) * DOLAR_POR_MINUTO;
}

// --------------------------------------------------------------- Gemini

function explicarErro(status, corpo, modelo) {
  const erro = (Array.isArray(corpo) ? corpo[0] : corpo)?.error || {};
  const motivo = (erro.details || []).map((d) => d?.reason).find(Boolean) || '';
  const texto = String(erro.message || '').slice(0, 200);
  if (/API_KEY|API key/i.test(`${motivo} ${texto}`) || status === 401) return new ErroDoGemini('o Gemini não aceitou a chave. Confira nos Ajustes se ela foi colada inteira', { chave: true, status });
  if (status === 403) return new ErroDoGemini(`a chave não tem permissão para usar o Gemini (${texto || 'acesso negado'})`, { chave: true, status });
  if (status === 429) {
    // limite por minuto: o Google diz quanto esperar; limite do dia (ou espera longa): não adianta insistir
    const pedido = (erro.details || []).map((d) => parseFloat(d?.retryDelay) * 1000).find((ms) => ms >= 0);
    const doDia = /per ?day/i.test(JSON.stringify(erro));
    return new ErroDoGemini('o limite de uso da chave foi atingido. Espere um pouco ou ative a cobrança no Google AI Studio', {
      repetir: !doDia && !(pedido > 90_000),
      esperaMs: pedido ?? 20_000,
      status,
    });
  }
  if (status === 404) return new ErroDoGemini(`o modelo ${modelo} não está disponível para esta chave`, { status });
  if (status >= 500) return new ErroDoGemini(`o Gemini está fora do ar agora (erro ${status})`, { repetir: true, status });
  return new ErroDoGemini(`o Gemini recusou o pedido (${texto || `erro ${status}`})`, { status });
}

const TEMPO_MAXIMO_MS = 8 * 60_000; // um pedido sem resposta não pode prender a fila para sempre

export async function chamar(caminho, { chave, corpo, sinal }) {
  const limite = AbortSignal.timeout(TEMPO_MAXIMO_MS);
  let r;
  try {
    r = await fetch(`${API}/${caminho}`, {
      method: corpo ? 'POST' : 'GET',
      headers: { 'x-goog-api-key': chave, ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: sinal ? AbortSignal.any([sinal, limite]) : limite,
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ErroDoGemini('não consegui falar com o Gemini. Confira a internet', { repetir: true });
  }
  const dados = await r.json().catch((e) => {
    if (sinal?.aborted) throw e;
    if (limite.aborted) throw new ErroDoGemini('o Gemini demorou demais para responder', { repetir: true });
    return null;
  });
  if (!r.ok) throw explicarErro(r.status, dados, corpo?.model || MODELO);
  return dados;
}

/** Confere a chave sem enviar áudio nem gastar. */
export function conferirChave(chave) {
  return chamar(`models/${MODELO}`, { chave });
}

const esperar = (ms, sinal) =>
  new Promise((ok, falhou) => {
    const timer = setTimeout(ok, ms);
    sinal?.addEventListener('abort', () => (clearTimeout(timer), falhou(new DOMException('cancelado', 'AbortError'))), { once: true });
  });

/** Repete `trabalho` quando o erro é passageiro, esperando cada vez mais (ou o que o Google pediu). */
export async function comTentativas(trabalho, { sinal, esperaMs = 4000 } = {}) {
  for (let tentativa = 1; ; tentativa++) {
    try {
      return await trabalho();
    } catch (e) {
      if (!e?.repetir || tentativa >= TENTATIVAS) throw e;
      await esperar(Math.max(e.esperaMs, esperaMs * 2 ** (tentativa - 1)), sinal);
    }
  }
}

async function transcreverTrecho(audio, inicioMs, { chave, vocabulario, sinal, esperaMs }) {
  const corpo = {
    model: MODELO,
    store: false,
    input: [{ type: 'audio', data: await emBase64(audio), mime_type: 'audio/webm' }],
    generation_config: {
      transcription_config: {
        language_codes: ['pt-BR'],
        custom_vocabulary: vocabulario,
        mode: { type: 'verbatim', diarization_mode: 'speaker', timestamp_granularities: ['word'] },
      },
    },
  };
  return comTentativas(
    async () => {
      const resposta = await chamar('interactions', { chave, corpo, sinal });
      if (resposta?.status && resposta.status !== 'completed') throw new ErroDoGemini(`o Gemini não terminou a transcrição (${resposta.status})`, { repetir: true });
      return lerPalavras(resposta, inicioMs);
    },
    { sinal, esperaMs },
  );
}

/**
 * Transcreve o áudio separado por `separarAudio`. `prontos` (Map) guarda os trechos já pagos: se um
 * falhar, tentar de novo só envia os que faltam. `guardar` é chamado a cada trecho novo. Devolve as
 * falas, já com nomes.
 */
export async function transcreverPeloAudio({ trilha, blocos }, { chave, legendas = [], nomes = [], aoProgredir = () => {}, sinal, prontos = new Map(), guardar = async () => {}, esperaMs = 4000 }) {
  const trechos = dividirEmTrechos(blocos);
  const vocabulario = [...new Set([...VOCABULARIO, ...nomes.filter((n) => n && !/^(você|pessoa \d+)$/i.test(n))])].slice(0, 200);
  let feitos = 0;
  const avancar = () => aoProgredir(0.05 + (0.95 * feitos) / trechos.length, trechos.length > 1 ? `o Gemini já ouviu ${feitos} de ${trechos.length} trechos` : 'o Gemini está ouvindo');
  avancar();

  const fila = trechos.map((t, i) => ({ t, i }));
  const palavras = new Array(trechos.length);
  let erro = null;
  const trabalhar = async () => {
    for (let item = fila.shift(); item && !erro; item = fila.shift()) {
      const { t, i } = item;
      const marca = `${i}/${trechos.length}@${Math.round(t.inicioMs / 1000)}`;
      try {
        if (!prontos.has(marca)) {
          prontos.set(marca, await transcreverTrecho(arquivoDoTrecho(trilha, t), t.inicioMs, { chave, vocabulario, sinal, esperaMs }));
          await guardar();
        }
        palavras[i] = prontos.get(marca);
        feitos++;
        avancar();
      } catch (e) {
        erro = erro || e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(TRECHOS_AO_MESMO_TEMPO, trechos.length) }, trabalhar));
  if (erro) throw erro;

  const falas = emFalas(juntarTrechos(trechos.map((t, i) => ({ inicioMs: t.inicioMs, fimMs: t.fimMs, palavras: palavras[i] }))));
  if (!falas.length) throw new Error('o Gemini não encontrou nenhuma fala no áudio');
  return darNomes(falas, legendas);
}
