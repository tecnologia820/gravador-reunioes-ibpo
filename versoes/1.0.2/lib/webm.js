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
