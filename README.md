# Gravador de Reuniões iBPO

Extensão do Chrome (e do Edge) que grava as reuniões do Google Meet no próprio computador e transcreve o que foi dito, com o nome de quem falou e o minuto. Nada vai para a internet, a não ser o áudio de uma reunião em que a pessoa clique em “Transcrever pelo áudio” (opcional, com a chave do Gemini dela; ver `lib/transcricao-audio.js`).

- **Baixar e instalar:** https://tecnologia820.github.io/gravador-reunioes-ibpo/
- **Passo a passo em texto:** [COMO-INSTALAR.md](COMO-INSTALAR.md)
- **Manter e publicar versões:** [PARA-A-IBPO.md](PARA-A-IBPO.md)

A pasta `versoes/` é o que as extensões instaladas leem para se atualizar: cada versão vem assinada pela iBPO, e a extensão recusa qualquer arquivo que não bata com a assinatura.
