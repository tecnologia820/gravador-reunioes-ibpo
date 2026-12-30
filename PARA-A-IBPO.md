# Gravador de Reuniões iBPO: notas para quem mantém

Esta página não vai no pacote para os vendedores (o pacote leva `COMO-INSTALAR.md`).

## Como funciona

- `content/meet.js` roda no meet.google.com: põe o botão (Shadow DOM), grava a guia com `getDisplayMedia` (preferCurrentTab) misturando o microfone, e lê as **legendas do Meet** para a transcrição. Um botão injetado na página não conta como "invocar a extensão", por isso o Chrome pede a confirmação "Compartilhar esta guia".
- **A transcrição começa sozinha** (desde a 1.0.17, `config.transcreverSozinho`): ao entrar na chamada, o vigia chama `comecarTranscricao` e a reunião nasce com `modo: 'texto'`, só quando alguém fala (entrar e sair não deixa nada na lista). O vídeo não tem como começar sem o clique da pessoa (`getDisplayMedia`). Se ela clica em Gravar, o vídeo entra na mesma reunião: `videoDesdeMs` é quanto tempo depois do começo da transcrição, e os tempos das falas continuam contando do começo. Quem precisa do tempo do vídeo usa `C.duracaoDoVideo` e `C.falasNoTempoDoVideo` (a tela, o link compartilhado, a transcrição pelo áudio e o cabeçalho do WebM). Recarregar a página ou cair e voltar em até 15 min continua a mesma reunião (`C.podeContinuar`). "Não transcrever" vale 6 h para aquela sala e não manda nada para a nuvem.
- Os pedaços do vídeo (a cada 4 s) e as falas vão por uma porta para `background.js`, que grava no IndexedDB (`lib/db.js`). Se a aba fechar, o que já chegou fica salvo.
- Ao terminar, `lib/webm.js` grava a duração no cabeçalho do WebM (o MediaRecorder não grava) e as cópias vão para Downloads › Reuniões iBPO.
- As cópias (transcrição, vídeo leve, vídeo completo) são uma fila, um arquivo por vez, com a situação gravada em `reuniao.copias` (regras em `lib/copias.js`, execução em `background.js`). Até a 1.0.6, o documento invisível que monta o vídeo era fechado quando a transcrição terminava de baixar: em computador lento a montagem era cortada e o vídeo nunca chegava. O vídeo completo não sai do gravador enquanto a cópia dele não terminar.
- `reunioes.html/js` é a tela "Minhas reuniões". `lib/comum.js` tem a lógica pura (mesclar legendas, nomes, formatos) e é testado.
- `lib/transcricao-audio.js` (desde a 1.0.6) é a transcrição pelo áudio: tira o Opus da gravação sem recodificar, manda trechos de 14 min (o `gemini-transcribe-1` só separa quem fala em até 15 min) com 90 s em comum, usados para casar as vozes entre trechos, e dá nome às vozes pelas legendas do mesmo momento. Pedido com `store: false`. A chave é de cada pessoa e fica em `ajustes` no IndexedDB, fora do `config` que o script do Meet lê.
- Transcrição e resumo sozinhos: ao terminar a reunião, quem tem a chave entra na fila `reuniao.automatico` (regras em `lib/automatico.js`, trabalho no `offscreen.js`, porque o Chrome encerra o service worker antes de o Gemini terminar). Falha passageira tenta de novo em 2 min, 30 min e 6 h e para; chave recusada para na hora. A cópia da transcrição em Downloads espera a primeira tentativa. O resumo (`lib/resumo.js`) usa o `gemini-3.8-flash` e cai no `gemini-3.5-flash-lite`.
- Baixar vídeo mostra as qualidades que existem de verdade, medidas no próprio arquivo: a gravação é de até 720p e a versão leve, 540p. Não há 1080p porque a gravação dobraria de tamanho e pesaria nos notebooks antigos.
- Compartilhar por link: `lib/nuvem.js` fala com o servidor da pasta `..\reunioes-ibpo-nuvem` (função `api` do projeto IBPO - Reuniões, no Supabase; fora deste repositório, que é público). A página que o link abre mora no CRM (`public/reuniao.html` e `public/reunioes/`); `docs/r/` só leva os links antigos para lá. Com `SERVIDOR` vazio, o botão e a aba Links não aparecem.
- Transcrição na nuvem (desde a 1.0.13): ao terminar, a reunião entra na fila `reuniao.nuvem` (regras em `lib/na-nuvem.js`, envio no `background.js`) e a transcrição e o resumo vão sozinhos em 5 minutos, sem o vídeo, para `/guardadas`. Fica separada dos links: criar ou desligar um link não mexe nela. "Não enviar" vale a qualquer momento; se algo já foi ou pode ter ido, a mesma fila apaga do servidor e insiste até conseguir, mesmo que a reunião já tenha sido apagada do computador. Cada pedido leva `escolha`, a hora da última decisão da pessoa: o servidor recusa um envio mais antigo que um "não enviar". Reunião sem o campo `nuvem` (começada numa versão anterior ou importada) só vai se a pessoa pedir.
- Reunião de um lead do CRM (desde a 1.0.14): a sala do Meet vai junto com a transcrição (`salaParaMandar`), e o CRM acha a reunião pelo link do compromisso. O nome do lead vem de `/leads` (`leadsDasReunioes` em `lib/nuvem.js`) e fica anotado em `reuniao.lead`. A página `crm.ibpo.com.br/gravador` conversa com o `background.js` (mensagens `situacao` e `entrar`). A guardada antes da 1.0.14 nunca leva a sala: foi prometido que só a pessoa e a Matriz veriam.
- Conta que se conecta sozinha (desde a 1.0.15): o CRM, aberto no mesmo Chrome, pergunta `situacao` e, se vier `podeSozinho` (ninguém entrou nem saiu de propósito), pede a sessão ao servidor e manda `entrar` com `automatico: true`. Nesse caso, o que já estava gravado fica só no computador (`segurarAsDeAntes` em `lib/na-nuvem.js`), porque ninguém avisou a pessoa quando ela gravou; sessão vencida que volta para a mesma conta segue de onde parou. Sem conta, o cartão no Meet convida uma vez por dia.
- Login único: só o endereço do CRM fala com o gravador (`externally_connectable` no `manifest.json`), e só as páginas das reuniões podem pedir uma sessão. Elas recebem uma própria, que acaba junto com a dele (`emprestarSessao` em `lib/nuvem.js`).
- O `key` do `manifest.json` deixa o ID da extensão fixo (`bpdgdminipjfbidobbhondknoococgoa`) em qualquer pasta: é isso que mantém as reuniões quando a pasta é atualizada.
- O aviso no topo do Meet (desde a 1.0.16; `atualizarAviso` em `content/meet.js`) roda a cada segundo; o que ele diz em cada situação está em `avisoDaReuniao`, em `lib/comum.js`, pura e testada. Situação nova muda a `chave`, e é isso que reabre um aviso recolhido. Só diz "sendo gravada" se chegou pedaço novo do vídeo nos últimos 30 s.

