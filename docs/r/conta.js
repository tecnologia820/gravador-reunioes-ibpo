/*
 * O que as duas páginas (a reunião e "Meus links") têm em comum: falar com o servidor e a conta.
 * O servidor é o projeto do Supabase da iBPO (pasta reunioes-ibpo-nuvem).
 */
export const SERVIDOR = 'https://obfoufqityflqtevtftz.supabase.co/functions/v1/api';
// Perto do banco e dos vídeos: sem isto o Supabase roda perto de quem abre, e cada consulta atravessa o mundo.
const REGIAO = 'forceFunctionRegion=us-west-2';
const SESSAO = 'reunioes-ibpo-sessao';

const guardada = () => localStorage.getItem(SESSAO) || '';
export const endereco = (caminho, mais = '') => `${SERVIDOR}${caminho}?${REGIAO}${mais}`;

export async function pedir(caminho, { method = 'GET', corpo } = {}) {
  const headers = {};
  if (guardada()) headers.Authorization = `Bearer ${guardada()}`;
  if (corpo) headers['Content-Type'] = 'application/json';
  const r = await fetch(endereco(caminho), { method, headers, body: corpo && JSON.stringify(corpo), cache: 'no-store' });
  const dados = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(dados.erro || 'o servidor não respondeu'), { status: r.status });
  return dados;
}

export async function sair() {
  await pedir('/sair', { method: 'POST' }).catch(() => {});
  localStorage.removeItem(SESSAO);
}

export const comoFrase = (erro) => (erro.status ? `${erro.message[0].toUpperCase()}${erro.message.slice(1)}.` : 'Confira a internet e tente de novo.');

const VER = 'M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm0-8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z';
const NAO_VER = 'M12 7c2.76 0 5 2.24 5 5 0 .65-.13 1.26-.36 1.83l2.92 2.92c1.51-1.26 2.7-2.89 3.43-4.75-1.73-4.39-6-7.5-11-7.5-1.4 0-2.74.25-3.98.7l2.16 2.16C10.74 7.13 11.35 7 12 7zM2 4.27l2.28 2.28.46.46C3.08 8.3 1.78 10.02 1 12c1.73 4.39 6 7.5 11 7.5 1.55 0 3.03-.3 4.38-.84l.42.42L19.73 22 21 20.73 3.27 3zM7.53 9.8l1.55 1.55c-.05.21-.08.43-.08.65 0 1.66 1.34 3 3 3 .22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53-2.76 0-5-2.24-5-5 0-.79.2-1.53.53-2.2zm4.31-.78 3.15 3.15.02-.16c0-1.66-1.34-3-3-3z';

/** Põe no campo da senha o olho que mostra e esconde o que foi digitado. */
function porOlho(senha) {
  const olho = document.createElement('button');
  olho.type = 'button';
  olho.className = 'olho';
  const desenho = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  desenho.setAttribute('viewBox', '0 0 24 24');
  desenho.setAttribute('aria-hidden', 'true');
  const traco = desenho.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
  olho.append(desenho);
  const mostrar = (sim) => {
    const { selectionStart, selectionEnd } = senha;
    senha.type = sim ? 'text' : 'password';
    senha.setSelectionRange(selectionStart, selectionEnd);
    olho.title = sim ? 'Esconder a senha' : 'Mostrar a senha';
    olho.setAttribute('aria-label', olho.title);
    traco.setAttribute('d', sim ? NAO_VER : VER);
  };
  // Sem o preventDefault, o clique tiraria o cursor de dentro do campo.
  olho.addEventListener('mousedown', (e) => e.preventDefault());
  olho.addEventListener('click', () => mostrar(senha.type === 'password'));
  const caixa = document.createElement('span');
  caixa.className = 'com-olho';
  senha.replaceWith(caixa);
  caixa.append(senha, olho);
  senha.setAttribute('aria-label', 'Senha');
  senha.spellcheck = false;
  senha.autocapitalize = 'none';
  return mostrar;
}

/** Liga o formulário de entrar e criar conta que está na página. */
export function ligarFormulario(form, aoEntrar) {
  const campos = form.elements;
  const mostrarSenha = porOlho(campos.senha);
  const modo = (nova) => {
    form.dataset.nova = nova ? '1' : '';
    for (const e of form.querySelectorAll('.so-na-nova')) e.hidden = !nova;
    campos.nome.required = campos.codigo.required = nova;
    campos.senha.autocomplete = nova ? 'new-password' : 'current-password';
    campos.senha.minLength = nova ? 8 : 1;
    mostrarSenha(false);
    campos.enviar.textContent = nova ? 'Criar conta' : 'Entrar';
    campos.trocar.textContent = nova ? 'Já tenho conta' : 'Primeira vez aqui? Criar conta';
    form.querySelector('.erro').textContent = '';
  };
  campos.trocar.addEventListener('click', () => modo(!form.dataset.nova));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    campos.enviar.disabled = true;
    form.querySelector('.erro').textContent = '';
    try {
      const { nome, email, senha, codigo } = Object.fromEntries(new FormData(form));
      const r = await pedir(form.dataset.nova ? '/contas' : '/entrar', { method: 'POST', corpo: form.dataset.nova ? { nome, email, senha, codigo } : { email, senha } });
      localStorage.setItem(SESSAO, r.sessao);
      form.reset();
      modo(false);
      form.hidden = true;
      await aoEntrar();
    } catch (erro) {
      form.querySelector('.erro').textContent = comoFrase(erro);
    }
    campos.enviar.disabled = false;
  });
  modo(false);
}
