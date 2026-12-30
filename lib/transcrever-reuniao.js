/*
 * Transcrever e resumir uma reunião guardada: lê do banco, chama o Gemini e grava o resultado.
 * Usado pela tela "Minhas reuniões" (quando a pessoa pede) e pelo documento invisível (sozinho,
 * quando a reunião termina).
 */
import './comum.js';
import * as db from './db.js';
import { resumir } from './resumo.js';
import { separarAudio, transcreverPeloAudio } from './transcricao-audio.js';
import { pedacosDosBlobs } from './versao-leve.js';

const C = globalThis.GravadorComum;

// A versão leve tem o mesmo áudio num arquivo ~20 vezes menor; se ela parou antes do fim, vale o completo.
async function audioDaReuniao(r, cancelado) {
  const fontes = [db.lerPedacosLeves, ...(r.soLeve ? [] : [db.lerPedacos])];
  let melhor = null;
  let erro = null;
  for (const ler of fontes) {
    const pedacos = await ler(r.id);
    if (!pedacos.length) continue;
    try {
      const audio = await separarAudio(pedacosDosBlobs(pedacos.map((p) => p.blob)), { cancelado });
      audio.fimMs = audio.blocos[audio.blocos.length - 1].tempoMs;
      if (!melhor || audio.fimMs > melhor.fimMs + 1000) melhor = audio;
      if (melhor.fimMs >= C.duracaoDoVideo(r) - 10_000) break;
    } catch (e) {
      if (cancelado()) throw e;
      erro = e;
    }
  }
  if (!melhor) throw erro || new Error('o áudio desta reunião não está mais guardado');
  return melhor;
}

/** Troca a transcrição da reunião pela do áudio. Devolve quantas falas ficaram. */
export async function transcreverReuniao(id, chave, { aoProgredir = () => {}, sinal } = {}) {
  const r = await db.lerReuniao(id);
  if (!r) throw new Error('a reunião não está mais na lista');
  aoProgredir(0.02, 'separando o áudio');
  const audio = await audioDaReuniao(r, () => Boolean(sinal?.aborted));
  // As legendas dizem de quem é cada voz (as desta reunião, ou as guardadas numa transcrição anterior).
  const legendas = r.transcricaoDe === 'audio' ? (await db.lerFalasDasLegendas(id)) || [] : await db.lerFalas(id);
  // O que já foi transcrito numa tentativa que parou no meio não é enviado (nem pago) de novo.
  const prontos = new Map((await db.lerTrechos(id)) || []);
  // O vídeo pode ter começado no meio: o áudio conta dali, e o que foi dito antes só existe nas legendas.
  const desde = r.videoDesdeMs || 0;
  const antes = desde ? legendas.filter((f) => f.inicioMs < desde - 1000) : [];
  const doVideo = C.falasNoTempoDoVideo(r, desde ? legendas.filter((f) => f.fimMs > desde) : legendas);
  const doAudio = await transcreverPeloAudio(audio, { chave, legendas: doVideo, nomes: C.participantes(legendas), aoProgredir, sinal, prontos, guardar: () => db.guardarTrechos(id, [...prontos]) });
  const falas = desde ? [...antes, ...doAudio.map((f) => ({ ...f, inicioMs: f.inicioMs + desde, fimMs: f.fimMs + desde }))].map((f, id) => ({ ...f, id })) : doAudio;
  const guardarAntiga = r.transcricaoDe !== 'audio' && legendas.length > 0;
  await db.trocarFalas(
    id,
    falas,
    // os participantes não mudam: "Pessoa 1" não serve para o nome da reunião nem para o filtro por pessoa
    { transcricaoDe: 'audio', transcritaEm: Date.now(), ...(guardarAntiga ? { temFalasDasLegendas: true } : {}) },
    { guardarAntiga },
  );
  await db.guardarTrechos(id, null);
  return falas.length;
}

/** Resume a transcrição que a reunião tem agora e guarda o resumo nela. */
export async function resumirReuniao(id, chave, { sinal } = {}) {
  const r = await db.lerReuniao(id);
  if (!r) throw new Error('a reunião não está mais na lista');
  const resumo = await resumir(r, await db.lerFalas(id), { chave, sinal });
  await db.atualizarReuniao(id, (x) => ({ ...x, resumo: { ...resumo, em: Date.now() } }));
  return resumo;
}
