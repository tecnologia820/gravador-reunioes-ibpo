// Página de download do Gravador de Reuniões iBPO (GitHub Pages).
(function () {
  const $ = (s) => document.querySelector(s);
  const ehEdge = /\bEdg\//.test(navigator.userAgent);

  // No Edge, os nomes e o endereço da página de extensões são outros.
  if (ehEdge) {
    document.querySelectorAll('[data-navegador]').forEach((el) => (el.textContent = el.textContent.replace(/(Google )?Chrome/, 'Edge')));
    document.querySelectorAll('[data-modo]').forEach((el) => (el.textContent = 'Modo de desenvolvedor'));
    document.querySelectorAll('[data-lado]').forEach((el) => (el.textContent = 'à esquerda'));
    document.querySelectorAll('[data-carregar]').forEach((el) => (el.textContent = 'Carregar sem pacote'));
    $('#endereco').textContent = 'edge://extensions';
    const selo = $('.selo');
    if (selo) selo.textContent = 'Extensão para Microsoft Edge e Google Chrome';
  }

  let temporizador;
  function avisar(texto) {
    const aviso = $('#aviso');
    aviso.textContent = texto;
    aviso.hidden = false;
    clearTimeout(temporizador);
    temporizador = setTimeout(() => (aviso.hidden = true), 4000);
  }

  $('#copiar').addEventListener('click', async () => {
    const texto = $('#endereco').textContent;
    try {
      await navigator.clipboard.writeText(texto);
    } catch {
      const area = document.createElement('textarea');
      area.value = texto;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    $('#copiar').textContent = 'Copiado';
    setTimeout(() => ($('#copiar').textContent = 'Copiar'), 2500);
  });

  // Depois de baixar, leva a pessoa ao passo a passo.
  $('#baixar').addEventListener('click', () => {
    setTimeout(() => {
      avisar('Download começou. Agora siga os passos abaixo.');
      const primeiro = document.querySelector('.passos li');
      primeiro.classList.add('destaque');
      document.getElementById('instalar').scrollIntoView();
      setTimeout(() => primeiro.classList.remove('destaque'), 6000);
    }, 300);
  });

  // Versão e tamanho do zip mais novo (a última versão publicada no GitHub).
  fetch('https://api.github.com/repos/tecnologia820/gravador-reunioes-ibpo/releases/latest', {
    headers: { Accept: 'application/vnd.github+json' },
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((lancamento) => {
      if (!lancamento) return;
      const zip = (lancamento.assets || []).find((a) => a.name === 'gravador-reunioes-ibpo.zip');
      const versao = String(lancamento.tag_name || '').replace(/^v/, '');
      const partes = [];
      if (versao) partes.push(`Versão ${versao}`);
      if (zip) partes.push(`${Math.max(1, Math.round(zip.size / 1024))} KB`);
      if (partes.length) $('#versao').textContent = partes.join(' · ');
    })
    .catch(() => {});
})();
