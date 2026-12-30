# Gravador de Reuniões iBPO

Grava as reuniões do Google Meet (vídeo e áudio) e transcreve o que foi dito, com o nome de quem falou e o minuto. O vídeo fica **no seu computador**. Com a sua conta da iBPO aberta, a transcrição e o resumo também vão para a nuvem da iBPO (veja abaixo). Se você colocar a sua chave do Gemini nos Ajustes (opcional), o áudio das reuniões vai para o Google, que transcreve e resume.

## Instalar (uma vez só, 2 minutos)

1. **Extraia a pasta.** Clique com o botão direito no arquivo `gravador-reunioes-ibpo-….zip` › **Extrair tudo…** e escolha a pasta **Documentos**. Vai ficar `Documentos\gravador-reunioes-ibpo`.
   - Não apague nem mude essa pasta de lugar depois: o Chrome usa ela.
2. No Chrome, digite na barra de endereço: `chrome://extensions` e aperte Enter.
3. Ligue o **Modo do desenvolvedor** (chave no canto de cima, à direita).
4. Clique em **Carregar sem compactação** e escolha a pasta `gravador-reunioes-ibpo` (a que tem o arquivo `manifest.json` dentro).
5. Fixe o ícone: clique na peça de quebra-cabeça ao lado da barra de endereço e no alfinete do **Gravador de Reuniões iBPO**.

Pronto. Abre uma página de boas-vindas. Se você já estava com o Meet aberto, recarregue a página dele (F5).

> No **Microsoft Edge** é igual: `edge://extensions`, ligue **Modo de desenvolvedor** (à esquerda) e clique em **Carregar sem pacote**.
>
> Se o Chrome perguntar se quer desativar extensões do modo desenvolvedor, feche o aviso (X). Não desative.

## Conectar a sua conta

Usa o **CRM**? Não precisa criar conta nem senha: com a extensão instalada, abra o CRM no mesmo Chrome, já logado. Ela se conecta sozinha, e um aviso conta o que passa a acontecer.

- Entrou numa reunião antes disso? O aviso no alto da tela oferece **Conectar** ali mesmo.
- Não conectou? Veja o motivo em https://crm.ibpo.com.br/gravador e use o botão **Conectar**.
- Já tinha conta com senha? Nada muda: continue com ela.
- As reuniões gravadas antes de a conta se conectar sozinha ficam só no seu computador. Para mandar uma, abra a reunião e clique em **Enviar para a nuvem**.
- Saiu da conta, em **Trocar de conta**? A extensão respeita, e não conecta de novo sozinha.

## Gravar uma reunião

1. Entre na reunião do Meet. A **transcrição começa sozinha**: o gravador liga as legendas do Meet e guarda o que cada um fala. No alto da tela, no centro, um aviso amarelo diz que está transcrevendo, mas que o **vídeo não está sendo gravado**.
2. Para ter também o vídeo, clique em **Gravar agora** (ou em **Gravar**, no botão da iBPO, no canto de baixo à esquerda; ele dá para arrastar pela logo).
3. O Chrome pergunta se pode compartilhar a guia. Deixe ligado **Compartilhar áudio da guia** e clique em **Compartilhar**.
4. Deixe as legendas ligadas até o fim: a transcrição sai delas.
5. Para terminar, é só **sair da reunião** (ou clicar em **Parar**). Tudo é salvo sozinho.

Esqueceu de gravar? O que foi falado está guardado do mesmo jeito, só sem o vídeo. Clicou em Gravar no meio? O vídeo entra na mesma reunião, a partir daquele momento, e a transcrição vai desde o começo.

**Não quer transcrever uma reunião** (uma conversa pessoal, por exemplo)? No aviso do alto, clique em **Não transcrever**. O que já tinha sido escrito fica só no seu computador, e o balão tem o botão para apagar. Para que nenhuma reunião comece sozinha, desligue **Começar a transcrição sozinha** nos **Ajustes** (a engrenagem, em Minhas reuniões).

