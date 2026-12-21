import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../lib/comum.js';

const C = globalThis.GravadorComum;

test('legenda que cresce troca pelo texto novo', () => {
  assert.equal(C.mesclarTexto('Bom dia', 'Bom dia tudo bem'), 'Bom dia tudo bem');
  assert.equal(C.mesclarTexto('', 'Oi'), 'Oi');
  assert.equal(C.mesclarTexto('Oi', 'Oi tudo'), 'Oi tudo');
});

test('o Meet corrige a última palavra', () => {
  assert.equal(C.mesclarTexto('vamos fala', 'vamos falar da proposta'), 'vamos falar da proposta');
  assert.equal(C.mesclarTexto('ok vamos começar', 'Ok, vamos começar agora.'), 'Ok, vamos começar agora.');
});

test('fala longa: o Meet corta o começo e a gente emenda', () => {
  assert.equal(
    C.mesclarTexto('um dois três quatro cinco seis sete', 'cinco seis sete oito nove'),
    'um dois três quatro cinco seis sete oito nove',
  );
});

test('frase repetida não duplica nem perde texto', () => {
  assert.equal(C.mesclarTexto('a b c d a b c d e', 'a b c d e f'), 'a b c d a b c d e f');
  assert.equal(C.mesclarTexto('a b c d a b c d', 'a b c d a b c d e'), 'a b c d a b c d e');
});

test('pedaço do que já temos não apaga o resto', () => {
  assert.equal(C.mesclarTexto('um dois três quatro', 'dois três'), 'um dois três quatro');
});

test('texto sem relação continua a fala', () => {
  assert.equal(C.mesclarTexto('eu acho que sim', 'que bom'), 'eu acho que sim que bom');
});

test('sequência real de uma legenda não perde nada', () => {
  const quadros = [
    'Então',
    'Então hoje',
    'Então hoje a gente vai',
    'Então hoje a gente vai falar da proposta de BPO',
    'hoje a gente vai falar da proposta de BPO financeiro e do prazo',
    'falar da proposta de BPO financeiro e do prazo de implantação.',
  ];
  let texto = '';
  for (const q of quadros) texto = C.mesclarTexto(texto, q);
  assert.equal(texto, 'Então hoje a gente vai falar da proposta de BPO financeiro e do prazo de implantação.');
});

test('lê o bloco de legenda: nome na 1ª linha, sem texto de ícone', () => {
  assert.deepEqual(C.lerLinhasDaLegenda('Luciano\nBom dia\narrow_downward'), { quem: 'Luciano', texto: 'Bom dia' });
  assert.deepEqual(C.lerLinhasDaLegenda('só texto'), { quem: '', texto: 'só texto' });
  assert.deepEqual(C.linhasUteis(' a \n\n settings \n b '), ['a', 'b']);
});

test('"Você" vira o nome da pessoa', () => {
  assert.equal(C.nomeDeQuemFala('Você', 'Ana Souza'), 'Ana Souza');
  assert.equal(C.nomeDeQuemFala('You', ''), 'Você');
  assert.equal(C.nomeDeQuemFala('  Everton  Silva ', 'Ana'), 'Everton Silva');
});

test('código e título da reunião', () => {
  assert.equal(C.codigoDaSala('https://meet.google.com/mqp-kvpz-wjx?authuser=0'), 'mqp-kvpz-wjx');
  assert.equal(C.codigoDaSala('https://example.com'), '');
  assert.equal(C.tituloDaReuniao('Meet: mqp-kvpz-wjx', '', 'mqp-kvpz-wjx'), 'Reunião mqp-kvpz-wjx');
  assert.equal(C.tituloDaReuniao('Meet - Proposta Cliente X', '', 'abc-defg-hij'), 'Proposta Cliente X');
  assert.equal(C.tituloDaReuniao('Meet: abc', 'Kickoff Acme', 'abc'), 'Kickoff Acme');
});

test('formatos de tempo, tamanho e nome de arquivo', () => {
  assert.equal(C.formatarTempo(65_000), '01:05');
  assert.equal(C.formatarTempo(3_725_000), '1:02:05');
  assert.equal(C.formatarDuracao(45_000), '45 s');
  assert.equal(C.formatarDuracao(32 * 60_000), '32 min');
  assert.equal(C.formatarDuracao(65 * 60_000), '1 h 05 min');
  assert.equal(C.formatarTamanho(450 * 1024 * 1024), '450,0 MB');
  const quando = new Date(2026, 11, 21, 11, 44).getTime();
  assert.equal(C.nomeDeArquivo('Proposta: Cliente/X?', quando), '2026-12-21 11h44 - Proposta Cliente X');
  assert.equal(C.nomeDeArquivo('...', quando), '2026-12-21 11h44 - Reunião');
});

test('transcrição em texto e pedido de resumo', () => {
  const r = { titulo: 'Kickoff', inicio: new Date(2026, 11, 21, 9, 0).getTime(), duracaoMs: 600_000 };
  const falas = [
    { quem: 'Ana', texto: 'Bom dia', inicioMs: 1000 },
    { quem: 'Bruno', texto: 'Bom dia, Ana', inicioMs: 4000 },
    { quem: 'Ana', texto: '   ', inicioMs: 5000 },
  ];
  const t = C.transcricaoEmTexto(r, falas);
  assert.match(t, /^Reunião: Kickoff/);
  assert.match(t, /Participantes: Ana, Bruno/);
  assert.match(t, /\[00:01\] Ana: Bom dia\n\[00:04\] Bruno: Bom dia, Ana$/);
  assert.match(C.pedidoDeResumo(r, falas), /Dores e problemas/);
});

test('busca sem acento, iniciais e cor estável', () => {
  assert.ok(C.casaBusca('Implantação do BPO financeiro', 'implantacao bpo'));
  assert.ok(!C.casaBusca('Implantação', 'contabil'));
  assert.equal(C.iniciais('ana maria souza'), 'AS');
  assert.equal(C.iniciais('Luciano'), 'L');
  assert.equal(C.corDaPessoa('Ana'), C.corDaPessoa('Ana'));
  assert.ok(C.corDaPessoa('Ana') >= 0 && C.corDaPessoa('Ana') < 8);
});

test('versões e caminhos da atualização', () => {
  assert.ok(C.versaoMaior('1.0.10', '1.0.9'));
  assert.ok(!C.versaoMaior('1.0.0', '1.0.0'));
  assert.ok(!C.versaoMaior('0.9', '1.0'));
  assert.ok(C.caminhoSeguro('lib/comum.js'));
  assert.ok(C.caminhoSeguro('manifest.json'));
  for (const ruim of ['../x.js', '/etc/passwd', 'a\\b.js', 'C:/x.js', 'https://x/y.js', 'lib/../../x', '']) {
    assert.ok(!C.caminhoSeguro(ruim), ruim);
  }
});
