import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arquivoDoTrecho, conferirChave, custoEstimado, darNomes, dividirEmTrechos, emFalas, juntarTrechos, lerPalavras, separarAudio, transcreverPeloAudio } from '../lib/transcricao-audio.js';
import { LeitorWebm, montarWebm } from '../lib/webm.js';

const MIN = 60_000;
const bloco = (tempoMs, tamanho = 60) => ({ tempoMs, dados: new Uint8Array(tamanho).fill(tempoMs % 251) });
const blocosDe = (ms, passo = 1000, tamanho = 60) => Array.from({ length: Math.floor(ms / passo) }, (_, i) => bloco(i * passo, tamanho));
const palavra = (texto, voz, inicioMs, fimMs = inicioMs + 400) => ({ texto, voz, inicioMs, fimMs });

// Resposta no formato do Gemini Transcribe: posições em bytes UTF-8, que carregam a pontuação.
function resposta(texto, palavras) {
  const bytes = (t) => new TextEncoder().encode(t).length;
  let de = 0;
  const annotations = palavras.map(([p, speaker, ini, fim]) => {
    const i = texto.indexOf(p, de);
    de = i + p.length;
    return { type: 'word_info', text: p, speaker, start_offset: `${ini}s`, end_offset: `${fim}s`, start_index: bytes(texto.slice(0, i)), end_index: bytes(texto.slice(0, de)) };
  });
  return { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: texto, annotations }] }] };
}

async function comFetch(falso, trabalho) {
  const original = globalThis.fetch;
  globalThis.fetch = falso;
  try {
    return await trabalho();
  } finally {
    globalThis.fetch = original;
  }
}
const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });

test('separa só o áudio da gravação, com os tempos de origem', async () => {
  const partes = montarWebm({
    video: { codec: 'V_VP8', largura: 16, altura: 16 },
    audio: { codec: 'A_OPUS', taxa: 48000, canais: 1, privado: new Uint8Array(19) },
    blocos: [
      { trilha: 'video', tempoMs: 0, chave: true, dados: new Uint8Array(500) },
      { trilha: 'audio', tempoMs: 5, chave: true, dados: Uint8Array.from([1, 2]) },
      { trilha: 'audio', tempoMs: 65, chave: true, dados: Uint8Array.from([3, 4, 5]) },
    ],
    duracaoMs: 100,
  });
  const { trilha, blocos } = await separarAudio((async function* () { yield* partes; })());
  assert.deepEqual(blocos.map((b) => [b.tempoMs, [...b.dados]]), [[5, [1, 2]], [65, [3, 4, 5]]]);
  assert.equal(trilha.codec, 'A_OPUS');
  assert.equal(trilha.privado.length, 19);
});

test('gravação sem áudio avisa em vez de mandar um arquivo vazio', async () => {
  const partes = montarWebm({ video: { codec: 'V_VP8', largura: 16, altura: 16 }, blocos: [{ trilha: 'video', tempoMs: 0, chave: true, dados: new Uint8Array(9) }] });
  await assert.rejects(separarAudio((async function* () { yield* partes; })()), /não tem áudio/);
});

test('trechos: cabem em 15 min, se sobrepõem e cobrem tudo', () => {
  assert.equal(dividirEmTrechos(blocosDe(10 * MIN)).length, 1);
  const blocos = blocosDe(60 * MIN);
  const trechos = dividirEmTrechos(blocos);
  assert.equal(trechos.length, 5);
  assert.equal(trechos[0].inicioMs, 0);
  assert.equal(trechos.at(-1).fimMs, blocos.at(-1).tempoMs);
  for (const [i, t] of trechos.entries()) {
    assert.ok(t.fimMs - t.inicioMs < 15 * MIN);
    if (i) assert.ok(trechos[i - 1].fimMs - t.inicioMs > 80_000, 'sobreposição');
  }
});

test('áudio pesado vira trechos menores, para caber no pedido', () => {
  const trechos = dividirEmTrechos(blocosDe(30 * MIN, 1000, 1000), { maxBytes: 300_000 });
  for (const t of trechos) assert.ok(t.blocos.reduce((s, b) => s + b.dados.length, 0) <= 300_000);
  assert.equal(trechos.at(-1).fimMs, 30 * MIN - 1000);
});

test('o arquivo do trecho começa do zero', async () => {
  const trechos = dividirEmTrechos(blocosDe(30 * MIN));
  const arquivo = arquivoDoTrecho({ codec: 'A_OPUS', taxa: 48000, canais: 1, privado: null }, trechos[1]);
  assert.equal(arquivo.type, 'audio/webm');
  const quadros = new LeitorWebm().empurrar(new Uint8Array(await arquivo.arrayBuffer()));
  assert.equal(quadros.length, trechos[1].blocos.length);
  assert.equal(quadros[0].tempoMs, 0);
});