O aviso do alto diz como estão o vídeo, a transcrição, as legendas, o seu microfone e o lead:

- **Vermelho:** nada está sendo guardado. O botão para resolver está no próprio aviso. Se for de propósito, clique em **Não vou gravar**: ele encolhe para uma linha.
- **Amarelo:** está só transcrevendo, sem vídeo (se for o que você quer, clique em **Só a transcrição**), ou está gravando, mas falta alguma coisa, como ligar as legendas. O botão para resolver está no próprio aviso.
- **Escuro:** tudo certo. Em 10 segundos ele encolhe para uma linha, e volta a crescer se algo parar.

Os outros participantes não veem o aviso, a não ser que você compartilhe a sua tela inteira ou esta guia. Ele aparece no vídeo gravado.

Enquanto grava, o botão mostra o tempo, e o ícone de legenda fica verde enquanto a transcrição corre (passe o mouse para ver quantas falas já foram). Ao começar, o balão do gravador tem o botão **Avisar no chat**, que escreve no chat do Meet que a reunião está sendo gravada. Enquanto só transcreve, o mesmo botão fica no aviso do alto. Avise os participantes: é uma questão de transparência e de LGPD.

> Não clique em "Parar de compartilhar" na faixa do Chrome: isso encerra a gravação.

## Ver as reuniões

Clique no ícone da iBPO na barra do Chrome. Em **Minhas reuniões** você tem:

- todas as gravações, por dia, com a busca no alto (título, pessoa ou qualquer coisa dita) e filtros por período (hoje, 7 dias, este mês, mês passado ou entre datas) e por pessoa;
- o nome da reunião vem do evento do Google Agenda; sem evento, ela leva o nome de quem estava ("Reunião com Ana Souza"). Clique no título para trocar;
- o vídeo com a transcrição ao lado: clique numa fala para ir àquele momento;
- **Baixar vídeo**: escolha a qualidade, 720p (original, enquanto ela estiver guardada) ou 540p (leve, cerca de 20 vezes menor);
- **Copiar transcrição**: copia tudo o que foi dito, com nomes e minutos;
- o **resumo** da reunião (contexto, dores, o que foi combinado, próximos passos e pontos de atenção), feito sozinho para quem tem a chave do Gemini. Sem a chave, o botão **Copiar para resumir na I.A.** copia a transcrição com o pedido de resumo: cole no ChatGPT, Claude ou Gemini.

Além disso, ao terminar cada reunião uma cópia vai sozinha para **Downloads › Reuniões iBPO** (vídeos `.webm`, que abrem no próprio Chrome ou no VLC, e transcrição `.txt`):

- a transcrição e o **vídeo leve** ficam prontos em segundos;
- o **vídeo completo** vai depois, em segundo plano. Se o navegador fechar ou o computador travar no meio, a cópia recomeça sozinha quando ele abrir. A tela da reunião mostra o andamento;
- **notebook mais antigo ou lento:** em Ajustes (engrenagem), desligue **Salvar também o vídeo completo**. O leve tem o mesmo áudio e é cerca de 20 vezes menor.

Dá para desligar as cópias nos Ajustes.

## Reunião de um lead do CRM

Vale para quem atende leads, com a conta conectada pelo CRM.

- Entre na reunião **pelo link do compromisso** e clique em **Gravar**. O nome do lead aparece ao lado do botão.
- Ao terminar, o resumo e a transcrição vão sozinhos para a ficha do lead, em **Reuniões gravadas**.
- Conversou num link avulso? Registre o compromisso no CRM com aquele link, mesmo depois: a reunião aparece na ficha.

## A transcrição na nuvem

Com a sua conta da iBPO aberta, a **transcrição e o resumo** de cada reunião nova vão para a nuvem 5 minutos depois de terminar. É o que deixa o Claude achar a reunião meses depois.

