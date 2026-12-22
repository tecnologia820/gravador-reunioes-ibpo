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

test('título automático é trocado por quem estava na reunião, ou pela hora', () => {
  assert.equal(C.tituloEhAutomatico('Reunião abc-defg-hij', 'abc-defg-hij'), true);
  assert.equal(C.tituloEhAutomatico('Reunião', ''), true);
  assert.equal(C.tituloEhAutomatico('Proposta Cliente X', 'abc-defg-hij'), false);
  assert.equal(C.tituloPelasPessoas(['Você', 'Ana Souza']), 'Reunião com Ana Souza');
  assert.equal(C.tituloPelasPessoas(['Luciana Melo', 'Ana Souza', 'Bruno Lima'], 'Luciana Melo'), 'Reunião com Ana Souza e Bruno Lima');
  assert.equal(C.tituloPelasPessoas(['Ana', 'Bruno', 'Carla', 'Davi', 'Você']), 'Reunião com Ana, Bruno e mais 2');
  assert.equal(C.tituloPelasPessoas(['Você']), '');
  const inicio = new Date(2026, 11, 21, 14, 5).getTime();
  assert.equal(C.tituloParaMostrar({ titulo: 'Reunião abc-defg-hij', codigo: 'abc-defg-hij', participantes: ['Você', 'Ana Souza'], inicio }), 'Reunião com Ana Souza');
  assert.equal(C.tituloParaMostrar({ titulo: 'Reunião abc-defg-hij', codigo: 'abc-defg-hij', participantes: [], inicio }), 'Reunião das 14:05');
  assert.equal(C.tituloParaMostrar({ titulo: 'Kickoff Acme', codigo: 'abc-defg-hij', participantes: ['Ana'], inicio }), 'Kickoff Acme');
  // o que a pessoa escreveu fica, mesmo parecendo automático
  assert.equal(C.tituloParaMostrar({ titulo: 'Reunião', tituloEditado: true, participantes: ['Ana'], inicio }), 'Reunião');
});

test('filtros por período e por pessoa', () => {
  const agora = new Date(2026, 11, 21, 15, 0).getTime(); // domingo, 21/12/2026
  const em = (d, h = 10) => new Date(2026, 11, d, h).getTime();
  const reunioes = [
    { id: 'hoje', inicio: em(21, 9), participantes: ['Ana', 'Você'] },
    { id: 'ontem', inicio: em(20), participantes: ['Bruno'] },
    { id: 'semana', inicio: em(15, 0), participantes: ['Ana'] },
    { id: 'velha', inicio: em(14, 23), participantes: ['Ana'] },
    { id: 'novembro', inicio: new Date(2026, 10, 30, 18).getTime(), participantes: ['Carla'] },
  ];
  const ids = (f) => C.filtrarReunioes(reunioes, f, agora).map((r) => r.id);
  assert.deepEqual(ids({}), ['hoje', 'ontem', 'semana', 'velha', 'novembro']);
  assert.deepEqual(ids({ periodo: 'hoje' }), ['hoje']);
  assert.deepEqual(ids({ periodo: '7dias' }), ['hoje', 'ontem', 'semana']);
  assert.deepEqual(ids({ periodo: 'mes' }), ['hoje', 'ontem', 'semana', 'velha']);
  assert.deepEqual(ids({ periodo: 'mes-passado' }), ['novembro']);
  assert.deepEqual(ids({ periodo: 'datas', de: '2026-12-14', ate: '2026-12-15' }), ['semana', 'velha']);
  assert.deepEqual(ids({ periodo: 'datas', de: '2026-12-15', ate: '2026-12-14' }), ['semana', 'velha'], 'datas trocadas');
  assert.deepEqual(ids({ periodo: 'datas', de: '2026-12-20' }), ['hoje', 'ontem']);
  assert.deepEqual(ids({ periodo: 'datas' }), ['hoje', 'ontem', 'semana', 'velha', 'novembro'], 'sem datas = tudo');
  assert.deepEqual(ids({ pessoa: 'Ana' }), ['hoje', 'semana', 'velha']);
  assert.deepEqual(ids({ periodo: '7dias', pessoa: 'Ana' }), ['hoje', 'semana']);
  assert.deepEqual(C.pessoasDasReunioes(reunioes), ['Ana', 'Bruno', 'Carla']);
});

