import test from 'node:test';
import assert from 'node:assert/strict';
import { dadosDaPagina, mudouDepoisDeEnviar } from '../lib/nuvem.js';

test('a página recebe só as falas e o resumo, com “Você” trocado pelo nome', () => {
  const r = { id: 'x', url: 'https://meet.google.com/abc', resumo: { contexto: 'C', dores: ['d'], decisoes: [], proximosPassos: [], atencao: [] } };
  const d = dadosDaPagina(r, [{ id: 0, quem: 'Você', texto: 'oi', inicioMs: 1.6, fimMs: 9 }, { quem: 'Bia', texto: 'olá', inicioMs: 5 }], 'Ana');
  assert.deepEqual(d, { falas: [{ quem: 'Ana', texto: 'oi', ms: 2 }, { quem: 'Bia', texto: 'olá', ms: 5 }], resumo: [{ titulo: 'Contexto', texto: 'C' }, { titulo: 'Dores', itens: ['d'] }] });
  assert.deepEqual(dadosDaPagina({}, [], ''), { falas: [], resumo: [] });
});

test('avisa quando o que está no link ficou para trás', () => {
  const c = { titulo: 'A', em: 10 };
  assert.equal(mudouDepoisDeEnviar({ titulo: 'A' }), false);
  assert.equal(mudouDepoisDeEnviar({ titulo: 'A', compartilhada: c, resumo: { em: 5 } }), false);
  assert.equal(mudouDepoisDeEnviar({ titulo: 'B', compartilhada: c }), true);
  assert.equal(mudouDepoisDeEnviar({ titulo: 'A', compartilhada: c, resumo: { em: 11 } }), true);
  assert.equal(mudouDepoisDeEnviar({ titulo: 'A', compartilhada: c, transcritaEm: 11 }), true);
});
