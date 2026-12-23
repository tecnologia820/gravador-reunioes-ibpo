/*
 * Banco local da extensão (IndexedDB, neste computador).
 *  - reunioes: um registro por gravação (título, datas, situação, tamanho…)
 *  - pedacos:  o arquivo em pedaços de poucos segundos, gravados durante a
 *              reunião — se o Chrome fechar no meio, o que já foi gravado fica.
 *  - pedacosLeves: a versão leve do mesmo vídeo (540p, 3 quadros/s, ~25 MB por
 *              hora), gravada junto; depois de 3 dias fica só ela (desde a 1.0.4).
 *  - falas:    a transcrição, uma linha por fala.
 * Com a permissão "unlimitedStorage" o Chrome não apaga isso para liberar espaço.
 */

const NOME = 'gravador-reunioes-ibpo';
const VERSAO = 2;
const CHAVE_DAS_LEGENDAS = 'falas-das-legendas:';
const CHAVE_DOS_TRECHOS = 'trechos-do-audio:';
const CHAVE_DAS_APAGADAS = 'apagada-falta-tirar-da-nuvem:';
let conexao = null;

export function abrir() {
  if (!conexao) {
    conexao = new Promise((ok, falhou) => {
      const pedido = indexedDB.open(NOME, VERSAO);
      pedido.onupgradeneeded = () => {
        const db = pedido.result;
        if (!db.objectStoreNames.contains('reunioes')) {
          db.createObjectStore('reunioes', { keyPath: 'id' }).createIndex('inicio', 'inicio');
        }
        if (!db.objectStoreNames.contains('pedacos')) db.createObjectStore('pedacos', { keyPath: ['reuniaoId', 'seq'] });
        if (!db.objectStoreNames.contains('pedacosLeves')) db.createObjectStore('pedacosLeves', { keyPath: ['reuniaoId', 'seq'] });
        if (!db.objectStoreNames.contains('falas')) db.createObjectStore('falas', { keyPath: ['reuniaoId', 'id'] });
        if (!db.objectStoreNames.contains('ajustes')) db.createObjectStore('ajustes');
      };
      pedido.onsuccess = () => {
        const db = pedido.result;
        db.onversionchange = () => {
          db.close();
          conexao = null;
        };
        ok(db);
      };
      pedido.onerror = () => {
        conexao = null;
        falhou(pedido.error);
      };
    });
  }
  return conexao;
}

function faixa(reuniaoId) {
  return IDBKeyRange.bound([reuniaoId, -Infinity], [reuniaoId, Infinity]);
}

// Roda `trabalho(lojas)` numa transação e resolve quando ela termina.
async function transacao(nomes, modo, trabalho) {
  const db = await abrir();
  return new Promise((ok, falhou) => {
    const t = db.transaction(nomes, modo);
    const lojas = Object.fromEntries(nomes.map((n) => [n, t.objectStore(n)]));
    let resultado;
    t.oncomplete = () => ok(resultado);
    t.onerror = () => falhou(t.error);
    t.onabort = () => falhou(t.error || new Error('Transação cancelada'));
    try {
      trabalho(lojas, (valor) => {
        resultado = valor;
      });
    } catch (e) {
      t.abort();
      falhou(e);
    }
  });
}

export function salvarReuniao(reuniao) {
  return transacao(['reunioes'], 'readwrite', ({ reunioes }) => reunioes.put(reuniao));
}

export function lerReuniao(id) {
  return transacao(['reunioes'], 'readonly', ({ reunioes }, devolver) => {
    reunioes.get(id).onsuccess = (e) => devolver(e.target.result || null);
  });
}

export function listarReunioes() {
  return transacao(['reunioes'], 'readonly', ({ reunioes }, devolver) => {
    reunioes.getAll().onsuccess = (e) => devolver((e.target.result || []).sort((a, b) => b.inicio - a.inicio));
  });
}

/** Lê, aplica `mudar(reuniao)` e grava, tudo na mesma transação. */
export function atualizarReuniao(id, mudar) {
  return transacao(['reunioes'], 'readwrite', ({ reunioes }, devolver) => {
    reunioes.get(id).onsuccess = (e) => {
      const atual = e.target.result;
      if (!atual) return devolver(null);
      const nova = mudar(atual) || atual;
      reunioes.put(nova);
      devolver(nova);
    };
  });
}