test('vídeo completo fica 3 dias; depois, só a versão leve', () => {
  const dia = 86_400_000;
  const agora = new Date(2026, 11, 21, 12).getTime();
  const r = { status: 'pronta', inicio: agora - 3 * dia - 3_600_000, fim: agora - 3 * dia, tamanho: 450e6, tamanhoLeve: 25e6 };
  assert.equal(C.hojeFicaSoALeve(r, {}, agora), true);
  assert.equal(C.hojeFicaSoALeve({ ...r, fim: agora - 3 * dia + 60_000 }, {}, agora), false, 'ainda não fez 3 dias');
  assert.equal(C.hojeFicaSoALeve({ ...r, tamanhoLeve: 0 }, {}, agora), false, 'gravada antes da 1.0.4, sem a leve');
  assert.equal(C.hojeFicaSoALeve({ ...r, soLeve: true }, {}, agora), false, 'já está só com a leve');
  assert.equal(C.hojeFicaSoALeve({ ...r, semMidia: true }, {}, agora), false, 'vídeo apagado');
  assert.equal(C.hojeFicaSoALeve({ ...r, status: 'gravando' }, {}, agora), false);
  assert.equal(C.hojeFicaSoALeve(r, { soLeveDepoisDeDias: false }, agora), false, 'desligado nos Ajustes');
  assert.equal(C.tamanhoGuardado(r), 475e6);
  assert.equal(C.tamanhoGuardado({ ...r, soLeve: true }), 25e6);
  assert.equal(C.tamanhoGuardado({ ...r, semMidia: true }), 0);
  assert.equal(C.tamanhoGuardado({ tamanho: 10 }), 10, 'reunião antiga, sem a leve');
});

// ------------------------------------------------ importar de Downloads (1.0.5)

test('precisa da versão leve: só reunião pronta, com vídeo e sem a leve', () => {
  const base = { status: 'pronta', tamanho: 5_000_000 };
  assert.equal(C.precisaDaLeve(base), true);
  assert.equal(C.precisaDaLeve({ ...base, tamanhoLeve: 10 }), false);
  assert.equal(C.precisaDaLeve({ ...base, semMidia: true }), false);
  assert.equal(C.precisaDaLeve({ ...base, soLeve: true }), false);
  assert.equal(C.precisaDaLeve({ ...base, status: 'gravando' }), false);
  assert.equal(C.precisaDaLeve({ ...base, tamanho: 0 }), false);
});

test('nome do arquivo salvo volta a ser data e título', () => {
  const inicio = new Date(2026, 11, 17, 16, 34).getTime();
  const base = C.nomeDeArquivo('Proposta: Cliente/Teste', inicio);
  const video = C.lerNomeDoArquivo(`${base}.webm`);
  assert.equal(video.inicio, inicio);
  assert.equal(video.titulo, 'Proposta Cliente Teste');
  assert.equal(video.tipo, 'video');
  const txt = C.lerNomeDoArquivo(`${base} - transcrição (2).txt`);
  assert.deepEqual([txt.tipo, txt.inicio, txt.titulo], ['transcricao', inicio, 'Proposta Cliente Teste']);
  assert.equal(C.lerNomeDoArquivo(`${base} (áudio) (1).webm`).audio, true);
  assert.equal(C.lerNomeDoArquivo(`${base} (versão leve).webm`).leve, true);
  assert.equal(C.lerNomeDoArquivo('foto.png'), null);
  assert.equal(C.lerNomeDoArquivo('notas.txt'), null);
  assert.equal(C.lerNomeDoArquivo('2026-12-17 16h34 - Sem transcrição.txt'), null);
});