## Pontos frágeis

- **Legendas do Meet.** A leitura depende do HTML do Meet (`regiaoDeLegendas` e `blocosDaLegenda` em `content/meet.js`). Se o Google mudar, o botão de legendas do gravador fica amarelo ("sem leitura"); clicar nele copia um diagnóstico do HTML (sem o texto falado) para ajustar os seletores.
- Sair da chamada é detectado pelo sumiço do botão "Sair da chamada" (`botaoDeSair`).

## Chaves (pasta `..\gravador-reunioes-ibpo-chaves`, fora daqui)

- `chave-de-atualizacao.pem`: assina as versões. **Não pode vazar nem se perder**: com ela alguém publicaria uma "atualização" que todos instalariam; sem ela, não dá mais para atualizar pela tela (só mandando a pasta nova).
- `chave-da-extensao.pem`: só seria usada para publicar na Chrome Web Store com o mesmo ID.
- `publicas.json`: as partes públicas (já estão no código).

## Comandos

```powershell
node --test testes/
```

```powershell
node ferramentas/empacotar.mjs
```

O segundo gera `..\gravador-reunioes-ibpo-<versão>.zip` para mandar aos vendedores (sem testes, ferramentas nem este arquivo).

## Publicar uma atualização

As versões ficam no repositório público [tecnologia820/gravador-reunioes-ibpo](https://github.com/tecnologia820/gravador-reunioes-ibpo), pasta `versoes/`. A extensão lê `versoes/versao.json` da `main` pelo raw do GitHub (`ENDERECO_DAS_VERSOES` em `lib/atualizacao.js`). A 1.0.1 foi a primeira com esse endereço: quem tem a 1.0.0 precisa instalar a 1.0.1 pelo zip uma vez.

1. Suba o `version` do `manifest.json` (ex.: 1.0.1 → 1.0.2).
2. Rode os testes e depois:

```powershell
node ferramentas/publicar-versao.mjs --notas "O que mudou, em uma frase para o vendedor"
```

3. Faça commit de tudo (código e a pasta `versoes/`) e `git push` na `main`. Em até uns 5 minutos (cache do GitHub) o `versao.json` novo está no ar.
4. Ponha o zip novo na página de download (para quem ainda vai instalar):

```powershell
node ferramentas/empacotar.mjs --github
```

O gravador confere a cada 6 horas (e 1 minuto depois de o Chrome abrir); quando acha versão nova (e não está gravando), abre a aba de atualizar uma vez por versão.

- O `.gitattributes` (`* -text`) impede o Git de trocar fim de linha: o `versao.json` assina o SHA-256 de cada arquivo, e um byte diferente faz a extensão recusar a versão. Não o apague.
- Não reescreva uma versão já publicada: suba o número. Não apague as pastas antigas de `versoes/`.
- O repositório tem de continuar **público** (o raw do GitHub não serve repositório privado sem login). Não há nada secreto no código; a chave privada fica só em `..\gravador-reunioes-ibpo-chaves`.

## Página de download

**https://tecnologia820.github.io/gravador-reunioes-ibpo/** é o link para mandar à equipe. É o GitHub Pages da pasta `docs/` da `main` (página estática: `index.html`, `estilo.css`, `pagina.js`), que sobe sozinho a cada push.

- O botão "Baixar" aponta para `releases/latest/download/gravador-reunioes-ibpo.zip`: sempre o zip da versão mais nova. `empacotar.mjs --github` cria a Release `v<versão>` com esse nome fixo de arquivo (ou troca o zip de uma Release que já existe).
- A versão e o tamanho do lado do botão vêm da API do GitHub; se ela falhar, aparece "Versão mais recente" e o download funciona do mesmo jeito.
- Aberta no Edge, a página troca sozinha os nomes (`edge://extensions`, "Modo de desenvolvedor", "Carregar sem pacote").
- `docs/` fica fora do zip e das versões da atualização automática.
