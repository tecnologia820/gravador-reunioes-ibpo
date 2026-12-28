import assert from 'node:assert/strict';
import test from 'node:test';
import { depoisDeNaoIr, escolher, esperandoConta, ESPERA_AO_TERMINAR_MS, marcaDoConteudo, nuvemAoComecar, nuvemAoTerminar, oQueFalta, proximaDaNuvem, quandoVoltar, restoDaApagada, salaParaMandar, segurarAsDeAntes, situacaoNaNuvem } from '../lib/na-nuvem.js';

const AGORA = 1_800_000_000_000;
const CONTA = 'ana@ibpo.com.br';
const reuniao = (x = {}) => ({ id: 'r1', titulo: 'Kickoff', inicio: AGORA - 3_600_000, status: 'pronta', totalFalas: 12, nuvem: { estado: 'pendente' }, ...x });

test('ao terminar, a reunião espera cinco minutos: dá tempo de escolher não enviar', () => {
  const nuvem = nuvemAoTerminar(reuniao({ nuvem: nuvemAoComecar() }), AGORA);
  assert.deepEqual(nuvem, { estado: 'pendente', escolha: AGORA, naoAntesDe: AGORA + ESPERA_AO_TERMINAR_MS });
  assert.equal(proximaDaNuvem([reuniao({ nuvem })], CONTA, AGORA + 60_000), null);
  assert.equal(proximaDaNuvem([reuniao({ nuvem })], CONTA, AGORA + ESPERA_AO_TERMINAR_MS)?.id, 'r1');
  assert.equal(quandoVoltar([reuniao({ nuvem })], CONTA), AGORA + ESPERA_AO_TERMINAR_MS);
});

test('quem escolheu não enviar durante a gravação continua fora; quem voltou atrás espera como as outras', () => {
  assert.deepEqual(nuvemAoTerminar(reuniao({ nuvem: escolher(nuvemAoComecar(), false, 5) }), AGORA), { estado: 'fora', escolha: 5 });
  assert.equal(nuvemAoTerminar(reuniao({ nuvem: escolher({ estado: 'fora' }, true) }), AGORA).naoAntesDe, AGORA + ESPERA_AO_TERMINAR_MS);
});

test('a que começou a ser gravada na versão antiga não vai sozinha, e fechar duas vezes não esquece o que já foi', () => {
  assert.equal(nuvemAoTerminar(reuniao({ nuvem: undefined }), AGORA), undefined);
  assert.equal(situacaoNaNuvem(reuniao({ status: 'gravando', nuvem: undefined }), CONTA, AGORA), null);
  for (const nuvem of [{ estado: 'guardada', conta: CONTA, escolha: 1, marca: 'x' }, { estado: 'pendente', conta: CONTA, escolha: 1 }]) assert.equal(nuvemAoTerminar(reuniao({ nuvem }), AGORA), nuvem);
});

test('reunião antiga, importada, sem fala, gravando ou sem conta não vai sozinha', () => {
  for (const x of [{ nuvem: undefined }, { totalFalas: 0 }, { status: 'gravando' }, { nuvem: { estado: 'fora' } }, { nuvem: { estado: 'falhou' } }]) assert.equal(oQueFalta(reuniao(x), CONTA), null, JSON.stringify(x));
  assert.equal(oQueFalta(reuniao(), undefined), null);
  assert.equal(oQueFalta(reuniao({ totalFalas: 0, resumo: { em: 1 } }), CONTA), 'guardar');
  assert.equal(quandoVoltar([reuniao({ totalFalas: 0 })], CONTA), null);
});

test('espera a transcrição pelo áudio, mas só a primeira tentativa dela', () => {
  assert.equal(oQueFalta(reuniao({ automatico: { estado: 'fazendo', tentativas: 0 } }), CONTA), null);
  assert.equal(oQueFalta(reuniao({ automatico: { estado: 'pendente', tentativas: 1 } }), CONTA), 'guardar');
  assert.equal(oQueFalta(reuniao({ automatico: { estado: 'pronto' } }), CONTA), 'guardar');
});

test('a guardada só vai de novo se algo mudou, e com a mesma conta', () => {
  const r = reuniao();
  const nuvem = { estado: 'guardada', conta: CONTA, marca: marcaDoConteudo(r) };
  assert.equal(oQueFalta({ ...r, nuvem }, CONTA), null);
  for (const x of [{ titulo: 'Outro' }, { resumo: { em: 5 } }, { transcritaEm: 9 }, { transcricaoDe: 'legendas' }, { totalFalas: 13 }]) assert.equal(oQueFalta({ ...r, ...x, nuvem }, CONTA), 'guardar', JSON.stringify(x));
  assert.equal(oQueFalta({ ...r, titulo: 'Outro', nuvem }, 'outra@ibpo.com.br'), null);
});

