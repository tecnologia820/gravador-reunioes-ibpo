/*
 * Gera a versão leve (540p, 3 quadros/s, áudio a 24 kbps) de um vídeo que já
 * está no computador: reuniões gravadas antes da 1.0.4 e arquivos importados
 * de Downloads › Reuniões iBPO. Tudo roda aqui, com os codificadores do
 * próprio Chrome (WebCodecs); nada sai do computador.
 *
 * O vídeo é decodificado inteiro (cada quadro depende do anterior), mas só
 * 3 quadros por segundo são reduzidos e codificados de novo. Uma hora de
 * reunião leva alguns minutos.
 */
import './comum.js';
import { LeitorWebm, montarWebm, av1CDoCodec } from './webm.js';

const C = globalThis.GravadorComum;

// Quadros a cada 1/3 s e um quadro-chave a cada 10 s (para pular no vídeo).
const INTERVALO_US = 1e6 / C.VERSAO_LEVE.quadros;
const CHAVE_A_CADA_US = 10e6;
// Voz em quadros de 60 ms: menos sobra por bloco que os 20 ms do padrão.
const OPUS_VOZ = Object.freeze({ frameDuration: 60000, signal: 'voice', application: 'voip' });

const SAIDAS = [
  { codec: 'av01.0.04M.08', id: 'V_AV1', mime: 'av01' },
  { codec: 'vp09.00.10.08', id: 'V_VP9', mime: 'vp9' },
  { codec: 'vp8', id: 'V_VP8', mime: 'vp8' },
];

function codecDeEntrada(trilha) {
  switch (trilha.codec) {
    case 'V_VP8':
      return { codec: 'vp8' };
    case 'V_VP9':
      return { codec: 'vp09.00.10.08' };
    case 'V_AV1':
      return { codec: 'av01.0.04M.08' };
    case 'V_MPEG4/ISO/AVC': {
      const p = trilha.privado;
      if (!p || p.length < 4) return null;
      const hex = [...p.subarray(1, 4)].map((x) => x.toString(16).padStart(2, '0')).join('');
      return { codec: `avc1.${hex}`, description: p };
    }
    default:
      return null;
  }
}

/** Tamanho que cabe em 960x540 sem distorcer (números pares, como os codificadores pedem). */
export function tamanhoQueCabe(largura, altura, max = C.VERSAO_LEVE) {
  const fator = Math.min(1, max.largura / largura, max.altura / altura);
  return { largura: Math.max(2, Math.round((largura * fator) / 2) * 2), altura: Math.max(2, Math.round((altura * fator) / 2) * 2) };
}

function copiar(fonte) {
  if (!fonte) return null;
  if (fonte instanceof ArrayBuffer) return new Uint8Array(fonte.slice(0));
  return new Uint8Array(fonte.buffer.slice(fonte.byteOffset, fonte.byteOffset + fonte.byteLength));
}

// Cabeçalho Opus de reserva, caso o codificador não mande o dele.
function opusHead(canais, taxa) {
  const b = new Uint8Array(19);
  b.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, canais]);
  const dv = new DataView(b.buffer);
  dv.setUint16(10, 312, true);
  dv.setUint32(12, taxa, true);
  return b;
}

// Espera a fila do codificador baixar (pelo evento, que não é freado com a aba em segundo plano).
function esperarFila(codec, campo, maximo) {
  if (!codec || codec.state !== 'configured' || codec[campo] <= maximo) return null;
  return new Promise((ok) => {
    const pronto = () => {
      codec.removeEventListener('dequeue', pronto);
      clearTimeout(timer);
      ok();
    };
    const timer = setTimeout(pronto, 500);
    codec.addEventListener('dequeue', pronto);
  });
}

/** Pedaços de um Blob/File como Uint8Array, aos poucos. */
export async function* pedacosDoArquivo(arquivo) {
  const leitor = arquivo.stream().getReader();
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) return;
    yield value;
  }
}

/** Pedaços já guardados no banco (cada um é um Blob). */
export async function* pedacosDosBlobs(blobs) {
  for (const b of blobs) yield new Uint8Array(await b.arrayBuffer());
}

/**
 * Converte um WebM (vídeo VP8/VP9/AV1/H.264 com áudio Opus, ou só áudio) na versão leve.
 * `pedacos`: iterável assíncrono de Uint8Array. Devolve `{ blob, mime, duracaoMs, largura, altura }`.
 */