test('lê as palavras com acento e pontuação pelas posições em bytes', () => {
  const r = resposta('Olá, você está bem? É só isso.', [['Olá', 'spk:0', 0.1, 0.4], ['você', 'spk:0', 0.5, 0.7], ['está', 'spk:0', 0.7, 0.9], ['bem', 'spk:0', 0.9, 1.2], ['É', 'spk:1', 2, 2.1], ['só', 'spk:1', 2.1, 2.3], ['isso', 'spk:1', 2.3, 2.6]]);
  delete r.steps[0].content[0].annotations[0].start_index; // zero não vem na resposta
  const p = lerPalavras(r, 60_000);
  assert.deepEqual(p.map((x) => x.texto), ['Olá,', 'você', 'está', 'bem?', 'É', 'só', 'isso.']);
  assert.equal(p[0].inicioMs, 60_100);
  assert.equal(p.at(-1).fimMs, 62_600);
  assert.deepEqual(emFalas(p).map((f) => [f.voz, f.texto]), [['spk:0', 'Olá, você está bem?'], ['spk:1', 'É só isso.']]);
});

test('sem as posições (como no exemplo do Google), vale o texto da palavra', () => {
  const r = { steps: [{ content: [{ text: 'Hello world', annotations: [{ type: 'word_info', text: 'Hello', speaker: 'spk:0', start_offset: '0.100s', end_offset: '0.400s' }, { type: 'word_info', text: 'world', speaker: 'spk:0', start_offset: '0.500s', end_offset: '0.800s' }] }] }] };
  assert.deepEqual(lerPalavras(r).map((p) => p.texto), ['Hello', 'world']);
  assert.deepEqual(lerPalavras({}), []);
});

test('junta os trechos: a mesma voz mantém o número e nada se repete', () => {
  // no 2º trecho o Gemini numerou ao contrário: spk:0 é quem era spk:1
  const falas = (n) => [['a', 0], ['b', 1]].flatMap(([l, v]) => Array.from({ length: 5 }, (_, i) => palavra(`${l}${n}${i}`, v, (v * 5 + i) * 1000, (v * 5 + i) * 1000 + 800)));
  const comuns = falas('x').map((p) => ({ ...p, inicioMs: p.inicioMs + 90_000, fimMs: p.fimMs + 90_000 }));
  const um = { inicioMs: 0, fimMs: 100_000, palavras: [palavra('antes', 'spk:0', 1000), ...comuns.map((p) => ({ ...p, voz: `spk:${p.voz}` }))] };
  const dois = { inicioMs: 90_000, fimMs: 200_000, palavras: [...comuns.map((p) => ({ ...p, voz: `spk:${1 - p.voz}` })), palavra('depois', 'spk:0', 150_000), palavra('novo', 'spk:2', 160_000)] };
  const juntas = juntarTrechos([um, dois]);
  assert.equal(juntas.length, 13);
  assert.equal(new Set(juntas.map((p) => p.texto)).size, 13);
  const voz = (t) => juntas.find((p) => p.texto === t).voz;
  assert.equal(voz('antes'), 0);
  assert.equal(voz('ax0'), 0);
  assert.equal(voz('bx4'), 1);
  assert.equal(voz('depois'), 1);
  assert.equal(voz('novo'), 2);
});

test('voz que só aparece depois da emenda ganha número novo, sem tomar o de outra', () => {
  const juntas = juntarTrechos([
    { inicioMs: 0, fimMs: 100_000, palavras: [palavra('a', 'spk:0', 0), palavra('b', 'spk:1', 1000)] },
    { inicioMs: 90_000, fimMs: 200_000, palavras: [palavra('c', 'spk:0', 150_000)] },
  ]);
  assert.deepEqual(juntas.map((p) => p.voz), [0, 1, 2]);
});

test('falas quebram na troca de voz, na pausa e no fim de frase quando ficam longas', () => {
  const longas = Array.from({ length: 100 }, (_, i) => palavra(i % 10 === 9 ? 'fim.' : 'palavra', 0, i * 500));
  const falas = emFalas(longas);
  assert.ok(falas.length > 1);
  for (const f of falas) assert.match(f.texto, /fim\.$/);
  assert.equal(emFalas([palavra('a', 0, 0), palavra('b', 0, 10_000)]).length, 2);
  assert.deepEqual(falas.map((f) => f.id), falas.map((_, i) => i));
});

test('nomes: a legenda do mesmo momento dá o nome; na dúvida, Pessoa N', () => {
  const falas = [{ id: 0, voz: 3, texto: 'x', inicioMs: 0, fimMs: 5000 }, { id: 1, voz: 7, texto: 'y', inicioMs: 6000, fimMs: 9000 }, { id: 2, voz: 3, texto: 'z', inicioMs: 10_000, fimMs: 12_000 }];
  assert.deepEqual(darNomes(falas).map((f) => f.quem), ['Pessoa 1', 'Pessoa 2', 'Pessoa 1']);
  assert.equal('voz' in darNomes(falas)[0], false);
  const legendas = [{ quem: 'Ana Souza', inicioMs: 200, fimMs: 5200 }];
  assert.deepEqual(darNomes(falas, legendas).map((f) => f.quem), ['Ana Souza', 'Pessoa 1', 'Ana Souza']);
});