test('não enviar depois de ter ido (ou de poder ter ido) manda apagar; antes disso, não há o que apagar', () => {
  assert.deepEqual(escolher({ estado: 'pendente', escolha: 3, naoAntesDe: 5 }, false, AGORA), { estado: 'fora', escolha: AGORA });
  const saindo = escolher({ estado: 'guardada', conta: CONTA, escolha: 3, marca: 'x' }, false, AGORA);
  assert.deepEqual(saindo, { estado: 'fora', escolha: AGORA, conta: CONTA, tirar: true });
  assert.equal(oQueFalta(reuniao({ nuvem: saindo }), CONTA), 'tirar');
  assert.equal(oQueFalta(reuniao({ nuvem: saindo }), 'outra@ibpo.com.br'), null);
  // cada escolha é mais nova que a anterior, mesmo que o relógio do computador ande para trás
  assert.deepEqual(escolher(saindo, true, AGORA - 60_000), { estado: 'pendente', escolha: AGORA + 1, conta: CONTA });
});

test('com outra conta aberta, a que já começou a ir espera a conta dela', () => {
  const indo = reuniao({ nuvem: { estado: 'pendente', conta: CONTA, escolha: 1 } });
  assert.equal(oQueFalta(indo, 'outra@ibpo.com.br'), null);
  assert.equal(oQueFalta(indo, CONTA), 'guardar');
  assert.match(situacaoNaNuvem(indo, 'outra@ibpo.com.br', AGORA).texto, /com a conta ana@ibpo\.com\.br/);
});

test('apagada do computador: o que pode estar na nuvem continua na fila até sair', () => {
  for (const nuvem of [undefined, { estado: 'pendente', escolha: 1 }, { estado: 'fora', escolha: 1 }]) assert.equal(restoDaApagada(reuniao({ nuvem })), null);
  for (const nuvem of [{ estado: 'guardada', conta: CONTA, escolha: 1 }, { estado: 'pendente', conta: CONTA, escolha: 1 }, { estado: 'fora', tirar: true, conta: CONTA, escolha: 1 }]) {
    const resto = restoDaApagada(reuniao({ nuvem }));
    assert.equal(resto.apagada, true);
    assert.deepEqual(Object.keys(resto).sort(), ['apagada', 'id', 'inicio', 'nuvem']); // nada do que foi dito nem o título
    assert.equal(oQueFalta(resto, CONTA), 'tirar');
    assert.ok(resto.nuvem.escolha > 1);
  }
});

test('uma por vez, a mais nova primeiro', () => {
  const [a, b] = [reuniao({ id: 'a', inicio: 1 }), reuniao({ id: 'b', inicio: 2 })];
  assert.equal(proximaDaNuvem([a, b], CONTA, AGORA).id, 'b');
  assert.equal(proximaDaNuvem([], CONTA, AGORA), null);
});

test('sem internet tenta de novo cada vez mais devagar, sem desistir', () => {
  let n = { estado: 'pendente' };
  const esperas = [];
  for (let i = 0; i < 6; i++) {
    n = depoisDeNaoIr(n, 'sem resposta', {}, AGORA);
    esperas.push((n.naoAntesDe - AGORA) / 60_000);
  }
  assert.deepEqual(esperas, [2, 10, 60, 360, 360, 360]);
  assert.equal(n.estado, 'pendente');
  assert.equal(depoisDeNaoIr({ estado: 'pendente' }, 'grande demais', { definitivo: true }).estado, 'falhou');
});