export function salvarPedaco(reuniaoId, seq, blob) {
  return transacao(['pedacos'], 'readwrite', ({ pedacos }) => pedacos.put({ reuniaoId, seq, blob, tamanho: blob.size }));
}

export function lerPedacos(reuniaoId) {
  return transacao(['pedacos'], 'readonly', ({ pedacos }, devolver) => {
    pedacos.getAll(faixa(reuniaoId)).onsuccess = (e) => devolver(e.target.result || []);
  });
}

/** O arquivo inteiro da reunião, montado dos pedaços (ou null sem pedaços). */
export async function arquivoDaReuniao(reuniaoId, tipo) {
  const pedacos = await lerPedacos(reuniaoId);
  if (!pedacos.length) return null;
  return new Blob(
    pedacos.map((p) => p.blob),
    { type: tipo || pedacos[0].blob.type || 'video/webm' },
  );
}

export function salvarPedacoLeve(reuniaoId, seq, blob) {
  return transacao(['pedacosLeves'], 'readwrite', ({ pedacosLeves }) => pedacosLeves.put({ reuniaoId, seq, blob, tamanho: blob.size }));
}

export function lerPedacosLeves(reuniaoId) {
  return transacao(['pedacosLeves'], 'readonly', ({ pedacosLeves }, devolver) => {
    pedacosLeves.getAll(faixa(reuniaoId)).onsuccess = (e) => devolver(e.target.result || []);
  });
}

/** O primeiro pedaço do vídeo (tem o cabeçalho do arquivo), sem ler o resto. */
export function primeiroPedaco(reuniaoId, { leve = false } = {}) {
  const nome = leve ? 'pedacosLeves' : 'pedacos';
  return transacao([nome], 'readonly', (lojas, devolver) => {
    lojas[nome].getAll(faixa(reuniaoId), 1).onsuccess = (e) => devolver(e.target.result?.[0]?.blob || null);
  });
}

/** A versão leve inteira (ou null se a reunião não tem). */
export async function arquivoLeve(reuniaoId, tipo) {
  const pedacos = await lerPedacosLeves(reuniaoId);
  if (!pedacos.length) return null;
  return new Blob(
    pedacos.map((p) => p.blob),
    { type: tipo || pedacos[0].blob.type || 'video/webm' },
  );
}

/** Tira o vídeo completo e deixa a versão leve no lugar (só se a reunião tem a leve). */
export function deixarSoALeve(id) {
  return transacao(['reunioes', 'pedacos'], 'readwrite', ({ reunioes, pedacos }, devolver) => {
    reunioes.get(id).onsuccess = (e) => {
      const r = e.target.result;
      if (!r || !r.tamanhoLeve || r.soLeve || r.semMidia) return devolver(r || null);
      pedacos.delete(faixa(id));
      const nova = { ...r, soLeve: true, completoApagadoEm: Date.now() };
      reunioes.put(nova);
      devolver(nova);
    };
  });
}

export function salvarFalas(reuniaoId, falas) {
  return transacao(['falas'], 'readwrite', ({ falas: loja }) => {
    for (const f of falas) loja.put({ ...f, reuniaoId });
  });
}

/**
 * Troca a transcrição inteira da reunião e grava `dados` no registro dela, tudo ou nada.
 * Com `guardarAntiga`, a de antes (a das legendas) fica guardada para poder voltar.
 */
export function trocarFalas(reuniaoId, falas, dados, { guardarAntiga = false } = {}) {
  return transacao(['reunioes', 'falas', 'ajustes'], 'readwrite', ({ reunioes, falas: loja, ajustes }, devolver) => {
    const trocar = () => {
      reunioes.get(reuniaoId).onsuccess = (e) => {
        const r = e.target.result;
        if (!r) return devolver(null); // apagada enquanto transcrevia
        loja.delete(faixa(reuniaoId));
        for (const f of falas) loja.put({ ...f, reuniaoId });
        const nova = { ...r, ...dados, totalFalas: falas.length };
        reunioes.put(nova);
        devolver(nova);
      };
    };
    if (!guardarAntiga) return trocar();
    loja.getAll(faixa(reuniaoId)).onsuccess = (e) => {
      if (e.target.result.length) ajustes.put(e.target.result, CHAVE_DAS_LEGENDAS + reuniaoId);
      trocar();
    };
  });
}

