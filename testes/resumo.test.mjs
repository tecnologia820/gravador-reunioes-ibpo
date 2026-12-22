import test from 'node:test';
import assert from 'node:assert/strict';
import '../lib/comum.js';
import * as A from '../lib/automatico.js';
import * as K from '../lib/copias.js';
import { lerResumo, MODELOS, resumir, resumoEmBlocos, resumoEmTexto } from '../lib/resumo.js';
import { medidasDoVideo, montarWebm } from '../lib/webm.js';

const C = globalThis.GravadorComum;
const reuniao = { titulo: 'Kickoff', inicio: new Date(2026, 11, 22, 10, 0).getTime(), duracaoMs: 60_000 };
const falas = [{ quem: 'Ana', texto: 'O fluxo de caixa é no papel.', inicioMs: 0, fimMs: 4000 }];
const certo = {
  contexto: 'Padaria com duas lojas.',
  dores: ['Fluxo de caixa no papel', '  '],
  decisoes: [],
  proximosPassos: [{ tarefa: 'Enviar os extratos', responsavel: 'Ana', prazo: 'sexta' }, { tarefa: 'Marcar o treinamento', responsavel: '', prazo: '' }, { tarefa: '' }],
  atencao: ['Conta PJ misturada com a pessoal'],
};
const resposta = (obj) => ({ status: 'completed', steps: [{ type: 'thought', content: [{ type: 'text', text: '{pensando' }] }, { type: 'model_output', content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] }] });
const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
async function comFetch(falso, trabalho) {
  const antes = globalThis.fetch;
  globalThis.fetch = falso;
  try {
    return await trabalho();
  } finally {
    globalThis.fetch = antes;
  }
}

test('lê o resumo, tira o que veio vazio e ignora o raciocínio do modelo', () => {
  const r = lerResumo(resposta(certo));
  assert.deepEqual(r.dores, ['Fluxo de caixa no papel']);
  assert.equal(r.proximosPassos.length, 2);
  assert.deepEqual(resumoEmBlocos(r).map((b) => b.titulo), ['Contexto', 'Dores', 'Próximos passos', 'Pontos de atenção']);
  assert.deepEqual(resumoEmBlocos(r)[2].itens, ['Enviar os extratos (Ana, sexta)', 'Marcar o treinamento']);
});

test('resposta com cerca de código é lida; resposta quebrada ou vazia não vira resumo', () => {
  assert.equal(lerResumo(resposta('```json\n' + JSON.stringify(certo) + '\n```')).contexto, 'Padaria com duas lojas.');
  assert.equal(lerResumo(resposta('não deu')), null);
  assert.equal(lerResumo(resposta('{"contexto": "x"')), null);
  assert.equal(lerResumo(resposta({ contexto: '', dores: [] })), null);
  assert.equal(lerResumo(resposta({ contexto: 5, dores: 'x', proximosPassos: {} })), null);
  assert.equal(lerResumo({}), null);
});

test('resumo em texto, para copiar', () => {
  const t = resumoEmTexto(reuniao, lerResumo(resposta(certo)));
  assert.match(t, /^Resumo: Kickoff\n22\/12\/2026 10:00\n\nContexto\nPadaria com duas lojas\.\n\nDores\n- Fluxo de caixa no papel/);
});

test('pede com store: false, chave no cabeçalho e a transcrição no pedido', async () => {
  const pedidos = [];
  const r = await comFetch(async (url, op) => (pedidos.push({ url, op, corpo: JSON.parse(op.body) }), json(200, resposta(certo))), () => resumir(reuniao, falas, { chave: 'chave-de-teste' }));
  assert.equal(r.modelo, MODELOS[0]);
  assert.equal(pedidos.length, 1);
  assert.ok(!pedidos[0].url.includes('chave-de-teste'));
  assert.equal(pedidos[0].op.headers['x-goog-api-key'], 'chave-de-teste');
  assert.equal(pedidos[0].corpo.store, false);
  assert.match(pedidos[0].corpo.input, /TRANSCRIÇÃO\nReunião: Kickoff[\s\S]*Ana: O fluxo de caixa é no papel\./);
});

test('modelo indisponível cai no segundo; formato recusado repete sem ele', async () => {
  const modelos = [];
  const r = await comFetch(async (_u, op) => {
    const c = JSON.parse(op.body);
    modelos.push(`${c.model}${c.response_format ? '' : ' sem formato'}`);
    if (c.model === MODELOS[0]) return json(404, {});
    return c.response_format ? json(400, { error: { message: 'Unknown name "response_format"' } }) : json(200, resposta(certo));
  }, () => resumir(reuniao, falas, { chave: 'k', esperaMs: 1 }));
  assert.deepEqual(modelos, [MODELOS[0], MODELOS[1], `${MODELOS[1]} sem formato`]);
  assert.equal(r.modelo, MODELOS[1]);
});