export async function converterParaLeve(pedacos, { duracaoMs: duracaoEsperada = 0, aoProgredir = () => {}, cancelado = () => false } = {}) {
  const L = C.VERSAO_LEVE;
  const leitor = new LeitorWebm();
  const blocos = [];
  let erro = null;
  const falhar = (e) => {
    erro = erro || e;
  };

  let vd = null; // decodificadores e codificadores de vídeo e áudio
  let ve = null;
  let ad = null;
  let ae = null;
  let saida = null;
  let medidas = null;
  let tela = null;
  let pincel = null;
  let trilhaVideo = null;
  let trilhaAudio = null;
  let configurado = false;
  let viuChave = false;
  let ehVp8 = false;
  let proximoUs = 0;
  let ultimaChaveUs = -Infinity;
  let ultimoMs = 0;
  let audioSaida = null;
  let quadrosCodificados = 0;
  let vozSuportada = false;

  function aoDecodificarQuadro(quadro) {
    try {
      const t = quadro.timestamp;
      if (t < proximoUs || !ve || ve.state !== 'configured') return;
      while (proximoUs <= t) proximoUs += INTERVALO_US;
      const w = quadro.displayWidth;
      const h = quadro.displayHeight;
      const fator = Math.min(medidas.largura / w, medidas.altura / h);
      const dw = Math.round(w * fator);
      const dh = Math.round(h * fator);
      pincel.fillStyle = '#000';
      pincel.fillRect(0, 0, medidas.largura, medidas.altura);
      pincel.drawImage(quadro, Math.floor((medidas.largura - dw) / 2), Math.floor((medidas.altura - dh) / 2), dw, dh);
      const reduzido = new VideoFrame(tela, { timestamp: t });
      const chave = t - ultimaChaveUs >= CHAVE_A_CADA_US;
      if (chave) ultimaChaveUs = t;
      ve.encode(reduzido, { keyFrame: chave });
      reduzido.close();
      quadrosCodificados++;
    } catch (e) {
      falhar(e);
    } finally {
      quadro.close();
    }
  }

  function aoDecodificarAudio(dados) {
    try {
      if (!ae) {
        ae = new AudioEncoder({
          output: (pedaco, meta) => {
            const desc = meta?.decoderConfig?.description;
            if (desc && !audioSaida.privado) audioSaida.privado = copiar(desc);
            const b = new Uint8Array(pedaco.byteLength);
            pedaco.copyTo(b);
            blocos.push({ trilha: 'audio', tempoMs: pedaco.timestamp / 1000, chave: true, dados: b });
          },
          error: falhar,
        });
        audioSaida = { codec: 'A_OPUS', taxa: dados.sampleRate, canais: dados.numberOfChannels, privado: null };
        const base = { codec: 'opus', sampleRate: dados.sampleRate, numberOfChannels: dados.numberOfChannels, bitrate: L.audioBps };
        ae.configure(vozSuportada ? { ...base, opus: OPUS_VOZ } : base);
      }
      if (ae.state === 'configured') ae.encode(dados);
    } catch (e) {
      falhar(e);
    } finally {
      dados.close();
    }
  }

  async function configurar() {
    trilhaVideo = leitor.trilhas.find((t) => t.tipo === 1) || null;
    trilhaAudio = leitor.trilhas.find((t) => t.tipo === 2 && t.codec === 'A_OPUS') || null;
    if (trilhaVideo) {
      const entrada = codecDeEntrada(trilhaVideo);
      if (!entrada || !(await VideoDecoder.isConfigSupported(entrada)).supported) {
        throw new Error(`o formato de vídeo ${trilhaVideo.codec || 'desconhecido'} não é lido por este navegador`);
      }
      ehVp8 = entrada.codec === 'vp8';
      medidas = tamanhoQueCabe(trilhaVideo.largura || 1280, trilhaVideo.altura || 720);
      for (const s of SAIDAS) {
        const config = {
          codec: s.codec,
          width: medidas.largura,
          height: medidas.altura,
          bitrate: L.videoBps,
          framerate: L.quadros,
          // constante + tempo real: mais rápido e não passa do alvo quando a tela muda muito
          // (numa tela de reunião comum fica em ~40 kbps de qualquer jeito)
          bitrateMode: 'constant',
          latencyMode: 'realtime',
          contentHint: 'text',
        };
        const r = await VideoEncoder.isConfigSupported(config).catch(() => ({ supported: false }));
        if (r.supported) {
          saida = { ...s, config: r.config || config };
          break;
        }
      }
      if (!saida) throw new Error('este navegador não codifica vídeo em AV1, VP9 nem VP8');
      tela = new OffscreenCanvas(medidas.largura, medidas.altura);
      pincel = tela.getContext('2d', { alpha: false });
      pincel.imageSmoothingQuality = 'high';
      ve = new VideoEncoder({
        output: (pedaco) => {
          const b = new Uint8Array(pedaco.byteLength);
          pedaco.copyTo(b);
          blocos.push({ trilha: 'video', tempoMs: pedaco.timestamp / 1000, chave: pedaco.type === 'key', dados: b });
        },
        error: falhar,
      });
      ve.configure(saida.config);
      vd = new VideoDecoder({ output: aoDecodificarQuadro, error: falhar });
      vd.configure(entrada);
    }
    if (trilhaAudio) {
      const config = { codec: 'opus', sampleRate: trilhaAudio.taxa || 48000, numberOfChannels: trilhaAudio.canais || 1 };
      if (trilhaAudio.privado) config.description = trilhaAudio.privado;
      const voz = { codec: 'opus', sampleRate: 48000, numberOfChannels: config.numberOfChannels, bitrate: L.audioBps, opus: OPUS_VOZ };
      vozSuportada = await AudioEncoder.isConfigSupported(voz).then((r) => r.supported, () => false);
      if ((await AudioDecoder.isConfigSupported(config)).supported) {
        ad = new AudioDecoder({ output: aoDecodificarAudio, error: falhar });
        ad.configure(config);
      }
    }
    if (!vd && !ad) throw new Error('o arquivo não tem vídeo nem áudio que dê para converter');
  }

  const fechar = () => {
    for (const c of [vd, ve, ad, ae]) {
      try {
        if (c && c.state !== 'closed') c.close();
      } catch {
        /* já fechado */
      }
    }
  };

  try {
    for await (const pedaco of pedacos) {
      if (cancelado()) throw new Error('cancelado');
      if (erro) throw erro;
      for (const q of leitor.empurrar(pedaco)) {
        if (!configurado) {
          await configurar();
          configurado = true;
        }
        const us = Math.round(q.tempoMs * 1000);
        if (trilhaVideo && q.trilha === trilhaVideo.numero && vd) {
          const chave = q.chave || (ehVp8 && q.dados.length > 0 && (q.dados[0] & 1) === 0);
          if (!viuChave && !chave) continue; // o decodificador precisa começar por um quadro-chave
          viuChave = true;
          vd.decode(new EncodedVideoChunk({ type: chave ? 'key' : 'delta', timestamp: us, data: q.dados }));
        } else if (trilhaAudio && q.trilha === trilhaAudio.numero && ad) {
          ad.decode(new EncodedAudioChunk({ type: 'key', timestamp: us, data: q.dados }));
        } else {
          continue;
        }
        ultimoMs = Math.max(ultimoMs, q.tempoMs);
        await esperarFila(vd, 'decodeQueueSize', 24);
        await esperarFila(ve, 'encodeQueueSize', 6);
        await esperarFila(ad, 'decodeQueueSize', 48);
        await esperarFila(ae, 'encodeQueueSize', 48);
        if (erro) throw erro;
      }
      const total = leitor.duracaoMs || duracaoEsperada;
      if (total > 0) aoProgredir(Math.min(0.99, ultimoMs / total));
    }
    if (!configurado) throw new Error('o arquivo está vazio ou não é um vídeo WebM');
    if (vd) await vd.flush();
    if (ad) await ad.flush();
    if (ve && ve.state === 'configured') await ve.flush();
    if (ae && ae.state === 'configured') await ae.flush();
    if (erro) throw erro;
  } finally {
    fechar();
  }

  if (trilhaVideo && !quadrosCodificados) throw new Error('nenhum quadro do vídeo pôde ser lido');
  const temAudio = Boolean(audioSaida && blocos.some((b) => b.trilha === 'audio'));
  if (temAudio && !audioSaida.privado) audioSaida.privado = opusHead(audioSaida.canais, audioSaida.taxa);
  const duracaoMs = Math.max(leitor.duracaoMs || duracaoEsperada || 0, ultimoMs);
  const video = saida ? { codec: saida.id, largura: medidas.largura, altura: medidas.altura, privado: saida.id === 'V_AV1' ? av1CDoCodec(saida.codec) : null } : null;
  const partes = montarWebm({ video, audio: temAudio ? audioSaida : null, blocos, duracaoMs });
  const mime = video ? `video/webm;codecs=${saida.mime}${temAudio ? ',opus' : ''}` : 'audio/webm;codecs=opus';
  aoProgredir(1);
  return { blob: new Blob(partes, { type: mime }), mime, duracaoMs, largura: medidas?.largura || 0, altura: medidas?.altura || 0 };
}

