/*
 * A página do link: mostra uma reunião compartilhada (vídeo, resumo e transcrição).
 * Tudo que vem da reunião entra como texto (textContent), nunca como HTML.
 */
import { comoFrase, endereco, ligarFormulario, pedir, sair } from './conta.js';

const $ = (id) => document.getElementById(id);
const id = /^#([A-Za-z0-9_-]{22})$/.exec(location.hash)?.[1] || ''; // depois do #: o endereço da reunião não vai para o GitHub

function el(tag, classe, ...filhos) {
  const n = document.createElement(tag);
  if (classe) n.className = classe;
  n.append(...filhos.filter((f) => f != null && f !== false));
  return n;
}

const semAcento = (t) => String(t).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const tempo = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  return `${h ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
};
const iniciais = (nome) => {
  const p = nome.trim().split(/\s+/);
  return ((p[0]?.[0] || '?') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
};
const pessoas = []; // na ordem em que falaram: cada uma com a sua cor
const cor = (nome) => (pessoas.includes(nome) ? pessoas.indexOf(nome) : pessoas.push(nome) - 1) % 8;

let tempoDoAviso;
function aviso(texto) {
  $('aviso').textContent = texto;
  $('aviso').hidden = false;
  clearTimeout(tempoDoAviso);
  tempoDoAviso = setTimeout(() => ($('aviso').hidden = true), 5000);
}

function recado(titulo, texto, { entrar = false, deNovo = false } = {}) {
  $('reuniao').hidden = true;
  $('recado').hidden = false;
  $('recado-titulo').textContent = titulo;
  $('recado-texto').textContent = texto;
  $('entrar').hidden = !entrar;
  $('de-novo').hidden = !deNovo;
}

async function copiar(texto, feito) {
  try {
    await navigator.clipboard.writeText(texto);
    aviso(feito);
  } catch {
    aviso('Não consegui copiar. Selecione o texto e use Ctrl+C.');
  }
}

// ------------------------------------------------------------ mostrar

let midia = null;
let falas = [];
let itens = [];

/** O arquivo vem de quem compartilhou: confere o formato antes de mostrar. */
function limparDados(d) {
  const texto = (v) => (typeof v === 'string' ? v : '');
  return {
    falas: (Array.isArray(d?.falas) ? d.falas : []).map((f) => ({ quem: texto(f?.quem) || 'Alguém', texto: texto(f?.texto), ms: Number(f?.ms) || 0 })).filter((f) => f.texto),
    resumo: (Array.isArray(d?.resumo) ? d.resumo : [])
      .map((b) => ({ titulo: texto(b?.titulo), texto: texto(b?.texto), itens: (Array.isArray(b?.itens) ? b.itens : []).map(texto).filter(Boolean) }))
      .filter((b) => b.titulo && (b.texto || b.itens.length)),
  };
}

function mostrarMidia(r) {
  if (r.modo === 'texto') return $('midia').replaceChildren();
  midia = document.createElement(r.modo === 'audio' ? 'audio' : 'video');
  midia.controls = true;
  midia.preload = 'metadata';
  midia.playsInline = true;
  midia.src = endereco(`/ver/${id}/video`, r.passe && `&passe=${r.passe}`);
  midia.addEventListener('timeupdate', destacar);
  midia.addEventListener('error', () => {
    $('midia').append(el('p', 'dica', 'Não consegui tocar a gravação neste aparelho. Abra o link num computador, pelo Google Chrome.'));
  }, { once: true });
  $('midia').replaceChildren(midia);
}

function mostrarResumo(blocos) {
  $('resumo').hidden = !blocos.length;
  if (!blocos.length) return;
  const botao = el('button', 'link', 'Copiar');
  botao.type = 'button';
  botao.addEventListener('click', () => copiar(blocos.map((b) => [b.titulo, ...(b.texto ? [b.texto] : b.itens.map((i) => `- ${i}`))].join('\n')).join('\n\n'), 'Resumo copiado.'));
  $('resumo').replaceChildren(
    el('div', 'cartao-topo', el('h2', '', 'Resumo'), botao),
    ...blocos.map((b) => el('div', 'bloco', el('h3', '', b.titulo), b.texto ? el('p', '', b.texto) : el('ul', '', ...b.itens.map((i) => el('li', '', i))))),
    el('p', 'dica', 'Feito pela I.A. a partir da transcrição. Confira nomes, valores e prazos.'),
  );
}

function mostrarFalas() {
  const busca = semAcento($('busca').value).trim();
  const lista = busca ? falas.filter((f) => semAcento(`${f.quem} ${f.texto}`).includes(busca)) : falas;
  itens = lista.map((f) => {
    const hora = el('button', 'tempo', tempo(f.ms));
    hora.type = 'button';
    hora.title = midia ? 'Ir para este momento' : '';
    hora.disabled = !midia;
    hora.addEventListener('click', () => {
      midia.currentTime = f.ms / 1000;
      midia.play().catch(() => {});
    });
    const li = el('li', `fala c${cor(f.quem)}`, el('span', 'avatar', iniciais(f.quem)), el('div', '', el('div', 'quem', el('strong', '', f.quem), hora), el('p', '', f.texto)));
    return { ms: f.ms, li };
  });
  const vazio = falas.length ? 'Nenhuma fala com essa busca.' : 'Esta reunião não tem transcrição.';
  $('falas').replaceChildren(...(itens.length ? itens.map((i) => i.li) : [el('li', 'dica', vazio)]));
  destacar();
}

function destacar() {
  if (!midia) return;
  const agora = midia.currentTime * 1000 + 250;
  let atual = null;
  for (const i of itens) if (i.ms <= agora) atual = i;
  for (const i of itens) i.li.classList.toggle('atual', i === atual && !midia.paused);
}

// Num link aberto dá para ver sem entrar; quem compartilhou entra por aqui para mudar ou desligar.
function mostrarConta(email) {
  $('conta-email').textContent = email;
  $('sair').hidden = $('meus').hidden = !email;
  $('entrar-topo').hidden = Boolean(email);
}

async function abrir() {
  if (!id) return recado('Link incompleto', 'Confira se o endereço foi copiado inteiro.');
  recado('Abrindo a reunião…', '');
  try {
    const r = await pedir(`/ver/${id}`);
    const dados = limparDados(await pedir(`/ver/${id}/dados`));
    falas = dados.falas;
    for (const f of falas) cor(f.quem);
    document.title = `${r.titulo} · iBPO`;
    $('titulo').textContent = r.titulo;
    const quando = r.inicio ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(r.inicio) : '';
    const minutos = Math.round(r.duracaoMs / 60000);
    $('sobre').textContent = [quando, minutos ? `${minutos} min` : '', `Compartilhada por ${r.dono}`].filter(Boolean).join(' · ');
    $('do-dono').hidden = !r.minha;
    $('acesso').value = r.acesso;
    mostrarConta(r.conta);
    mostrarMidia(r);
    mostrarResumo(dados.resumo);
    mostrarFalas();
    $('copiar').hidden = !falas.length;
    $('recado').hidden = true;
    $('reuniao').hidden = false;
  } catch (e) {
    if (e.status === 401) return recado('Entre para ver esta reunião', 'Ela foi compartilhada só com quem é da iBPO.', { entrar: true });
    if (e.status === 404) return recado('Reunião não encontrada', 'O link foi desligado ou está errado. Peça um novo para quem compartilhou.');
    recado('Não abriu', comoFrase(e), { deNovo: true });
  }
}

$('de-novo').addEventListener('click', abrir);
$('busca').addEventListener('input', mostrarFalas);
$('copiar').addEventListener('click', () => copiar(falas.map((f) => `[${tempo(f.ms)}] ${f.quem}: ${f.texto}`).join('\n'), 'Transcrição copiada.'));
$('sair').addEventListener('click', async () => {
  await sair();
  location.reload();
});
$('entrar-topo').addEventListener('click', () => {
  midia?.pause();
  recado('Entre na sua conta', 'Para mudar ou desligar um link que você criou.', { entrar: true });
});
ligarFormulario($('entrar'), abrir);
addEventListener('hashchange', () => location.reload()); // outro link aberto na mesma aba
$('acesso').addEventListener('change', async (e) => {
  const campo = e.target;
  const novo = campo.value;
  campo.disabled = true;
  try {
    await pedir(`/envios/${id}`, { method: 'PATCH', corpo: { acesso: novo } });
    aviso(novo === 'link' ? 'Agora qualquer pessoa com o link pode ver.' : 'Agora só quem é da iBPO pode ver.');
  } catch (erro) {
    campo.value = novo === 'link' ? 'ibpo' : 'link';
    aviso(`Não mudou: ${erro.message}.`);
  }
  campo.disabled = false;
});
$('desligar').addEventListener('click', () => $('confirmar').showModal());
$('confirmar').addEventListener('close', async () => {
  if ($('confirmar').returnValue !== 'sim') return;
  try {
    await pedir(`/envios/${id}`, { method: 'DELETE' });
    midia?.pause();
    recado('Link desligado', 'O vídeo e a transcrição foram apagados daqui. A gravação continua no seu computador.');
  } catch (erro) {
    aviso(`Não desliguei: ${erro.message}.`);
  }
});

abrir();
