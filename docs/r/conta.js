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

/** Liga o formulário de entrar e criar conta que está na página. */
export function ligarFormulario(form, aoEntrar) {
  const campos = form.elements;
  const modo = (nova) => {
    form.dataset.nova = nova ? '1' : '';
    for (const e of form.querySelectorAll('.so-na-nova')) e.hidden = !nova;
    campos.nome.required = campos.codigo.required = nova;
    campos.senha.autocomplete = nova ? 'new-password' : 'current-password';
    campos.senha.minLength = nova ? 8 : 1;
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