/** A transcrição das legendas guardada antes de transcrever pelo áudio (ou null). */
export function lerFalasDasLegendas(reuniaoId) {
  return lerAjuste(CHAVE_DAS_LEGENDAS + reuniaoId);
}

export function lerFalas(reuniaoId) {
  return transacao(['falas'], 'readonly', ({ falas }, devolver) => {
    falas.getAll(faixa(reuniaoId)).onsuccess = (e) =>
      devolver((e.target.result || []).filter((f) => String(f.texto || '').trim()).sort((a, b) => a.inicioMs - b.inicioMs || a.id - b.id));
  });
}

export function lerTodasAsFalas() {
  return transacao(['falas'], 'readonly', ({ falas }, devolver) => {
    falas.getAll().onsuccess = (e) => devolver(e.target.result || []);
  });
}

/** Trechos já transcritos (e pagos) de uma transcrição que ainda não terminou. null apaga. */
export function guardarTrechos(id, trechos) {
  return transacao(['reunioes', 'ajustes'], 'readwrite', ({ reunioes, ajustes }) => {
    reunioes.getKey(id).onsuccess = (e) => {
      if (trechos && e.target.result !== undefined) ajustes.put(trechos, CHAVE_DOS_TRECHOS + id);
      else ajustes.delete(CHAVE_DOS_TRECHOS + id);
    };
  });
}

export function lerTrechos(id) {
  return lerAjuste(CHAVE_DOS_TRECHOS + id);
}

/** Apaga tudo da reunião. O que `resto(reuniao)` devolver (ou null) fica anotado, na mesma transação. */
export function apagarReuniao(id, resto = () => null) {
  return transacao(['reunioes', 'pedacos', 'pedacosLeves', 'falas', 'ajustes'], 'readwrite', ({ reunioes, pedacos, pedacosLeves, falas, ajustes }) => {
    ajustes.delete(CHAVE_DAS_LEGENDAS + id);
    ajustes.delete(CHAVE_DOS_TRECHOS + id);
    reunioes.get(id).onsuccess = (e) => {
      const fica = e.target.result && resto(e.target.result);
      if (fica) ajustes.put(fica, CHAVE_DAS_APAGADAS + id);
      reunioes.delete(id);
    };
    pedacos.delete(faixa(id));
    pedacosLeves.delete(faixa(id));
    falas.delete(faixa(id));
  });
}

/** As apagadas daqui que ainda têm algo a tirar da nuvem. */
export function listarApagadas() {
  return transacao(['ajustes'], 'readonly', ({ ajustes }, devolver) => {
    ajustes.getAll(IDBKeyRange.bound(CHAVE_DAS_APAGADAS, `${CHAVE_DAS_APAGADAS}\uffff`)).onsuccess = (e) => devolver(e.target.result || []);
  });
}

/** Troca a anotação de uma apagada; null esquece. */
export const marcarApagada = (id, resto) => transacao(['ajustes'], 'readwrite', ({ ajustes }) => (resto ? ajustes.put(resto, CHAVE_DAS_APAGADAS + id) : ajustes.delete(CHAVE_DAS_APAGADAS + id)));

/** Tira o vídeo (completo e leve) da extensão e mantém a transcrição. */
export function apagarMidia(id) {
  return transacao(['reunioes', 'pedacos', 'pedacosLeves'], 'readwrite', ({ reunioes, pedacos, pedacosLeves }) => {
    pedacos.delete(faixa(id));
    pedacosLeves.delete(faixa(id));
    reunioes.get(id).onsuccess = (e) => {
      const r = e.target.result;
      if (r) reunioes.put({ ...r, semMidia: true, midiaApagadaEm: Date.now() });
    };
  });
}

export function lerAjuste(chave) {
  return transacao(['ajustes'], 'readonly', ({ ajustes }, devolver) => {
    ajustes.get(chave).onsuccess = (e) => devolver(e.target.result ?? null);
  });
}

export function salvarAjuste(chave, valor) {
  return transacao(['ajustes'], 'readwrite', ({ ajustes }) => ajustes.put(valor, chave));
}