test('junta vídeo e transcrição de cada reunião e prefere o vídeo completo', () => {
  const { grupos, ignorados } = C.agruparArquivosDeReuniao([
    '2026-12-17 16h34 - Kickoff (versão leve).webm',
    '2026-12-17 16h34 - Kickoff - transcrição.txt',
    '2026-12-17 16h34 - Kickoff.webm',
    '2026-12-16 09h00 - Reunião com Ana.webm',
    '2026-12-15 10h00 - Só texto - transcrição.txt',
    'desktop.ini',
  ]);
  assert.deepEqual(ignorados, ['desktop.ini']);
  assert.deepEqual(
    grupos.map((g) => [g.titulo, g.video?.nome || null, g.transcricao]),
    [
      ['Só texto', null, '2026-12-15 10h00 - Só texto - transcrição.txt'],
      ['Reunião com Ana', '2026-12-16 09h00 - Reunião com Ana.webm', null],
      ['Kickoff', '2026-12-17 16h34 - Kickoff.webm', '2026-12-17 16h34 - Kickoff - transcrição.txt'],
    ],
  );
  assert.equal(C.jaEstaNaLista([{ inicio: new Date(2026, 11, 16, 9, 0, 42).getTime() }], grupos[1].inicio), true);
  assert.equal(C.jaEstaNaLista([{ inicio: new Date(2026, 11, 16, 9, 1).getTime() }], grupos[1].inicio), false);
});

test('a transcrição salva em .txt volta com quem falou e em que minuto', () => {
  const inicio = new Date(2026, 11, 17, 16, 34).getTime();
  const falas = [
    { quem: 'Luciano Mendes', texto: 'Bom dia: vamos falar da proposta.', inicioMs: 0 },
    { quem: 'Você', texto: 'Perfeito.', inicioMs: 2400 },
    { quem: '', texto: 'Alguém sem nome', inicioMs: 65_000 },
    { quem: 'Ana', texto: 'Uma fala de\nduas linhas', inicioMs: 3_725_000 },
  ];
  const texto = '\ufeff' + C.transcricaoEmTexto({ titulo: 'Kickoff', inicio, duracaoMs: 3_780_000 }, falas);
  const lido = C.lerTranscricaoEmTexto(texto.replace(/\n/g, '\r\n'));
  assert.equal(lido.titulo, 'Kickoff');
  assert.equal(lido.inicio, inicio);
  assert.equal(lido.duracaoMs, 3_780_000);
  assert.deepEqual(lido.participantes, ['Luciano Mendes', 'Você', 'Ana']);
  assert.deepEqual(
    lido.falas.map((f) => [f.id, f.quem, f.texto, f.inicioMs, f.fimMs]),
    [
      [0, 'Luciano Mendes', 'Bom dia: vamos falar da proposta.', 0, 2000],
      [1, 'Você', 'Perfeito.', 2000, 65_000],
      [2, '', 'Alguém sem nome', 65_000, 3_725_000],
      [3, 'Ana', 'Uma fala de\nduas linhas', 3_725_000, 3_728_000],
    ],
  );
});

test('rotuloLigaLegendas aceita só o que liga as legendas', () => {
  const C = globalThis.GravadorComum;
  for (const sim of ['Ativar legendas', 'Ativar legendas (c)', 'Ativar legenda instantânea', 'Turn on captions (c)', 'Activar subtítulos']) {
    assert.equal(C.rotuloLigaLegendas(sim), true, sim);
  }
  for (const nao of ['Desativar legendas (c)', 'Desativar legenda instantânea', 'Legendas e tradução', 'Ativar a tradução simultânea', 'Abrir configurações de legenda', 'Turn off captions', '', null]) {
    assert.equal(C.rotuloLigaLegendas(nao), false, String(nao));
  }
});

test('motivoSemTranscricao explica pelo que o gravador viu das legendas', () => {
  const C = globalThis.GravadorComum;
  assert.match(C.motivoSemTranscricao({ legendas: ['sem-botao'] }), /não achou o botão/);
  assert.match(C.motivoSemTranscricao({ legendas: ['desligadas'] }), /ficaram desligadas/);
  // ligou depois de um começo sem botão: o que vale é que ficaram ligadas e ninguém apareceu
  assert.match(C.motivoSemTranscricao({ legendas: ['sem-botao', 'esperando'] }), /idioma/);
  assert.match(C.motivoSemTranscricao({ legendas: ['esperando', 'sem-leitura'] }), /não conseguiu ler/);
  assert.match(C.motivoSemTranscricao({}), /precisam estar ligadas/);
  assert.match(C.motivoSemTranscricao(null), /precisam estar ligadas/);
});
