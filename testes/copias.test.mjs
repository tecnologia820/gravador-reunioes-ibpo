import test from 'node:test';
import assert from 'node:assert/strict';
import '../lib/comum.js';
import * as K from '../lib/copias.js';

const C = globalThis.GravadorComum;
const reuniao = (extra) => ({ id: 'a', inicio: 1000, status: 'pronta', totalFalas: 3, tamanho: 500e6, tamanhoLeve: 25e6, ...extra });

test('ao terminar, salva transcrição, leve e completo', () => {
  assert.deepEqual(Object.keys(K.copiasAoTerminar(reuniao(), { salvarNoPc: true, copiaCompleta: true })), ['transcricao', 'leve', 'completo']);
});

test('sem o completo nos ajustes, só vão os arquivos pequenos', () => {
  assert.deepEqual(Object.keys(K.copiasAoTerminar(reuniao(), { copiaCompleta: false })), ['transcricao', 'leve']);
});

test('sem versão leve, o completo vai mesmo com o ajuste desligado', () => {
  assert.deepEqual(Object.keys(K.copiasAoTerminar(reuniao({ tamanhoLeve: 0, totalFalas: 0 }), { copiaCompleta: false })), ['completo']);
});

test('cópia desligada ou reunião vazia não cria nada', () => {
  assert.equal(K.copiasAoTerminar(reuniao(), { salvarNoPc: false }), undefined);
  assert.equal(K.copiasAoTerminar(reuniao({ totalFalas: 0, semMidia: true })), undefined);
});

test('a fila faz primeiro o que é pequeno, em todas as reuniões', () => {
  const p = K.copiaNova();
  const lista = [
    { id: 'velha', inicio: 1, copias: { leve: p, completo: p } },
    { id: 'nova', inicio: 2, copias: { completo: p } },
  ];
  assert.deepEqual(K.proximaCopia(lista), { id: 'velha', parte: 'leve' });
  lista[0].copias.leve = { estado: 'pronta' };
  assert.deepEqual(K.proximaCopia(lista), { id: 'nova', parte: 'completo' });
});

test('o que a pessoa pediu na tela passa na frente', () => {
  const p = K.copiaNova();
  const lista = [{ id: 'a', inicio: 9, copias: { leve: p } }, { id: 'b', inicio: 1, copias: { completo: K.copiaNova({ pedida: true }) } }];
  assert.deepEqual(K.proximaCopia(lista, { gravando: true }), { id: 'b', parte: 'completo' });
});

test('durante uma gravação, o completo espera e o leve não', () => {
  const p = K.copiaNova();
  assert.equal(K.proximaCopia([{ id: 'a', copias: { completo: p } }], { gravando: true }), null);
  assert.deepEqual(K.proximaCopia([{ id: 'a', copias: { leve: p, completo: p } }], { gravando: true }), { id: 'a', parte: 'leve' });
});

test('a cópia que ainda espera o intervalo não é escolhida', () => {
  const lista = [{ id: 'a', copias: { leve: { estado: 'pendente', naoAntesDe: 500 } } }];
  assert.equal(K.proximaCopia(lista, { agora: 499 }), null);
  assert.deepEqual(K.proximaCopia(lista, { agora: 500 }), { id: 'a', parte: 'leve' });
});

test('parou no meio: recomeça na hora, depois espera, depois desiste', () => {
  let c = { estado: 'baixando', tentativas: 0, downloadId: 7 };
  c = K.depoisDeParar(c, 'USER_CANCELED', 1000);
  assert.equal(c.estado, 'pendente');
  assert.equal(c.naoAntesDe, 0);
  assert.equal(c.downloadId, undefined);
  c = K.depoisDeParar(c, 'CRASH', 1000);
  assert.equal(c.naoAntesDe, 61_000);
  for (let i = c.tentativas; i < K.MAX_TENTATIVAS; i++) c = K.depoisDeParar(c, 'CRASH', 1000);
  assert.equal(c.estado, 'falhou');
});

test('disco cheio não insiste e diz o motivo', () => {
  const c = K.depoisDeParar({ tentativas: 0 }, 'FILE_NO_SPACE');
  assert.equal(c.estado, 'falhou');
  assert.match(K.textoDaCopia('completo', c), /falta espaço no disco/);
});

test('sem andamento informado, mostra o tamanho e não "0%"', () => {
  const c = { estado: 'baixando' };
  assert.equal(K.textoDaCopia('completo', c, { fracao: 0, tamanho: '463 MB' }), 'Salvando o vídeo completo em Downloads (463 MB)…');
  assert.equal(K.textoDaCopia('completo', c, { fracao: 0.496, tamanho: '463 MB' }), 'Salvando o vídeo completo em Downloads (463 MB)… 49%');
});

test('temCopia só vale com o arquivo pronto, e entende reuniões antigas', () => {
  assert.equal(K.temCopia({ copias: { completo: { estado: 'baixando' } }, arquivoNoPc: 'Reuniões iBPO/x.webm' }, 'completo'), false);
  assert.equal(K.temCopia({ copias: { completo: { estado: 'pronta' } } }, 'completo'), true);
  assert.equal(K.temCopia({ arquivoNoPc: 'Reuniões iBPO/x.webm' }, 'completo'), true);
  assert.equal(K.temCopia({ arquivoNoPc: 'Reuniões iBPO/x (versão leve).webm' }, 'completo'), false);
  assert.equal(K.temCopia({ arquivoNoPc: 'Reuniões iBPO/x (versão leve).webm' }, 'leve'), true);
});

test('o vídeo completo não sai do gravador enquanto a cópia dele não chegou', () => {
  const agora = 10 * 86_400_000;
  const r = (completo) => reuniao({ fim: 0, inicio: 1, copias: completo && { completo } });
  for (const estado of ['pendente', 'montando', 'baixando', 'falhou']) assert.equal(C.hojeFicaSoALeve(r({ estado }), {}, agora), false, estado);
  for (const estado of ['pronta', 'cancelada']) assert.equal(C.hojeFicaSoALeve(r({ estado }), {}, agora), true, estado);
  assert.equal(C.hojeFicaSoALeve(r(null), {}, agora), true);
});
