import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comDuracao, lerDuracao } from '../lib/webm.js';

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

// Cabeçalho como o do MediaRecorder: segmento de tamanho desconhecido, Info sem Duration.
function cabecalho({ segmentoFixo = false, duracao = null } = {}) {
  const ebml = [0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84, ...ascii('webm')];
  const segmento = segmentoFixo ? [0x18, 0x53, 0x80, 0x67, 0x84, 0, 0, 0, 0] : [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  const filhos = [0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40, 0x4d, 0x80, 0x84, ...ascii('test')];
  if (duracao != null) {
    const d = new Uint8Array(8);
    new DataView(d.buffer).setFloat64(0, duracao);
    filhos.push(0x44, 0x89, 0x88, ...d);
  }
  const info = [0x15, 0x49, 0xa9, 0x66, 0x80 | filhos.length, ...filhos];
  const tracks = [0x16, 0x54, 0xae, 0x6b, 0x80];
  const cluster = [0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xe7, 0x81, 0x00, 1, 2, 3, 4];
  return new Uint8Array([...ebml, ...segmento, ...info, ...tracks, ...cluster]);
}

test('grava a duração no cabeçalho do MediaRecorder', () => {
  const original = cabecalho();
  assert.equal(lerDuracao(original), null);
  const novo = comDuracao(original, 65_432);
  assert.ok(novo);
  assert.equal(Math.round(lerDuracao(novo)), 65_432);
  assert.equal(novo.length, original.length + 11 + 7); // Duration + tamanho do Info em 8 bytes
  assert.deepEqual([...novo.slice(-24)], [...original.slice(-24)]); // o resto do arquivo não muda
});

test('troca a duração quando ela já existe', () => {
  const novo = comDuracao(cabecalho({ duracao: 10 }), 90_000);
  assert.equal(Math.round(lerDuracao(novo)), 90_000);
});

test('não mexe no que não reconhece', () => {
  assert.equal(comDuracao(cabecalho({ segmentoFixo: true }), 1000), null);
  assert.equal(comDuracao(new Uint8Array([1, 2, 3]), 1000), null);
  assert.equal(comDuracao(cabecalho(), 0), null);
});

// ---------------------------------------------------- leitura e escrita inteiras

import { LeitorWebm, montarWebm, av1CDoCodec } from '../lib/webm.js';

function juntarPartes(partes) {
  const total = partes.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of partes) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function lerEmPedacos(bytes, tamanho) {
  const leitor = new LeitorWebm();
  const quadros = [];
  for (let p = 0; p < bytes.length; p += tamanho) quadros.push(...leitor.empurrar(bytes.subarray(p, p + tamanho)));
  return { leitor, quadros };
}

const exemplo = () => {
  const blocos = [];
  for (let s = 0; s < 25; s++) {
    for (const ms of [0, 333, 667]) blocos.push({ trilha: 'video', tempoMs: s * 1000 + ms, chave: ms === 0 && s % 10 === 0, dados: Uint8Array.from([s, ms & 0xff, 7, 7, 7]) });
    for (let a = 0; a < 50; a++) blocos.push({ trilha: 'audio', tempoMs: s * 1000 + a * 20, chave: true, dados: Uint8Array.from([0xfc, s, a]) });
  }
  return blocos;
};

test('o WebM montado volta igual pelo leitor, lido em pedaços de qualquer tamanho', () => {
  const blocos = exemplo();
  const partes = montarWebm({
    video: { codec: 'V_AV1', privado: av1CDoCodec('av01.0.04M.08'), largura: 960, altura: 540 },
    audio: { codec: 'A_OPUS', privado: Uint8Array.from([0x4f, 0x70, 0x75, 0x73]), taxa: 48000, canais: 2 },
    blocos,
    duracaoMs: 25_000,
  });
  const bytes = juntarPartes(partes);
  assert.equal(Math.round(lerDuracao(bytes.subarray(0, 4096))), 25_000);
  for (const tamanho of [7, 1000, 65536, bytes.length]) {
    const { leitor, quadros } = lerEmPedacos(bytes, tamanho);
    assert.equal(leitor.duracaoMs, 25_000);
    assert.deepEqual(
      leitor.trilhas.map((t) => [t.numero, t.tipo, t.codec, t.largura, t.altura, t.taxa, t.canais]),
      [
        [1, 1, 'V_AV1', 960, 540, 0, 0],
        [2, 2, 'A_OPUS', 0, 0, 48000, 2],
      ],
    );
    assert.deepEqual([...leitor.trilhas[0].privado], [0x81, 0x04, 0x0c, 0x00]);
    assert.equal(quadros.length, blocos.length);
    const video = quadros.filter((q) => q.trilha === 1);
    assert.equal(video.length, 75);
    assert.deepEqual(video.filter((q) => q.chave).map((q) => q.tempoMs), [0, 10_000, 20_000]);
    assert.deepEqual([...video[4].dados], [1, 333 & 0xff, 7, 7, 7]);
    const tempos = quadros.map((q) => q.tempoMs);
    assert.deepEqual(tempos, [...tempos].sort((a, b) => a - b));
  }
});

test('só áudio também vira WebM (reuniões antigas gravadas só com áudio)', () => {
  const blocos = exemplo().filter((b) => b.trilha === 'audio');
  const bytes = juntarPartes(montarWebm({ audio: { codec: 'A_OPUS', taxa: 48000, canais: 1 }, blocos, duracaoMs: 25_000 }));
  const { leitor, quadros } = lerEmPedacos(bytes, 333);
  assert.deepEqual(leitor.trilhas.map((t) => [t.numero, t.tipo]), [[1, 2]]);
  assert.equal(quadros.length, blocos.length);
});

test('blocos com vários quadros (lacing Xiph, EBML e fixo) e BlockGroup', () => {
  // cabeçalho mínimo + Tracks com uma trilha de áudio + um cluster com 4 blocos
  const cabeca = [0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  const tracks = [0x16, 0x54, 0xae, 0x6b, 0x86, 0xae, 0x84, 0xd7, 0x81, 0x01, 0x83, 0x81, 0x02].slice(0, 13);
  tracks[4] = 0x80 | (tracks.length - 5);
  tracks[6] = 0x80 | (tracks.length - 7);
  const bloco = (lacing, extra, dados) => [0x81, 0x00, 0x0a, 0x80 | (lacing << 1), ...extra, ...dados];
  const xiph = bloco(1, [2, 3, 2], [1, 1, 1, 2, 2, 3, 3, 3]); // 3 quadros: 3, 2 e o resto (3)
  const ebml = bloco(3, [2, 0x82, 0xbf + 1], [1, 1, 2, 2, 2, 3]); // 2 e 2+1=3, o resto 1
  const fixo = bloco(2, [1], [4, 4, 5, 5]); // 2 quadros de 2
  const grupo = [0xa0, 0x80 | 8, 0xa1, 0x86, 0x81, 0x00, 0x14, 0x00, 9, 9];
  const simples = (b) => [0xa3, 0x80 | b.length, ...b];
  const conteudo = [0xe7, 0x81, 0x64, ...simples(xiph), ...simples(ebml), ...simples(fixo), ...grupo];
  const cluster = [0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, ...conteudo];
  const { leitor, quadros } = lerEmPedacos(Uint8Array.from([...cabeca, ...tracks, ...cluster]), 5);
  assert.equal(leitor.trilhas.length, 1);
  assert.deepEqual(
    quadros.map((q) => [q.tempoMs, [...q.dados].join('')]),
    [
      [110, '111'],
      [130, '22'],
      [150, '333'],
      [110, '11'],
      [130, '222'],
      [150, '3'],
      [110, '44'],
      [130, '55'],
      [120, '99'],
    ],
  );
  assert.equal(quadros[8].chave, true); // BlockGroup sem referência
});

test('av1C segue o código do codec', () => {
  assert.deepEqual([...av1CDoCodec('av01.0.04M.08')], [0x81, 0x04, 0x0c, 0x00]);
  assert.deepEqual([...av1CDoCodec('av01.0.08H.10')], [0x81, 0x08, 0xcc, 0x00]);
});