- **Reunião de um lead do CRM** aparece na ficha dele, para quem atende o lead. **As outras, só você e a Matriz veem.** O vídeo não vai: continua só no seu computador, a não ser que você compartilhe.
- **Conversa particular?** Clique em **Não enviar esta reunião**, no balão que aparece quando a gravação termina ou em **Minhas reuniões**. Se já foi, o mesmo lugar mostra **Tirar da nuvem**.
- Se você mudar o título, transcrever de novo ou refizer o resumo, a nuvem é atualizada sozinha.
- As reuniões gravadas antes da versão 1.0.13 não vão sozinhas. Para mandar uma, abra a reunião e clique em **Enviar para a nuvem**.
- Apagar a reunião apaga também a transcrição da nuvem. Para só liberar espaço, use **Mais › Liberar espaço**.

## Compartilhar uma reunião por link

Em **Minhas reuniões**, abra a reunião e clique em **Compartilhar**. Sem conta ainda, entre pelo CRM. Se você não usa o CRM, crie a sua com o e-mail da iBPO, uma senha e o **código da equipe** (peça para a Matriz; ele só é pedido essa vez).

- **Só quem é da iBPO**: quem já entrou na extensão abre o link direto, sem digitar a senha. Sem a extensão, a página pede a conta da iBPO.
- **Qualquer pessoa com o link**: serve para o cliente, que vê sem conta. Quem recebe o link pode repassar.
- Vão o vídeo leve, a transcrição e o resumo. O vídeo só vai na reunião que você compartilhar.
- Depois de **90 dias** o vídeo sai do link. A transcrição e o resumo continuam.
- **Desligar o link** apaga do servidor tudo o que estava nele. A gravação continua no seu computador.
- **Links** (ao lado de "Neste computador", em cima da lista): o que você compartilhou e o que mandaram para você. O link de outra pessoa entra na lista depois que você abre uma vez.
- **Minha área** (o ícone de pessoa, no alto): o seu perfil e as mesmas listas, também em https://crm.ibpo.com.br/reunioes.
- Esqueceu a senha? Peça para a Matriz o link para criar outra.

## Usar no Claude

Dá para perguntar ao Claude sobre as reuniões: "o que ficou combinado com a Padaria?", "em quais reuniões falaram de conciliação?", "me dá o vídeo da reunião de ontem". Em **Minha área**, no cartão **Usar no Claude**, estão o endereço e os três passos.

Ele vê o mesmo que você: as suas reuniões que estão na nuvem e as que você abriu pelo link. As que você escolheu não enviar não aparecem para ele. O vídeo, só das compartilhadas.

## Transcrever e resumir sozinho, com o Gemini (opcional)

Com uma chave do Gemini, do Google, o gravador ouve cada reunião quando ela termina, transcreve melhor do que as legendas e escreve o resumo. Cada pessoa usa a sua própria chave, que fica só no computador dela.

1. Crie a chave em https://aistudio.google.com/apikey, com a conta Google da empresa.
2. Em **Minhas reuniões**, clique na engrenagem, cole a chave em **Chave do Gemini** e salve. A tela avisa se o Google aceitou.
3. Pronto: as próximas reuniões saem transcritas e resumidas sozinhas, alguns minutos depois do fim. Nas antigas, use **Resumir com a I.A.** ou **Mais › Transcrever pelo áudio**.

- **Antes de usar com reunião de cliente, ative a cobrança** na conta da chave (cerca de US$ 0,25 por hora de reunião). Na chave gratuita, o Google pode usar o áudio para melhorar os produtos dele.
- Com a chave, o áudio de toda reunião gravada vai para o Google. Para escolher reunião por reunião, desligue **Com a chave, transcrever e resumir sozinho** nos Ajustes. O vídeo nunca vai.
- O resumo é feito por I.A.: confira nomes, valores e prazos antes de usar.
- Com legendas na reunião, os nomes vêm delas. Sem legendas, aparece "Pessoa 1", "Pessoa 2".
- A transcrição das legendas fica guardada: **Mais › Voltar para a transcrição das legendas**.
- Não mande a sua chave para ninguém: quem tem a chave gasta na sua conta.

