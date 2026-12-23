# Gravador de Reuniões iBPO

Extensão do Chrome (e do Edge) que grava as reuniões do Google Meet no próprio computador e transcreve o que foi dito, com o nome de quem falou e o minuto. O vídeo fica no computador. O que pode sair dele: a transcrição e o resumo, que vão sozinhos para a nuvem da iBPO de quem está com a conta aberta (dá para não enviar uma reunião; ver `lib/na-nuvem.js`); a reunião que a pessoa compartilhar por link; e o áudio, para quem colocar a própria chave do Gemini nos Ajustes (ver `lib/transcricao-audio.js` e `lib/resumo.js`).

- **Baixar e instalar:** https://tecnologia820.github.io/gravador-reunioes-ibpo/
- **Passo a passo em texto:** [COMO-INSTALAR.md](COMO-INSTALAR.md)
- **Manter e publicar versões:** [PARA-A-IBPO.md](PARA-A-IBPO.md)

A pasta `versoes/` é o que as extensões instaladas leem para se atualizar: cada versão vem assinada pela iBPO, e a extensão recusa qualquer arquivo que não bata com a assinatura.
