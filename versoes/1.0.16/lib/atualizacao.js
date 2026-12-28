/*
 * Atualização da extensão instalada pelo "modo do desenvolvedor".
 *
 * O Chrome não atualiza sozinho uma extensão carregada de uma pasta. Então:
 *  1. a extensão confere de tempos em tempos o arquivo de versão publicado
 *     pela iBPO (ENDERECO_DAS_VERSOES);
 *  2. o arquivo só vale se estiver ASSINADO com a chave da iBPO (a pública
 *     está abaixo; a privada fica fora da extensão, com quem publica);
 *  3. a pessoa escolhe a pasta da extensão uma vez, a tela grava os arquivos
 *     novos (cada um conferido pelo SHA-256 assinado) e a extensão se recarrega.
 *
 * Enquanto ENDERECO_DAS_VERSOES estiver vazio, nada disso roda.
 */
import './comum.js';

const C = globalThis.GravadorComum;

// Repositório público da iBPO no GitHub (pasta versoes/, gerada por
// ferramentas/publicar-versao.mjs). O raw do GitHub já responde com CORS liberado.
export const ENDERECO_DAS_VERSOES = 'https://raw.githubusercontent.com/tecnologia820/gravador-reunioes-ibpo/main/versoes/versao.json';

// Chave pública Ed25519 (base64url) que confere a assinatura do versao.json.
export const CHAVE_PUBLICA = '0JcL_JcEOPFaDBxQqSWl3RYGoGfRS9SDOgCJPbijEbA';

export function atualizacaoConfigurada() {
  return /^https:\/\//.test(ENDERECO_DAS_VERSOES);
}

export function versaoInstalada() {
  return chrome.runtime.getManifest().version;
}

function deBase64Url(texto) {
  const b64 = String(texto).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(bytes) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...h].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Confere a assinatura e devolve a descrição da versão publicada. */
export async function verificarPacote(pacote, chavePublica = CHAVE_PUBLICA) {
  if (!pacote || typeof pacote.dados !== 'string' || typeof pacote.assinatura !== 'string') {
    throw new Error('Arquivo de versão em formato inesperado.');
  }
  const chave = await crypto.subtle.importKey('raw', deBase64Url(chavePublica), { name: 'Ed25519' }, false, ['verify']);
  const valida = await crypto.subtle.verify(
    { name: 'Ed25519' },
    chave,
    deBase64Url(pacote.assinatura),
    new TextEncoder().encode(pacote.dados),
  );
  if (!valida) throw new Error('A assinatura não confere: essa versão não foi publicada pela iBPO.');
  const v = JSON.parse(pacote.dados);
  if (!v || typeof v.versao !== 'string' || !Array.isArray(v.arquivos) || !/^https:\/\//.test(String(v.base || ''))) {
    throw new Error('Descrição da versão incompleta.');
  }
  for (const a of v.arquivos) {
    if (!C.caminhoSeguro(a.caminho) || !/^[0-9a-f]{64}$/.test(String(a.sha256))) {
      throw new Error(`Arquivo inválido na versão: ${a.caminho}`);
    }
  }
  if (!v.arquivos.some((a) => a.caminho === 'manifest.json')) throw new Error('A versão não traz o manifest.json.');
  return v;
}

// O raw do GitHub guarda a cópia COMPRIMIDA do arquivo em cache por bem mais que 5 minutos
// e ignora o "?t=" (21/12/2026: servia a 1.0.1 a quem pede gzip, como o navegador, mais de
// 10 min depois do push da 1.0.2). A API de conteúdo lê do próprio repositório (cache de
// 60 s): vale ela primeiro e o raw fica de reserva, porque a API sem login aceita 60
// consultas por hora por rede. Os arquivos de cada versão ficam no raw: a pasta da versão é
// nova a cada publicação, então nunca há cópia velha dela.
export const API_DAS_VERSOES = 'https://api.github.com/repos/tecnologia820/gravador-reunioes-ibpo/contents/versoes/versao.json?ref=main';

/** Lê o pacote publicado: pela API do GitHub e, se ela falhar, pelo endereço de reserva. */
export async function lerPacotePublicado(buscar = fetch) {
  if (API_DAS_VERSOES) {
    try {
      const r = await buscar(API_DAS_VERSOES, { cache: 'no-store', headers: { Accept: 'application/vnd.github.raw' } });
      if (r.ok) return await r.json();
    } catch {
      /* sem API: tenta o endereço de reserva */
    }
  }
  const sep = ENDERECO_DAS_VERSOES.includes('?') ? '&' : '?';
  const r = await buscar(`${ENDERECO_DAS_VERSOES}${sep}t=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Não consegui ler a versão publicada (HTTP ${r.status}).`);
  return r.json();
}

export async function buscarVersaoPublicada() {
  if (!atualizacaoConfigurada()) return null;
  return verificarPacote(await lerPacotePublicado());
}

export function eVersaoNova(versao) {
  return C.versaoMaior(versao?.versao, versaoInstalada());
}

/** Baixa os arquivos da versão e confere cada um. */
export async function baixarArquivos(versao, aoProgredir = () => {}) {
  const arquivos = new Map();
  let feitos = 0;
  for (const a of versao.arquivos) {
    const url = new URL(a.caminho.split('/').map(encodeURIComponent).join('/'), versao.base.endsWith('/') ? versao.base : `${versao.base}/`);
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`Falhou ao baixar ${a.caminho} (HTTP ${r.status}).`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    if ((await sha256Hex(bytes)) !== a.sha256) throw new Error(`O arquivo ${a.caminho} chegou diferente do publicado.`);
    arquivos.set(a.caminho, bytes);
    aoProgredir(++feitos, versao.arquivos.length, a.caminho);
  }
  return arquivos;
}

async function lerTexto(pasta, nome) {
  const arquivo = await (await pasta.getFileHandle(nome)).getFile();
  return arquivo.text();
}

/** A pasta escolhida é mesmo a desta extensão? (mesma chave no manifest) */
export async function conferirPasta(pasta) {
  let manifest;
  try {
    manifest = JSON.parse(await lerTexto(pasta, 'manifest.json'));
  } catch {
    return { ok: false, motivo: 'Essa pasta não tem o manifest.json da extensão. Escolha a pasta "gravador-reunioes-ibpo".' };
  }
  if (manifest.key !== chrome.runtime.getManifest().key) {
    return { ok: false, motivo: 'Essa pasta é de outra extensão. Escolha a pasta "gravador-reunioes-ibpo".' };
  }
  return { ok: true, versao: manifest.version };
}

async function gravarArquivo(pasta, caminho, bytes) {
  const partes = caminho.split('/');
  let dir = pasta;
  for (const parte of partes.slice(0, -1)) dir = await dir.getDirectoryHandle(parte, { create: true });
  const arquivo = await dir.getFileHandle(partes[partes.length - 1], { create: true });
  const escrita = await arquivo.createWritable();
  await escrita.write(bytes);
  await escrita.close();
}

/** Grava a versão nova na pasta. O manifest.json vai por último. */
export async function gravarNaPasta(pasta, arquivos, aoProgredir = () => {}) {
  const ordem = [...arquivos.keys()].sort((a, b) => (a === 'manifest.json') - (b === 'manifest.json'));
  let feitos = 0;
  for (const caminho of ordem) {
    await gravarArquivo(pasta, caminho, arquivos.get(caminho));
    aoProgredir(++feitos, ordem.length, caminho);
  }
}
