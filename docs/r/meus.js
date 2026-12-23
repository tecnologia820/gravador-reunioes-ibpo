/*
 * "Meus links": quem entrou vê os links que criou e pode desligar qualquer um, mesmo que o
 * gravador tenha sido reinstalado ou a reunião apagada do computador.
 */
import { comoFrase, ligarFormulario, pedir, sair } from './conta.js';

const $ = (id) => document.getElementById(id);

function el(tag, classe, texto) {
  const n = document.createElement(tag);
  if (classe) n.className = classe;
  if (texto) n.textContent = texto;
  return n;
}

function aviso(texto) {
  $('aviso').textContent = texto;
  $('aviso').hidden = false;
  setTimeout(() => ($('aviso').hidden = true), 5000);
}

function linha(r) {
  const li = el('li');
  const texto = el('div');
  const titulo = el('a', '', r.titulo);
  titulo.href = `./#${r.id}`;
  const quando = r.inicio ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(r.inicio) : '';
  const quem = r.acesso === 'link' ? 'qualquer pessoa com o link' : 'só quem é da iBPO';
  texto.append(titulo, el('p', '', [quando, r.pronta ? quem : 'envio não terminou'].filter(Boolean).join(' · ')));
  // Dois cliques no mesmo botão, para não desligar sem querer.
  const botao = el('button', 'link perigo', 'Desligar');
  botao.type = 'button';
  botao.addEventListener('click', async () => {
    if (!botao.dataset.certeza) {
      botao.dataset.certeza = '1';
      botao.textContent = 'Desligar mesmo?';
      setTimeout(() => (delete botao.dataset.certeza, (botao.textContent = 'Desligar')), 5000);
      return;
    }
    botao.disabled = true;
    try {
      await pedir(`/envios/${r.id}`, { method: 'DELETE' });
      aviso('Link desligado.');
      await abrir();
    } catch (e) {
      botao.disabled = false;
      aviso(`Não desliguei: ${e.message}.`);
    }
  });
  li.append(texto, botao);
  return li;
}

async function abrir() {
  $('de-novo').hidden = true;
  try {
    const { conta, reunioes } = await pedir('/envios');
    $('conta-email').textContent = conta;
    $('sair').hidden = false;
    $('sobre').textContent = reunioes.length ? 'Reuniões que você compartilhou. Desligar apaga o vídeo e a transcrição daqui; a gravação continua no seu computador.' : 'Você não tem nenhuma reunião compartilhada.';
    $('lista').hidden = !reunioes.length;
    $('lista').replaceChildren(...reunioes.map(linha));
    $('recado').hidden = true;
    $('meus-links').hidden = false;
  } catch (e) {
    const semConta = e.status === 401;
    $('entrar').hidden = !semConta;
    $('de-novo').hidden = semConta;
    $('recado-texto').textContent = semConta ? 'Entre para ver as reuniões que você compartilhou.' : `Não abriu. ${comoFrase(e)}`;
  }
}

$('sair').addEventListener('click', async () => {
  await sair();
  location.reload();
});
$('de-novo').addEventListener('click', abrir);
ligarFormulario($('entrar'), abrir);
abrir();