/** Confere que o arquivo gerado abre e tem a duração esperada antes de trocar qualquer coisa. */
export function conferirArquivo(blob, duracaoMs, { video = true } = {}) {
  return new Promise((ok, falhou) => {
    const m = document.createElement(video ? 'video' : 'audio');
    const url = URL.createObjectURL(blob);
    const fim = (e) => {
      clearTimeout(timer);
      m.removeAttribute('src');
      m.load();
      URL.revokeObjectURL(url);
      if (e) falhou(e);
      else ok();
    };
    const timer = setTimeout(() => fim(new Error('a versão leve não abriu a tempo')), 20000);
    m.muted = true;
    m.preload = 'auto';
    m.onerror = () => fim(new Error('a versão leve não abre no navegador'));
    m.onloadedmetadata = () => {
      if (video && !m.videoWidth) return fim(new Error('a versão leve ficou sem imagem'));
      if (!(m.duration > 0)) return fim(new Error('a versão leve ficou sem duração'));
      if (duracaoMs > 0 && Number.isFinite(m.duration) && Math.abs(m.duration * 1000 - duracaoMs) > Math.max(5000, duracaoMs * 0.05)) {
        return fim(new Error('a versão leve ficou com a duração diferente da reunião'));
      }
      m.onseeked = () => fim();
      m.currentTime = Math.min(m.duration / 2, 30);
    };
    m.src = url;
  });
}