test('transcreve com o pedido certo: chave no cabeçalho, sem guardar no Google e português', async () => {
  const pedidos = [];
  const falas = await comFetch(async (url, op) => {
    pedidos.push({ url, op, corpo: JSON.parse(op.body) });
    return json(200, resposta('Bom dia.', [['Bom', 'spk:0', 0, 0.3], ['dia', 'spk:0', 0.3, 0.6]]));
  }, () => transcreverPeloAudio({ trilha: { codec: 'A_OPUS', taxa: 48000, canais: 1 }, blocos: blocosDe(5 * MIN) }, { chave: 'chave-de-teste', nomes: ['Ana Souza', 'Você', 'Pessoa 1'] }));
  assert.deepEqual(falas.map((f) => [f.quem, f.texto]), [['Pessoa 1', 'Bom dia.']]);
  const [{ url, op, corpo }] = pedidos;
  assert.equal(pedidos.length, 1);
  assert.ok(!url.includes('chave-de-teste'), 'a chave não vai no endereço');
  assert.equal(op.headers['x-goog-api-key'], 'chave-de-teste');
  assert.equal(corpo.store, false);
  assert.equal(corpo.input[0].mime_type, 'audio/webm');
  assert.deepEqual(corpo.generation_config.transcription_config.language_codes, ['pt-BR']);
  const vocabulario = corpo.generation_config.transcription_config.custom_vocabulary;
  assert.ok(vocabulario.includes('Ana Souza') && !vocabulario.includes('Você') && !vocabulario.includes('Pessoa 1'));
});

test('erro passageiro tenta de novo; trecho pronto não é pago duas vezes', async () => {
  const audio = { trilha: { codec: 'A_OPUS', taxa: 48000, canais: 1 }, blocos: blocosDe(30 * MIN) };
  const prontos = new Map();
  const total = dividirEmTrechos(audio.blocos).length;
  let n = 0;
  const certa = () => json(200, resposta('oi', [['oi', 'spk:0', 100, 100.5]]));
  // o último pedido sempre falha com um erro que não adianta repetir
  await assert.rejects(comFetch(async () => (++n === 1 ? json(503, {}) : n === total + 1 ? json(400, { error: { message: 'x' } }) : certa()), () => transcreverPeloAudio(audio, { chave: 'k', prontos, esperaMs: 1 })), /recusou o pedido/);
  assert.equal(prontos.size, total - 1);
  n = 0;
  await comFetch(async () => (n++, certa()), () => transcreverPeloAudio(audio, { chave: 'k', prontos, esperaMs: 1 }));
  assert.equal(n, 1);
});

test('erros do Gemini viram mensagens que dizem o que fazer', async () => {
  const invalida = [{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }];
  await comFetch(async () => json(400, invalida), () => assert.rejects(conferirChave('x'), (e) => e.chave && /não aceitou a chave/.test(e.message)));
  await comFetch(async () => json(404, {}), () => assert.rejects(conferirChave('x'), /não está disponível/));
  await comFetch(async () => { throw new TypeError('Failed to fetch'); }, () => assert.rejects(conferirChave('x'), (e) => e.repetir && /internet/.test(e.message)));
  const doDia = { error: { message: 'Quota exceeded', details: [{ quotaId: 'GenerateRequestsPerDayPerProject' }, { retryDelay: '30s' }] } };
  await comFetch(async () => json(429, doDia), () => assert.rejects(conferirChave('x'), (e) => !e.repetir && /limite de uso/.test(e.message)));
  await comFetch(async () => json(429, { error: { details: [{ retryDelay: '34s' }] } }), () => assert.rejects(conferirChave('x'), (e) => e.repetir && e.esperaMs === 34_000));
});

test('parar interrompe a espera entre tentativas', async () => {
  const controle = new AbortController();
  setTimeout(() => controle.abort(), 20);
  const audio = { trilha: { codec: 'A_OPUS', taxa: 48000, canais: 1 }, blocos: blocosDe(MIN) };
  await comFetch(async () => json(503, {}), () => assert.rejects(transcreverPeloAudio(audio, { chave: 'k', sinal: controle.signal, esperaMs: 60_000 }), (e) => e.name === 'AbortError'));
});

test('custo estimado: perto de US$ 0,19 por hora, mais as sobreposições', () => {
  const hora = custoEstimado(60 * MIN);
  assert.ok(hora > 0.19 && hora < 0.22, String(hora));
  assert.equal(custoEstimado(0), 0);
});
