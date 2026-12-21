import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { verificarPacote } from '../lib/atualizacao.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publica = publicKey.export({ format: 'jwk' }).x;
const hash = 'a'.repeat(64);

function pacote(dados, chave = privateKey) {
  const texto = JSON.stringify(dados);
  return { dados: texto, assinatura: sign(null, Buffer.from(texto), chave).toString('base64url') };
}

const valido = {
  versao: '1.0.1',
  base: 'https://exemplo.com/versoes/1.0.1/',
  arquivos: [
    { caminho: 'manifest.json', sha256: hash },
    { caminho: 'lib/comum.js', sha256: hash },
  ],
};

test('aceita versão assinada pela iBPO', async () => {
  const v = await verificarPacote(pacote(valido), publica);
  assert.equal(v.versao, '1.0.1');
});

test('recusa assinatura de outra chave ou dados alterados', async () => {
  const outra = generateKeyPairSync('ed25519').privateKey;
  await assert.rejects(verificarPacote(pacote(valido, outra), publica), /assinatura/i);
  const p = pacote(valido);
  p.dados = p.dados.replace('1.0.1', '9.9.9');
  await assert.rejects(verificarPacote(p, publica), /assinatura/i);
});

test('recusa caminho que sai da pasta, base sem https e versão sem manifest', async () => {
  await assert.rejects(verificarPacote(pacote({ ...valido, arquivos: [...valido.arquivos, { caminho: '../x.js', sha256: hash }] }), publica), /inválido/);
  await assert.rejects(verificarPacote(pacote({ ...valido, base: 'http://exemplo.com/' }), publica), /incompleta/);
  await assert.rejects(verificarPacote(pacote({ ...valido, arquivos: [{ caminho: 'lib/comum.js', sha256: hash }] }), publica), /manifest/);
});
