/*
 * Tela de atualização: baixa a versão publicada (assinada pela iBPO), grava os
 * arquivos na pasta da extensão escolhida pela pessoa e recarrega a extensão.
 */
import './lib/comum.js';
import * as db from './lib/db.js';
import {
  atualizacaoConfigurada,
  baixarArquivos,
  buscarVersaoPublicada,
  conferirPasta,
  eVersaoNova,
  gravarNaPasta,
  versaoInstalada,
} from './lib/atualizacao.js';

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
let versao = null;

function mostrar({ selo, titulo, texto, erro = false, podeAtualizar = false, passos = false }) {
  $('#selo').textContent = selo;
  $('#selo').classList.toggle('erro', erro);
  $('#titulo').textContent = titulo;
  $('#texto').textContent = texto || '';
  $('#atualizar').hidden = !podeAtualizar;
  $('#passos').hidden = !passos;
}

function progresso(feitos, total, etapa) {
  $('#progresso').hidden = false;
  $('#barra').style.width = `${Math.round((feitos / total) * 100)}%`;
  $('#etapa').textContent = etapa;
}

async function gravandoAgora() {
  const reunioes = await db.listarReunioes();
  return reunioes.some((r) => r.status === 'gravando' && Date.now() - (r.ultimoSinalEm || r.inicio) < 2 * 60 * 1000);
}

// Pasta da extensão: a que já foi escolhida antes (se o Chrome ainda deixa) ou uma nova.
async function pastaDaExtensao() {
  const guardada = await db.lerAjuste('pastaDaExtensao');
  if (guardada) {
    try {
      let permissao = await guardada.queryPermission({ mode: 'readwrite' });
      if (permissao === 'prompt') permissao = await guardada.requestPermission({ mode: 'readwrite' });
      if (permissao === 'granted' && (await conferirPasta(guardada)).ok) return guardada;
    } catch {
      /* escolhe de novo */
    }
  }
  const pasta = await window.showDirectoryPicker({ id: 'gravador-reunioes-ibpo', mode: 'readwrite', startIn: 'documents' });
  const conferida = await conferirPasta(pasta);
  if (!conferida.ok) throw new Error(conferida.motivo);
  await db.salvarAjuste('pastaDaExtensao', pasta);
  return pasta;
}

async function atualizar() {
  const botao = $('#atualizar');
  botao.disabled = true;
  try {
    if (await gravandoAgora()) throw new Error('Há uma reunião sendo gravada agora. Atualize depois que ela terminar.');
    const pasta = await pastaDaExtensao();
    const arquivos = await baixarArquivos(versao, (f, t, c) => progresso(f, t * 2, `Baixando ${c}`));
    await gravarNaPasta(pasta, arquivos, (f, t, c) => progresso(t + f, t * 2, `Gravando ${c}`));
    await chrome.storage.local.set({ atualizandoPara: versao.versao });
    $('#etapa').textContent = 'Reiniciando o gravador…';
    setTimeout(() => chrome.runtime.reload(), 400);
  } catch (e) {
    botao.disabled = false;
    $('#progresso').hidden = true;
    $('#etapa').textContent = '';
    if (e?.name === 'AbortError') return; // fechou a janela de escolher pasta
    mostrar({ selo: 'Não deu certo', titulo: 'A atualização não terminou', texto: String(e?.message || e), erro: true, podeAtualizar: true, passos: true });
  }
}

async function iniciar() {
  $('#atualizar').addEventListener('click', atualizar);
  if (params.get('erro') === 'pasta') {
    await chrome.storage.local.remove('atualizacao');
    return mostrar({
      selo: 'Atenção',
      titulo: 'A versão não mudou',
      texto: 'Os arquivos foram gravados, mas o Chrome não está usando essa pasta. Em chrome://extensions, veja em “Carregada de” qual é a pasta da extensão e escolha essa aqui.',
      erro: true,
    });
  }
  if (!atualizacaoConfigurada()) {
    return mostrar({ selo: `Versão ${versaoInstalada()}`, titulo: 'Atualização automática desligada', texto: 'A iBPO ainda não ativou a atualização por aqui. Quando houver versão nova, você vai receber a pasta atualizada.' });
  }
  try {
    versao = await buscarVersaoPublicada();
  } catch (e) {
    return mostrar({ selo: 'Sem conexão', titulo: 'Não consegui conferir a versão nova', texto: String(e?.message || e), erro: true });
  }
  if (!versao || !eVersaoNova(versao)) {
    return mostrar({ selo: `Versão ${versaoInstalada()}`, titulo: 'Você já está com a versão mais nova', texto: 'Nada para atualizar agora.' });
  }
  mostrar({
    selo: `Versão ${versao.versao} disponível`,
    titulo: 'Tem versão nova do gravador',
    texto: `Você está com a versão ${versaoInstalada()}. A atualização leva poucos segundos e não mexe nas suas reuniões.`,
    podeAtualizar: true,
    passos: true,
  });
  if (versao.notas) {
    $('#notas').textContent = versao.notas;
    $('#notas').hidden = false;
  }
}

iniciar();