test('a tela sempre diz onde a transcrição está e dá a saída', () => {
  const s = (x, conta = CONTA) => situacaoNaNuvem(reuniao(x), conta, AGORA);
  assert.deepEqual(s({ nuvem: { estado: 'pendente', naoAntesDe: AGORA + 1 } }).acoes, ['nao-enviar']);
  assert.equal(s({}).tipo, 'andando');
  assert.deepEqual(s({}, '').acoes, ['entrar', 'nao-enviar']);
  assert.deepEqual(s({ status: 'gravando', nuvem: nuvemAoComecar(), totalFalas: 0 }).acoes, ['nao-enviar']);
  assert.deepEqual(s({ nuvem: { estado: 'guardada', conta: CONTA } }).acoes, ['tirar']);
  assert.deepEqual(s({ nuvem: { estado: 'fora' } }).acoes, ['enviar']);
  assert.deepEqual(s({ nuvem: undefined }).acoes, ['enviar']);
  assert.match(s({ nuvem: { estado: 'fora', tirar: true, conta: CONTA, tentativas: 1, erro: 'sem internet' } }).texto, /ainda não saiu da nuvem: sem internet/);
  assert.match(s({ nuvem: { estado: 'fora', tirar: true, conta: 'outra@ibpo.com.br' } }).texto, /entre com a conta outra@ibpo\.com\.br/);
  assert.match(s({ nuvem: { estado: 'pendente', tentativas: 2, erro: 'sem internet' } }).texto, /ainda não foi.*sem internet/);
  assert.equal(s({ totalFalas: 0 }), null);
});

test('a tela diz quem vê: quem atende o lead também, menos na reunião guardada antes disso', () => {
  const texto = (x) => situacaoNaNuvem(reuniao({ codigo: 'abc-defg-hij', ...x }), CONTA, AGORA).texto;
  const lead = { id: 'd1', nome: 'Padaria do Zé', link: 'https://crm/negocios?abrir=d1' };
  const espera = { estado: 'pendente', naoAntesDe: AGORA + 1 };
  assert.match(texto({ nuvem: espera, lead }), /Quem atende Padaria do Zé no CRM também vê/);
  assert.match(texto({ nuvem: espera }), /Só você e a Matriz veem\. Se for de um lead do CRM, ela aparece na ficha dele/);
  assert.match(texto({ nuvem: espera, codigo: '', lead }), /Só você e a Matriz veem\.$/);
  assert.match(texto({ nuvem: { estado: 'guardada', conta: CONTA, marca: 'x', sala: 'abc-defg-hij' }, lead }), /Quem atende Padaria do Zé/);
  assert.match(texto({ nuvem: { estado: 'guardada', conta: CONTA, marca: 'x' }, lead }), /Só você e a Matriz veem\.$/);
});

test('a guardada na versão antiga nunca leva a sala, nem quando vai de novo; tirar e enviar outra vez leva', () => {
  const antiga = { estado: 'guardada', conta: CONTA, escolha: 1, marca: 'x' };
  assert.equal(salaParaMandar({ codigo: 'abc-defg-hij', nuvem: antiga }), '');
  assert.equal(salaParaMandar({ codigo: 'abc-defg-hij', nuvem: { ...antiga, sala: '' } }), '');
  assert.equal(salaParaMandar({ codigo: 'abc-defg-hij', nuvem: escolher(escolher(antiga, false), true) }), 'abc-defg-hij');
  assert.equal(salaParaMandar({ codigo: 'abc-defg-hij', nuvem: nuvemAoComecar() }), 'abc-defg-hij');
});

test('conectada sozinha, a conta não leva o que já estava gravado', () => {
  const terminou = nuvemAoTerminar({ nuvem: nuvemAoComecar() }, 1000);
  const [a, ...resto] = segurarAsDeAntes([
    reuniao({ id: 'a', nuvem: terminou }),
    reuniao({ id: 'gravando', status: 'gravando', nuvem: nuvemAoComecar() }),
    reuniao({ id: 'mandou-enviar', nuvem: escolher(undefined, true) }),
    reuniao({ id: 'ja-ia', nuvem: { ...terminou, conta: CONTA } }),
    reuniao({ id: 'fora', nuvem: escolher(undefined, false) }),
    reuniao({ id: 'antiga', nuvem: undefined }),
  ]);
  assert.equal(resto.length, 0);
  assert.equal(a.id, 'a');
  assert.equal(a.nuvem.estado, 'fora');
  assert.equal(a.nuvem.tirar, undefined);
  assert.equal(oQueFalta(reuniao({ nuvem: a.nuvem }), CONTA), null);
  assert.deepEqual(situacaoNaNuvem(reuniao({ nuvem: a.nuvem }), CONTA).acoes, ['enviar']);
});

test('conta quantas reuniões só esperam a pessoa abrir a conta', () => {
  assert.equal(esperandoConta([reuniao(), reuniao({ totalFalas: 0 }), reuniao({ status: 'gravando' }), reuniao({ nuvem: { estado: 'fora' } }), reuniao({ nuvem: undefined })]), 1);
});
