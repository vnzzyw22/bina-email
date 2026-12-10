# Guia de uso — Rascunhos Binatek no Outlook

Este sistema **cria rascunhos** na pasta Rascunhos do seu Outlook. Ele **nunca envia e-mails**: o envio continua sendo feito por você, no Outlook, quando decidir.

Você vai usar duas coisas:

- **O site** `https://bina-email.vercel.app`, para importar a planilha, conferir os e-mails e acompanhar o andamento.
- **O agente no notebook**, um programa pequeno que fica rodando em segundo plano e grava os rascunhos no seu Outlook clássico.

---

## 1. Antes de começar (uma vez só)

1. Use o **Outlook clássico** (o ícone azul "Outlook", não o "Novo Outlook"). Ele precisa estar aberto com a conta comercial da Binatek.
2. Tenha em mãos o **usuário e a senha do site**, que a TI fornece.
3. Receba da TI o arquivo **`Binatek-Agente-Windows-….zip`**.

## 2. Instalar o agente (uma vez só)

1. Clique com o botão direito no arquivo `.zip` e escolha **Extrair tudo…**. Extraia para uma pasta do seu computador, por exemplo Documentos.
2. Abra o site, entre com usuário e senha e clique em **Parear notebook**. Aparece um código. Ele vale por **5 minutos**.
3. Na pasta extraída, abra a pasta **`windows`** e dê dois cliques em **`Instalar-Binatek`**.
   - Se o Windows mostrar "O Windows protegeu o computador", clique em **Mais informações** e em **Executar assim mesmo**.
   - Se for a primeira instalação, o instalador pode baixar o Node.js. Aguarde. Isso pode levar alguns minutos.
4. Responda às perguntas na janela preta:
   - **Endereço do painel:** só aperte Enter.
   - **Conta comercial no Outlook clássico:** digite o e-mail comercial exatamente como aparece no Outlook.
   - **Usar apenas endereços fictícios .invalid?** Aperte Enter (não). Use "s" só se a TI pedir um teste.
   - **Código de pareamento:** cole o código do site. Ele não aparece enquanto você digita, e isso é normal.
   - **Iniciar automaticamente com a sessão?** Digite **s**. Assim o agente liga sozinho quando você entrar no Windows.
5. Ao terminar, aparecem três atalhos na área de trabalho: **Iniciar Agente Binatek**, **Encerrar Agente Binatek** e **Parear Agente Binatek**.
6. No site, clique em **Verificar conexão**. Confira se aparecem:
   - **Outlook clássico conectado**
   - a sua **conta comercial**
   - a pasta **Rascunhos**

## 3. Criar os rascunhos de uma campanha

1. **Abra o Outlook clássico** e depois o site.
2. Confira se o site mostra **Outlook clássico conectado** e a conta comercial correta.
3. Escolha o **modelo** do e-mail e clique em **Carregar planilha**. Selecione o arquivo Excel com as colunas de nome e e-mail.
4. Confira o resumo: **Importados, Válidos, Inválidos e Duplicados**. Linhas inválidas ou duplicadas **não** viram rascunho, e o motivo aparece na lista de contatos.
5. Confira a **Prévia do e-mail**: assunto, saudação com o nome, textos, imagens e links.
6. Clique em **Preparar lote** e depois em **Conferir lote**. O notebook verifica se algum contato já recebeu rascunho antes. Esses contatos aparecem como "Já processado em outra campanha".
7. Clique em **Criar rascunho piloto** e confirme a conta e a pasta. O sistema cria **um único** rascunho.
8. **Vá ao Outlook**, abra a pasta **Rascunhos** e abra o rascunho piloto. Confira destinatário, assunto, saudação, imagens e links. **Não envie** ainda se não quiser.
9. Se estiver tudo certo, volte ao site, marque **Revisei o piloto no Outlook** e clique em **Liberar demais contatos**.
10. Acompanhe a barra de **Progresso** e os totais: Criados, Pendentes e Com erro. A tabela **Resultados por linha da planilha** mostra o resultado de cada contato.
11. No fim aparece **Processamento concluído** (ou **Concluída com falhas**, se algum contato deu erro). Os rascunhos estão no Outlook, prontos para você revisar e enviar quando quiser.

### Pausar, retomar e encerrar

- **Pausar:** interrompe depois do rascunho que está sendo gravado. Nada já criado é apagado.
- **Retomar:** continua de onde parou e **não duplica** rascunhos já criados.
- **Encerrar campanha:** termina a campanha. Os rascunhos já criados continuam no Outlook.

Enquanto os rascunhos estão sendo criados, deixe o **notebook ligado** e o **Outlook aberto**. Pode usar o computador normalmente.

## 4. Problemas comuns

| O que aparece no site | O que fazer |
| --- | --- |
| **Agente desconectado** | Dê dois cliques em **Iniciar Agente Binatek** na área de trabalho, espere 30 segundos e clique em **Verificar conexão**. |
| **Outlook clássico ou pasta indisponível** | Abra o Outlook clássico (não o "Novo Outlook") e clique em **Verificar conexão**. |
| **Conta comercial ou pasta não confirmada** | O e-mail digitado na instalação é diferente da conta do Outlook. Use o atalho **Parear Agente Binatek** e informe a conta correta. |
| **O modelo instalado no notebook é diferente da prévia** | O pacote instalado é de uma versão diferente do site. Peça à TI o ZIP mais recente e instale de novo. |
| **Os endereços da planilha precisam corresponder ao modo** | O agente foi instalado em modo de teste. Use **Parear Agente Binatek** e responda Enter (não) na pergunta dos endereços fictícios. |
| **Já existe uma campanha ativa neste painel** | Termine, pause ou encerre a campanha atual antes de importar outra. |
| **Sem confirmação. Confira Rascunhos antes de retomar.** | O Outlook demorou a responder. Abra Rascunhos e veja se aquele contato tem rascunho. Depois clique em **Retomar**: o sistema procura o rascunho existente e não cria outro. |
| **Código inválido, expirado ou já utilizado** | Clique em **Parear notebook** de novo e use o código novo em até 5 minutos. |
| O site pede usuário e senha de novo | Use o usuário e a senha do site fornecidos pela TI. |

Sempre que usar o atalho **Parear Agente Binatek**, gere antes um código novo em **Parear notebook** no site. Depois, selecione o notebook novo na lista e peça à TI para revogar o anterior.

Se o problema continuar, anote a mensagem exatamente como aparece e envie à TI. **Não** apague os arquivos da pasta `Binatek` do seu computador: eles guardam o histórico que evita rascunhos duplicados.
