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