test('chave recusada para na hora; sem transcrição nem pede', async () => {
  let n = 0;
  await assert.rejects(comFetch(async () => (n++, json(400, [{ error: { message: 'API key not valid', details: [{ reason: 'API_KEY_INVALID' }] } }])), () => resumir(reuniao, falas, { chave: 'x' })), (e) => e.chave);
  assert.equal(n, 1);
  await assert.rejects(comFetch(async () => (n++, json(200, {})), () => resumir(reuniao, [], { chave: 'x' })), /não há transcrição/);
  assert.equal(n, 1);
});

test('automático: só com chave, ligado e com o que ouvir', () => {
  const r = { totalFalas: 3, tamanho: 5, tamanhoLeve: 1 };
  assert.deepEqual(A.automaticoAoTerminar(r, {}, true), { estado: 'pendente', tentativas: 0 });
  assert.equal(A.automaticoAoTerminar(r, {}, false), undefined);
  assert.equal(A.automaticoAoTerminar(r, { automatico: false }, true), undefined);
  assert.equal(A.automaticoAoTerminar({ totalFalas: 0, semMidia: true }, {}, true), undefined);
  assert.ok(A.automaticoAoTerminar({ totalFalas: 2, semMidia: true }, {}, true));
});

test('automático: uma reunião por vez, a mais nova primeiro, respeitando a espera', () => {
  const p = (id, inicio, extra) => ({ id, inicio, automatico: { estado: 'pendente', tentativas: 0, ...extra } });
  assert.equal(A.proximaAutomatica([p('a', 1), p('b', 2), p('c', 3, { naoAntesDe: 50 })], 10), 'b');
  assert.equal(A.proximaAutomatica([p('a', 1), { id: 'x', automatico: { estado: 'fazendo' } }], 10), null);
  assert.equal(A.proximaAutomatica([{ id: 'x' }], 10), null);
});

test('automático: falha passageira espera cada vez mais e desiste; chave recusada para na hora', () => {
  let a = { estado: 'fazendo', tentativas: 0 };
  const esperas = [];
  for (let i = 0; i < 3; i++) {
    a = A.depoisDeFalhar(a, 'sem internet', {}, 0);
    assert.equal(a.estado, 'pendente');
    esperas.push(a.naoAntesDe / 60_000);
  }
  assert.deepEqual(esperas, [2, 30, 360]);
  assert.equal(A.depoisDeFalhar(a, 'sem internet', {}, 0).estado, 'falhou');
  assert.equal(A.depoisDeFalhar({ tentativas: 0 }, 'x', { cortado: true }, 7).naoAntesDe, 7);
  assert.deepEqual(A.depoisDeFalhar({ tentativas: 0 }, 'x', { chave: true }), { tentativas: 1, erro: 'x', chave: true, estado: 'falhou' });
});

test('a cópia da transcrição espera a do áudio, mas só a primeira tentativa', () => {
  const r = { id: 'a', inicio: 1, copias: { transcricao: K.copiaNova(), leve: K.copiaNova() }, automatico: { estado: 'fazendo', tentativas: 0 } };
  assert.equal(K.proximaCopia([r]).parte, 'leve');
  r.automatico.tentativas = 1;
  assert.equal(K.proximaCopia([r]).parte, 'transcricao');
  r.automatico = { estado: 'pronto' };
  assert.equal(K.proximaCopia([r]).parte, 'transcricao');
});

test('nome da qualidade pelo tamanho da imagem', () => {
  assert.equal(C.nomeDaQualidade(1280, 720), '720p');
  assert.equal(C.nomeDaQualidade(1280, 633), '720p');
  assert.equal(C.nomeDaQualidade(960, 474), '540p');
  assert.equal(C.nomeDaQualidade(1920, 1080), '1080p');
  assert.equal(C.nomeDaQualidade(0, 0), '');
});

test('lê as medidas do vídeo só com o começo do arquivo', async () => {
  const partes = montarWebm({ video: { codec: 'V_VP8', largura: 1280, altura: 634, privado: null }, audio: null, blocos: [{ trilha: 'video', tempoMs: 0, chave: true, dados: new Uint8Array(200_000) }], duracaoMs: 1000 });
  assert.deepEqual(await medidasDoVideo(new Blob(partes)), { largura: 1280, altura: 634 });
  assert.equal(await medidasDoVideo(new Blob(['nada disso'])), null);
  assert.equal(await medidasDoVideo(null), null);
});
