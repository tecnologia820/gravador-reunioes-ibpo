#!/usr/bin/env node
/*
 * Prepara uma versão nova do gravador para a atualização automática.
 *
 *   node ferramentas/publicar-versao.mjs --notas "O que mudou"
 *
 * 1. suba antes o "version" do manifest.json;
 * 2. este script copia os arquivos da extensão para versoes/<versão>/, calcula
 *    o SHA-256 de cada um e gera versoes/versao.json ASSINADO com a chave
 *    privada (por padrão ../gravador-reunioes-ibpo-chaves/chave-de-atualizacao.pem,
 *    que nunca vai junto com a extensão nem para o GitHub);
 * 3. faça commit e push da pasta versoes/ para a main do repositório: o
 *    versao.json fica no ENDERECO_DAS_VERSOES (lib/atualizacao.js) e os arquivos
 *    ao lado dele, em versoes/<versão>/.
 *
 * --base e --saida só são precisos para publicar em outro lugar.
 */
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function argumento(nome, padrao) {
  const i = process.argv.indexOf(`--${nome}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : padrao;
}

const manifest = JSON.parse(readFileSync(join(raiz, 'manifest.json'), 'utf8'));
const versao = manifest.version;

// Por padrão, os arquivos ficam ao lado do versao.json que a extensão lê.
const endereco = (readFileSync(join(raiz, 'lib', 'atualizacao.js'), 'utf8')
  .match(/ENDERECO_DAS_VERSOES\s*=\s*'([^']*)'/) || [])[1];
const base = argumento('base', endereco ? new URL(`${versao}/`, endereco).href : '');
const notas = argumento('notas', '');
const chave = resolve(argumento('chave', join(raiz, '..', 'gravador-reunioes-ibpo-chaves', 'chave-de-atualizacao.pem')));
const saida = resolve(argumento('saida', join(raiz, 'versoes')));

if (!base || !/^https:\/\//.test(base)) {
  console.error('Informe --base https://... (endereço onde os arquivos desta versão vão ficar).');
  process.exit(1);
}

// O que vai para a extensão (o resto — testes, ferramentas, documentos, versões publicadas — fica de fora).
const FORA = new Set(['testes', 'ferramentas', 'node_modules', 'versoes', 'docs']);
const EXTENSOES = /\.(json|js|html|css|png|svg|webp)$/i;

function listar(pasta) {
  const arquivos = [];
  for (const nome of readdirSync(pasta)) {
    const caminho = join(pasta, nome);
    if (FORA.has(nome) || nome.startsWith('.')) continue;
    if (statSync(caminho).isDirectory()) arquivos.push(...listar(caminho));
    else if (EXTENSOES.test(nome) && nome !== 'package.json') arquivos.push(caminho);
  }
  return arquivos;
}

const destino = join(saida, versao);
const arquivos = listar(raiz).map((caminho) => {
  const rel = relative(raiz, caminho).split(sep).join('/');
  const bytes = readFileSync(caminho);
  mkdirSync(dirname(join(destino, rel)), { recursive: true });
  copyFileSync(caminho, join(destino, rel));
  return { caminho: rel, sha256: createHash('sha256').update(bytes).digest('hex'), tamanho: bytes.length };
});

const dados = JSON.stringify({ versao, publicadaEm: new Date().toISOString(), notas, base, arquivos });
const assinatura = sign(null, Buffer.from(dados), createPrivateKey(readFileSync(chave))).toString('base64url');
writeFileSync(join(saida, 'versao.json'), JSON.stringify({ dados, assinatura }, null, 2));

console.log(`Versão ${versao}: ${arquivos.length} arquivos em ${destino}`);
console.log(`Assinado: ${join(saida, 'versao.json')}`);
console.log(`Endereço dos arquivos: ${base}`);
console.log('Agora: git add versoes && git commit && git push (a main do GitHub é o que a extensão lê).');
