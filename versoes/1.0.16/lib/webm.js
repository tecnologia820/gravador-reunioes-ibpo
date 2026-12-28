/*
 * O MediaRecorder do Chrome grava WebM sem a duração no cabeçalho: o player
 * mostra "--:--" e pular para um trecho fica ruim. Ao terminar a gravação,
 * escrevemos a duração no primeiro pedaço (o cabeçalho está nele); o resto do
 * arquivo não muda. Qualquer coisa fora do esperado devolve null e o arquivo
 * segue como foi gravado.
 */

const ID_EBML = 0x1a45dfa3;
const ID_SEGMENTO = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_ESCALA = 0x2ad7b1; // TimecodeScale (ns por unidade; padrão 1 ms)
const ID_DURACAO = 0x4489;
const ID_CLUSTER = 0x1f43b675;

function lerId(b, p) {
  const primeiro = b[p];
  if (primeiro === undefined) return null;
  let tam = 1;
  let marca = 0x80;
  while (tam <= 4 && !(primeiro & marca)) {
    tam++;
    marca >>= 1;
  }
  if (tam > 4 || p + tam > b.length) return null;
  let id = 0;
  for (let i = 0; i < tam; i++) id = id * 256 + b[p + i];
  return { id, tam };
}

function lerTamanho(b, p) {
  const primeiro = b[p];
  if (primeiro === undefined) return null;
  let tam = 1;
  let marca = 0x80;
  while (tam <= 8 && !(primeiro & marca)) {
    tam++;
    marca >>= 1;
  }
  if (tam > 8 || p + tam > b.length) return null;
  let valor = primeiro & (marca - 1);
  let desconhecido = valor === marca - 1;
  for (let i = 1; i < tam; i++) {
    const x = b[p + i];
    if (x !== 0xff) desconhecido = false;
    valor = valor * 256 + x;
  }
  return { valor, tam, desconhecido };
}

function lerInteiro(b, p, tam) {
  let v = 0;
  for (let i = 0; i < tam; i++) v = v * 256 + b[p + i];
  return v;
}

function lerFloat(b, p, tam) {
  const dv = new DataView(b.buffer, b.byteOffset + p, tam);
  return tam === 4 ? dv.getFloat32(0) : dv.getFloat64(0);
}

