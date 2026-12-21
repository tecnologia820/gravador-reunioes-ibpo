import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { API_DAS_VERSOES, ENDERECO_DAS_VERSOES, lerPacotePublicado, verificarPacote } from '../lib/atualizacao.js';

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

test('lê a versão pela API do GitHub e só usa o raw se a API falhar', async () => {
  const pedidos = [];
  const resposta = (ok, corpo) => ({ ok, status: ok ? 200 : 403, json: async () => corpo });
  const pelaApi = await lerPacotePublicado(async (url, opcoes) => {
    pedidos.push({ url, accept: opcoes.headers?.Accept });
    return resposta(true, { dados: 'api', assinatura: 'x' });
  });
  assert.equal(pelaApi.dados, 'api');
  assert.equal(pedidos.length, 1);
  assert.equal(pedidos[0].url, API_DAS_VERSOES);
  assert.equal(pedidos[0].accept, 'application/vnd.github.raw');

  pedidos.length = 0;
  const pelaReserva = await lerPacotePublicado(async (url) => {
    pedidos.push(url);
    return url === API_DAS_VERSOES ? resposta(false) : resposta(true, { dados: 'raw', assinatura: 'x' });
  });
  assert.equal(pelaReserva.dados, 'raw');
  assert.equal(pedidos.length, 2);
  assert.ok(pedidos[1].startsWith(`${ENDERECO_DAS_VERSOES}?t=`));

  await assert.rejects(
    lerPacotePublicado(async () => {
      throw new TypeError('sem rede');
    }),
    /sem rede/,
  );
});
