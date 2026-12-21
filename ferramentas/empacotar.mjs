#!/usr/bin/env node
/*
 * Gera ../gravador-reunioes-ibpo-<versão>.zip para mandar aos vendedores:
 * só os arquivos da extensão e o COMO-INSTALAR.md, dentro de uma pasta
 * gravador-reunioes-ibpo/ (o nome que o passo a passo usa).
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FORA = new Set(['testes', 'ferramentas', 'node_modules', '.git', 'versoes', 'docs', 'PARA-A-IBPO.md', 'README.md']);

const { version } = JSON.parse(readFileSync(join(raiz, 'manifest.json'), 'utf8'));
const destino = resolve(raiz, '..', `gravador-reunioes-ibpo-${version}.zip`);
const temp = mkdtempSync(join(tmpdir(), 'gravador-'));
const pasta = join(temp, 'gravador-reunioes-ibpo');

function copiar(de) {
  for (const nome of readdirSync(de)) {
    const caminho = join(de, nome);
    if (FORA.has(nome) || nome.startsWith('.') || nome.endsWith('.zip')) continue;
    if (statSync(caminho).isDirectory()) copiar(caminho);
    else {
      const alvo = join(pasta, relative(raiz, caminho));
      mkdirSync(dirname(alvo), { recursive: true });
      cpSync(caminho, alvo);
    }
  }
}

copiar(raiz);
if (existsSync(destino)) rmSync(destino);
// tar do Windows (bsdtar) gera zip com "/" nos caminhos, que abre certo também no Mac.
const tar = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'zip';
if (process.platform === 'win32') execFileSync(tar, ['-a', '-c', '-f', destino, '-C', temp, 'gravador-reunioes-ibpo']);
else execFileSync('zip', ['-r', '-q', destino, 'gravador-reunioes-ibpo'], { cwd: temp });
rmSync(temp, { recursive: true, force: true });
console.log(`Pacote: ${destino}`);

// --github: põe o zip na página de download (GitHub Releases, sempre com o mesmo
// nome de arquivo, para o botão "Baixar" da página apontar sempre para o mais novo).
if (process.argv.includes('--github')) {
  const REPO = 'tecnologia820/gravador-reunioes-ibpo';
  const tag = `v${version}`;
  const pastaDoLancamento = mkdtempSync(join(tmpdir(), 'gravador-lancamento-'));
  const arquivo = join(pastaDoLancamento, 'gravador-reunioes-ibpo.zip');
  cpSync(destino, arquivo);
  let notas = '';
  try {
    notas = JSON.parse(JSON.parse(readFileSync(join(raiz, 'versoes', 'versao.json'), 'utf8')).dados).notas || '';
  } catch {
    /* sem versão assinada ainda */
  }
  const gh = (args) => execFileSync('gh', args, { stdio: 'inherit' });
  let existe = true;
  try {
    execFileSync('gh', ['release', 'view', tag, '--repo', REPO], { stdio: 'ignore' });
  } catch {
    existe = false;
  }
  if (existe) gh(['release', 'upload', tag, arquivo, '--repo', REPO, '--clobber']);
  else gh(['release', 'create', tag, arquivo, '--repo', REPO, '--title', `Gravador ${version}`, '--notes', notas || `Versão ${version}.`, '--latest']);
  rmSync(pastaDoLancamento, { recursive: true, force: true });
  console.log(`No ar: https://github.com/${REPO}/releases/latest/download/gravador-reunioes-ibpo.zip`);
}