// Tamanho em 8 bytes (0x01 + 7 bytes): sempre válido e cabe qualquer Info.
function tamanhoEm8Bytes(valor) {
  const out = new Uint8Array(8);
  out[0] = 0x01;
  let v = valor;
  for (let i = 7; i >= 1; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  return out;
}

function juntar(partes) {
  const total = partes.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of partes) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

// Acha o elemento Info do segmento. Devolve as posições ou null.
function acharInfo(bytes) {
  const ebml = lerId(bytes, 0);
  if (!ebml || ebml.id !== ID_EBML) return null;
  const tEbml = lerTamanho(bytes, ebml.tam);
  if (!tEbml || tEbml.desconhecido) return null;
  let p = ebml.tam + tEbml.tam + tEbml.valor;
  const seg = lerId(bytes, p);
  if (!seg || seg.id !== ID_SEGMENTO) return null;
  const tSeg = lerTamanho(bytes, p + seg.tam);
  if (!tSeg) return null;
  const segmentoSemTamanho = tSeg.desconhecido;
  p += seg.tam + tSeg.tam;
  while (p < bytes.length) {
    const el = lerId(bytes, p);
    if (!el || el.id === ID_CLUSTER) return null;
    const t = lerTamanho(bytes, p + el.tam);
    if (!t || t.desconhecido) return null;
    const dados = p + el.tam + t.tam;
    const fim = dados + t.valor;
    if (el.id === ID_INFO) {
      if (fim > bytes.length) return null;
      return { inicio: p, tamId: el.tam, dados, fim, tamanho: t.valor, segmentoSemTamanho };
    }
    p = fim;
  }
  return null;
}

function lerFilhosDoInfo(bytes, info) {
  let escala = 1000000;
  let duracao = null;
  let q = info.dados;
  while (q < info.fim) {
    const f = lerId(bytes, q);
    if (!f) return null;
    const tf = lerTamanho(bytes, q + f.tam);
    if (!tf || tf.desconhecido) return null;
    const dq = q + f.tam + tf.tam;
    if (dq + tf.valor > info.fim) return null;
    if (f.id === ID_ESCALA) escala = lerInteiro(bytes, dq, tf.valor) || 1000000;
    if (f.id === ID_DURACAO && (tf.valor === 4 || tf.valor === 8)) duracao = { pos: dq, tam: tf.valor };
    q = dq + tf.valor;
  }
  return { escala, duracao };
}

/** Bytes do começo do arquivo com a duração gravada, ou null se não der. */
export function comDuracao(bytes, duracaoMs) {
  if (!(bytes instanceof Uint8Array) || !(duracaoMs > 0)) return null;
  const info = acharInfo(bytes);
  if (!info) return null;
  const filhos = lerFilhosDoInfo(bytes, info);
  if (!filhos) return null;
  const valor = (duracaoMs * 1e6) / filhos.escala;

  if (filhos.duracao) {
    const copia = bytes.slice();
    const dv = new DataView(copia.buffer, filhos.duracao.pos, filhos.duracao.tam);
    if (filhos.duracao.tam === 4) dv.setFloat32(0, valor);
    else dv.setFloat64(0, valor);
    return copia;
  }

  // Sem Duration: só dá para crescer o Info se o segmento não tiver tamanho
  // fixo (é o caso do MediaRecorder, que grava "tamanho desconhecido").
  if (!info.segmentoSemTamanho) return null;
  const elemento = new Uint8Array(11);
  elemento[0] = 0x44;
  elemento[1] = 0x89;
  elemento[2] = 0x88; // tamanho 8
  new DataView(elemento.buffer).setFloat64(3, valor);
  return juntar([
    bytes.subarray(0, info.inicio),
    bytes.subarray(info.inicio, info.inicio + info.tamId),
    tamanhoEm8Bytes(info.tamanho + elemento.length),
    bytes.subarray(info.dados, info.fim),
    elemento,
    bytes.subarray(info.fim),
  ]);
}

/** Duração gravada no cabeçalho, em ms (ou null). */
export function lerDuracao(bytes) {
  const info = acharInfo(bytes);
  if (!info) return null;
  const filhos = lerFilhosDoInfo(bytes, info);
  if (!filhos || !filhos.duracao) return null;
  return (lerFloat(bytes, filhos.duracao.pos, filhos.duracao.tam) * filhos.escala) / 1e6;
}

/** Igual a comDuracao, para Blob. Devolve um Blob novo ou null. */
export async function blobComDuracao(blob, duracaoMs) {
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const novo = comDuracao(bytes, duracaoMs);
    return novo ? new Blob([novo], { type: blob.type }) : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------
// Leitura e escrita de WebM inteiro, para gerar a versão leve de reuniões
// gravadas antes dela existir (1.0.5). O leitor recebe o arquivo aos poucos
// (pedaços do banco ou de um arquivo do computador) e devolve os quadros.

const ID_TRACKS = 0x1654ae6b;
const ID_TRILHA = 0xae;
const ID_VIDEO = 0xe0;
const ID_AUDIO = 0xe1;
const ID_GRUPO = 0xa0;
const ID_BLOCO = 0xa1;
const ID_BLOCO_SIMPLES = 0xa3;
const ID_REFERENCIA = 0xfb;
const ID_TEMPO_DO_CLUSTER = 0xe7;
const ID_CUES = 0x1c53bb6b;

// Elementos em que se entra (os filhos interessam); o resto é lido inteiro ou pulado.
const DESCER = new Set([ID_SEGMENTO, ID_CLUSTER, ID_INFO, ID_TRACKS, ID_TRILHA, ID_VIDEO, ID_AUDIO]);
const LER = new Set([ID_ESCALA, ID_DURACAO, 0xd7, 0x83, 0x86, 0x63a2, 0xb0, 0xba, 0xb5, 0x9f, ID_TEMPO_DO_CLUSTER, ID_BLOCO_SIMPLES, ID_GRUPO]);

const texto = (b, p, n) => String.fromCharCode(...b.subarray(p, p + n)).replace(/\0+$/, '');

function int16(b, p) {
  const v = (b[p] << 8) | b[p + 1];
  return v & 0x8000 ? v - 0x10000 : v;
}

// Quadros de um bloco, com ou sem "lacing" (vários quadros num bloco só).
function quadrosDoBloco(b, ini, fim) {
  const trilha = lerTamanho(b, ini);
  if (!trilha) return null;
  let p = ini + trilha.tam;
  const relativo = int16(b, p);
  const flags = b[p + 2];
  p += 3;
  const lacing = (flags >> 1) & 3;
  if (!lacing) return { trilha: trilha.valor, relativo, flags, quadros: [b.slice(p, fim)] };
  const n = b[p++] + 1;
  const tamanhos = [];
  if (lacing === 1) {
    // Xiph: cada tamanho é uma soma de bytes até um byte menor que 255
    for (let i = 0; i < n - 1; i++) {
      let t = 0;
      let x;
      do {
        x = b[p++];
        t += x;
      } while (x === 255 && p < fim);
      tamanhos.push(t);
    }
  } else if (lacing === 3) {
    // EBML: o 1º tamanho inteiro, os seguintes como diferença com sinal
    const primeiro = lerTamanho(b, p);
    if (!primeiro) return null;
    p += primeiro.tam;
    tamanhos.push(primeiro.valor);
    for (let i = 1; i < n - 1; i++) {
      const d = lerTamanho(b, p);
      if (!d) return null;
      p += d.tam;
      tamanhos.push(tamanhos[i - 1] + d.valor - (2 ** (7 * d.tam - 1) - 1));
    }
  } else {
    const cada = Math.floor((fim - p) / n);
    for (let i = 0; i < n - 1; i++) tamanhos.push(cada);
  }
  const quadros = [];
  for (const t of tamanhos) {
    if (t < 0 || p + t > fim) return null;
    quadros.push(b.slice(p, p + t));
    p += t;
  }
  quadros.push(b.slice(p, fim));
  return { trilha: trilha.valor, relativo, flags, quadros };
}

/**
 * Lê um WebM aos poucos: `empurrar(bytes)` devolve os quadros já completos,
 * `{ trilha, tempoMs, chave, dados }`. As trilhas ficam em `trilhas`
 * (`{ numero, tipo: 1 vídeo | 2 áudio, codec, privado, largura, altura, taxa, canais }`)
 * e a duração do cabeçalho, se houver, em `duracaoMs`.
 */
/** Largura e altura do vídeo, lidas do começo do arquivo (null se não tem vídeo ou não deu para ler). */
export async function medidasDoVideo(blob) {
  if (!blob) return null;
  const leitor = new LeitorWebm();
  try {
    leitor.empurrar(new Uint8Array(await blob.slice(0, 65536).arrayBuffer()));
  } catch {
    /* o que interessa (as trilhas) vem antes dos quadros */
  }
  const t = leitor.trilhas.find((x) => x.tipo === 1 && x.largura > 0 && x.altura > 0);
  return t ? { largura: t.largura, altura: t.altura } : null;
}

export class LeitorWebm {
  constructor() {
    this.resto = new Uint8Array(0);
    this.pular = 0;
    this.escala = 1000000;
    this.duracaoBruta = null;
    this.trilhas = [];
    this.trilha = null;
    this.cluster = 0;
  }

  get duracaoMs() {
    return this.duracaoBruta == null ? null : (this.duracaoBruta * this.escala) / 1e6;
  }

  empurrar(pedaco) {
    let novo = pedaco instanceof Uint8Array ? pedaco : new Uint8Array(pedaco);
    if (this.pular) {
      const n = Math.min(this.pular, novo.length);
      this.pular -= n;
      novo = novo.subarray(n);
    }
    const b = this.resto.length ? juntar([this.resto, novo]) : novo;
    const saida = [];
    let p = 0;
    while (p < b.length) {
      const el = lerId(b, p);
      if (!el) break;
      const t = lerTamanho(b, p + el.tam);
      if (!t) break;
      const dados = p + el.tam + t.tam;
      if (DESCER.has(el.id)) {
        if (el.id === ID_TRILHA) {
          this.trilha = { numero: 0, tipo: 0, codec: '', privado: null, largura: 0, altura: 0, taxa: 0, canais: 0 };
          this.trilhas.push(this.trilha);
        }
        p = dados;
        continue;
      }
      if (t.desconhecido) throw new Error('WebM com elemento sem tamanho');
      const fim = dados + t.valor;
      if (!LER.has(el.id)) {
        if (fim <= b.length) {
          p = fim;
          continue;
        }
        this.pular = fim - b.length; // elemento que não interessa (Cues, Void…): nem guarda
        p = b.length;
        break;
      }
      if (fim > b.length) break; // espera o resto do elemento
      this.ler(el.id, b, dados, fim, saida);
      p = fim;
    }
    this.resto = p < b.length ? b.slice(p) : new Uint8Array(0);
    return saida;
  }

  ler(id, b, ini, fim, saida) {
    const n = fim - ini;
    const tr = this.trilha;
    switch (id) {
      case ID_ESCALA:
        this.escala = lerInteiro(b, ini, n) || 1000000;
        break;
      case ID_DURACAO:
        if (n === 4 || n === 8) this.duracaoBruta = lerFloat(b, ini, n);
        break;
      case 0xd7:
        if (tr) tr.numero = lerInteiro(b, ini, n);
        break;
      case 0x83:
        if (tr) tr.tipo = lerInteiro(b, ini, n);
        break;
      case 0x86:
        if (tr) tr.codec = texto(b, ini, n);
        break;
      case 0x63a2:
        if (tr) tr.privado = b.slice(ini, fim);
        break;
      case 0xb0:
        if (tr) tr.largura = lerInteiro(b, ini, n);
        break;
      case 0xba:
        if (tr) tr.altura = lerInteiro(b, ini, n);
        break;
      case 0xb5:
        if (tr && (n === 4 || n === 8)) tr.taxa = lerFloat(b, ini, n);
        break;
      case 0x9f:
        if (tr) tr.canais = lerInteiro(b, ini, n);
        break;
      case ID_TEMPO_DO_CLUSTER:
        this.cluster = lerInteiro(b, ini, n);
        break;
      case ID_BLOCO_SIMPLES:
        this.bloco(quadrosDoBloco(b, ini, fim), null, saida);
        break;
      case ID_GRUPO: {
        // BlockGroup: o bloco e, se houver, a referência a outro quadro (sem ela é quadro-chave)
        let q = ini;
        let bloco = null;
        let temReferencia = false;
        while (q < fim) {
          const f = lerId(b, q);
          const tf = f && lerTamanho(b, q + f.tam);
          if (!tf || tf.desconhecido) break;
          const dq = q + f.tam + tf.tam;
          if (f.id === ID_BLOCO) bloco = quadrosDoBloco(b, dq, Math.min(fim, dq + tf.valor));
          if (f.id === ID_REFERENCIA) temReferencia = true;
          q = dq + tf.valor;
        }
        this.bloco(bloco, !temReferencia, saida);
        break;
      }
    }
  }

  bloco(bloco, chaveDoGrupo, saida) {
    if (!bloco) return;
    const base = ((this.cluster + bloco.relativo) * this.escala) / 1e6;
    const chave = chaveDoGrupo ?? Boolean(bloco.flags & 0x80);
    bloco.quadros.forEach((dados, i) => saida.push({ trilha: bloco.trilha, tempoMs: base + i * 20, chave, dados }));
  }
}

// --- escrita

const ID_EBML_VERSAO = [0x4286, 0x42f7, 0x42f2, 0x42f3, 0x4282, 0x4287, 0x4285];
const codificar = (s) => new TextEncoder().encode(s);

function bytesDoId(id) {
  const out = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v % 256);
  return Uint8Array.from(out);
}

function tamanhoEbml(valor) {
  for (let n = 1; n <= 8; n++) {
    if (valor < 2 ** (7 * n) - 1) {
      const out = new Uint8Array(n);
      let v = valor;
      for (let i = n - 1; i >= 0; i--) {
        out[i] = v % 256;
        v = Math.floor(v / 256);
      }
      out[0] |= 0x80 >> (n - 1);
      return out;
    }
  }
  throw new Error('elemento grande demais');
}

function elemento(id, ...conteudo) {
  const corpo = juntar(conteudo.flat(Infinity).filter(Boolean));
  return juntar([bytesDoId(id), tamanhoEbml(corpo.length), corpo]);
}

function inteiro(id, valor, bytes = 0) {
  let n = bytes || 1;
  if (!bytes) while (valor >= 2 ** (8 * n) && n < 8) n++;
  const out = new Uint8Array(n);
  let v = valor;
  for (let i = n - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  return elemento(id, out);
}

function decimal(id, valor) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, valor);
  return elemento(id, out);
}