## Espaço no computador

- Cerca de **500 MB por hora** de reunião nos primeiros 3 dias.
- Junto com o vídeo, o gravador faz uma **versão leve** (540p, 3 quadros por segundo, cerca de 25 MB por hora, com o mesmo áudio). **Depois de 3 dias fica só ela** dentro do Chrome (nunca antes de a cópia do vídeo completo chegar a Downloads, se ela estiver ligada). Dá para desligar nos Ajustes ou antecipar em **Mais › Deixar só a versão leve**.
- **Mais › Liberar espaço** apaga o vídeo de dentro do Chrome e mantém a transcrição (a cópia em Downloads continua).
- Reuniões gravadas antes da versão 1.0.4 não têm a versão leve: **Minhas reuniões** mostra um aviso com o botão **Gerar versão leve** (ou use **Mais › Gerar versão leve** numa reunião). A conversão é feita no próprio computador, leva cerca de 2 minutos por hora de reunião e pede que a aba fique aberta.

## Reinstalou o gravador ou trocou de computador?

Desinstalar o gravador apaga as reuniões de dentro do Chrome, mas a cópia em **Downloads › Reuniões iBPO** continua. Para trazê-las de volta, em **Minhas reuniões** clique em **Importar reuniões salvas no computador** (no fim da lista) e escolha essa pasta. Cada reunião volta com a transcrição e a versão leve do vídeo; o vídeo completo continua na pasta. Reuniões que já estão na lista não se repetem.

## Se algo der errado

| O que aconteceu | O que fazer |
| --- | --- |
| O botão não aparece no Meet | Recarregue a página do Meet (F5). Ele só aparece depois que você entra na chamada. |
| "Faltou o áudio" | Clique em Gravar de novo e deixe ligado **Compartilhar áudio da guia** na janela do Chrome. |
| A transcrição ficou vazia ou em outro idioma | Abra a reunião em **Minhas reuniões**: ela diz o que aconteceu com as legendas (desligadas, sem fala, idioma). Para ligar à mão: botão **Legendas e tradução** › **Ativar legendas**, ou a tecla C. No Meet: **Configurações › Legendas** e escolha Português. Para recuperar essa reunião, use **Transcrever pelo áudio**. |
| "O Gemini não aceitou a chave" | Copie a chave de novo no Google AI Studio e cole inteira nos Ajustes. |
| "O limite de uso da chave foi atingido" | Espere um pouco e tente de novo, ou ative a cobrança na conta da chave. O que já foi transcrito não é cobrado de novo, se a aba continuar aberta. |
| O download da gravação para no meio | Atualize para a versão 1.0.7: a cópia recomeça sozinha. Se aparecer "falta espaço no disco", libere espaço e clique em **Tentar de novo**. Em notebook lento, use o **vídeo leve**. |
| Fechei a aba sem querer | A gravação vai sendo guardada a cada 4 segundos e fica salva até onde chegou. Sair da chamada e fechar a aba em seguida não corta mais o vídeo (versão 1.0.5). |

## Atualizar

Quando sair uma versão nova, o gravador abre sozinho uma aba **Atualizar o gravador**: clique em **Atualizar agora**, escolha a pasta `gravador-reunioes-ibpo` em Documentos e permita. Suas reuniões continuam lá.

Para conferir na hora, em **Minhas reuniões** clique no botão da versão, ao lado da engrenagem (por exemplo, "Versão 1.0.4"). Quando há versão nova, ele fica azul e mostra **Atualizar para …**.

Se você receber a pasta nova por outro caminho: extraia por cima da pasta antiga (substituindo os arquivos), abra `chrome://extensions` e clique na seta circular ↻ do Gravador.

> **Nunca clique em "Remover" na extensão**: isso apaga as reuniões guardadas dentro do Chrome. (As cópias em Downloads continuam.)