const palavra = (id, s) => elemento(id, codificar(s));

/** CodecPrivate (av1C) de um código "av01.P.NNT.BB" do WebCodecs: perfil, nível, camada e 8/10 bits, 4:2:0. */
export function av1CDoCodec(codec) {
  const m = /^av01\.(\d)\.(\d\d)([MH])\.(\d\d)/.exec(codec || '');
  const perfil = m ? Number(m[1]) : 0;
  const nivel = m ? Number(m[2]) : 4;
  const camada = m && m[3] === 'H' ? 1 : 0;
  const altaProfundidade = m && Number(m[4]) > 8 ? 1 : 0;
  return Uint8Array.from([0x81, (perfil << 5) | nivel, (camada << 7) | (altaProfundidade << 6) | (1 << 3) | (1 << 2), 0]);
}

/**
 * Monta um WebM a partir de quadros já codificados. `video` e `audio`:
 * `{ codec: 'V_AV1' | 'A_OPUS' | …, privado, largura, altura, taxa, canais }` (ou null).
 * `blocos`: `{ trilha: 'video' | 'audio', tempoMs, chave, dados }`. Devolve as partes (para um Blob),
 * com duração, um cluster por quadro-chave e índice (Cues) para pular no vídeo.
 */
export function montarWebm({ video = null, audio = null, blocos = [], duracaoMs = 0 }) {
  const numero = { video: video ? 1 : 0, audio: audio ? (video ? 2 : 1) : 0 };
  const ordenados = blocos
    .filter((b) => numero[b.trilha])
    .map((b, i) => ({ ...b, tempoMs: Math.max(0, Math.round(b.tempoMs)), i }))
    .sort((a, b) => a.tempoMs - b.tempoMs || (a.trilha === b.trilha ? a.i - b.i : a.trilha === 'video' ? -1 : 1));

  const clusters = [];
  let atual = null;
  for (const b of ordenados) {
    const ehVideo = b.trilha === 'video';
    const limite = video ? 30_000 : 5_000;
    if (!atual || (ehVideo && b.chave) || b.tempoMs - atual.tempo > limite) {
      atual = { tempo: b.tempoMs, blocos: [], indice: ehVideo ? b.chave : !video };
      clusters.push(atual);
    }
    const rel = b.tempoMs - atual.tempo;
    const cabeca = Uint8Array.from([0x80 | numero[b.trilha], (rel >> 8) & 0xff, rel & 0xff, b.chave || !ehVideo ? 0x80 : 0]);
    atual.blocos.push(elemento(ID_BLOCO_SIMPLES, cabeca, b.dados));
  }
  const bytesDosClusters = clusters.map((c) => elemento(ID_CLUSTER, inteiro(ID_TEMPO_DO_CLUSTER, c.tempo), c.blocos));

  const ultimo = ordenados.length ? ordenados[ordenados.length - 1].tempoMs : 0;
  const info = elemento(ID_INFO, inteiro(ID_ESCALA, 1000000), decimal(ID_DURACAO, Math.max(duracaoMs || 0, ultimo)), palavra(0x4d80, 'Gravador iBPO'), palavra(0x5741, 'Gravador iBPO'));
  const trilhas = [];
  if (video) {
    trilhas.push(
      elemento(
        ID_TRILHA,
        inteiro(0xd7, numero.video),
        inteiro(0x73c5, numero.video),
        inteiro(0x83, 1),
        palavra(0x86, video.codec),
        video.privado ? elemento(0x63a2, video.privado) : null,
        elemento(ID_VIDEO, inteiro(0xb0, video.largura), inteiro(0xba, video.altura)),
      ),
    );
  }
  if (audio) {
    trilhas.push(
      elemento(
        ID_TRILHA,
        inteiro(0xd7, numero.audio),
        inteiro(0x73c5, numero.audio),
        inteiro(0x83, 2),
        palavra(0x86, audio.codec),
        audio.privado ? elemento(0x63a2, audio.privado) : null,
        inteiro(0x56bb, 80_000_000), // SeekPreRoll do Opus: 80 ms
        elemento(ID_AUDIO, decimal(0xb5, audio.taxa || 48000), inteiro(0x9f, audio.canais || 1)),
      ),
    );
  }
  const tracks = elemento(ID_TRACKS, trilhas);

  // Cues antes dos clusters: as posições têm 8 bytes fixos, então o tamanho não depende delas.
  const pontos = (posicoes) =>
    clusters.map((c, i) => (c.indice ? elemento(0xbb, inteiro(0xb3, c.tempo), elemento(0xb7, inteiro(0xf7, video ? numero.video : numero.audio), inteiro(0xf1, posicoes[i], 8))) : null));
  const temIndice = clusters.some((c) => c.indice);
  const tamanhoDosCues = temIndice ? elemento(ID_CUES, pontos(clusters.map(() => 0))).length : 0;
  const posicoes = [];
  let pos = info.length + tracks.length + tamanhoDosCues;
  for (const c of bytesDosClusters) {
    posicoes.push(pos);
    pos += c.length;
  }
  const cues = temIndice ? elemento(ID_CUES, pontos(posicoes)) : new Uint8Array(0);

  const cabecalhoEbml = elemento(
    ID_EBML,
    ID_EBML_VERSAO.map((id, i) => (id === 0x4282 ? palavra(id, 'webm') : inteiro(id, [1, 1, 4, 8, 0, 4, 2][i]))),
  );
  const corpo = [info, tracks, cues, ...bytesDosClusters];
  const total = corpo.reduce((s, p) => s + p.length, 0);
  return [cabecalhoEbml, bytesDoId(ID_SEGMENTO), tamanhoEm8Bytes(total), ...corpo];
}
