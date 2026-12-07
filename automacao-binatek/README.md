# Automação local de rascunhos Binatek

A aplicação importa contatos do Excel, personaliza o HTML da campanha e grava mensagens individuais na pasta **Rascunhos** padrão do Outlook clássico. A versão de teste aceita endereços em domínios terminados em `.invalid`. A aplicação opera somente em rascunhos.

## Instalar e abrir

Use Windows com Node.js 22.13 ou superior e Outlook **clássico** com um perfil já configurado. Abra o PowerShell na pasta `automacao-binatek` e execute:

```powershell
npm.cmd ci
npm.cmd start
```

Mantenha o PowerShell aberto e acesse [http://127.0.0.1:3030](http://127.0.0.1:3030). O primeiro comando é necessário na instalação ou quando mudarem as dependências. Para encerrar o servidor, pressione `Ctrl+C` depois de a operação atual terminar.

## Gerar e revisar os seis rascunhos

1. Abra o Outlook clássico na mesma sessão do Windows. Na aplicação, clique em **Verificar conexão**. Aguarde **Outlook clássico conectado**.
2. Clique em **Usar planilha de teste**. Você também pode clicar em **Carregar planilha** e selecionar `contatos-teste.xlsx` na pasta da aplicação. Na primeira execução, a lista deve mostrar seis pendentes.
3. Selecione os contatos e revise a saudação, os dados da empresa e a prévia do HTML. O assunto vem do título do modelo e é **O NR-12 Software agora é Binatek, e vem aí a Bina**.
4. Clique em **Criar rascunhos no Outlook**. Aguarde **6 processados** e confira **Histórico de operações**. Se já tiver processado alguns contatos, a aplicação retoma os pendentes e os que falharam.
5. No Outlook clássico, abra **Rascunhos** (ou **Drafts**) no painel de pastas da conta padrão. Localize os itens pelo assunto. Abra cada um e confira o endereço de teste no campo **Para**, o nome da empresa na saudação, o GIF e o botão de WhatsApp. Mantenha as mensagens de teste em Rascunhos.

Se a conexão falhar, confirme que o Outlook clássico abriu com o perfil habitual e tente novamente em **Verificar conexão**. A interface e o histórico mostram a etapa da falha. A exibição das imagens remotas e a animação do GIF dependem do Outlook e do acesso aos arquivos no GitHub. O navegador e o Outlook podem exibir pequenas diferenças de layout.

## Planilha e personalização

Na primeira aba do `.xlsx`, use **Empresa**, **Telefone**, **Plano** e **E-mail de teste** como colunas obrigatórias. Guarde telefones como texto para preservar a formatação. Os campos abaixo são opcionais. Uma célula em branco mantém o valor padrão.

| Coluna | Variável | Padrão |
| --- | --- | --- |
| Nome | `[NOME]` | Empresa |
| Quem usa | `[QUEM USA]` | sua equipe |
| Responsável | `[RESPONSÁVEL]` | Equipe Comercial Binatek |
| Uso | `[USO]` | utilização do sistema na empresa |

O telefone e o plano ficam disponíveis na ficha de cada empresa. Em caso de e-mail duplicado dentro da planilha, todas as linhas correspondentes aparecem com erro até que a duplicidade seja corrigida.

## Histórico e interrupção

O botão **Interromper** deixa a operação atual terminar e mantém os contatos restantes pendentes. Depois de corrigir a causa de uma falha, use **Criar rascunhos no Outlook** para retomar o lote. Após fechar e reabrir a aplicação, carregue a planilha novamente para recuperar o status dos destinatários.

O histórico fica em `dados-locais/historico.sqlite`. A interface exibe os 200 eventos mais recentes. A aplicação associa uma chave de campanha ao endereço em minúsculas, tanto no histórico local quanto na mensagem salva. O histórico evita repetir contatos já processados. Se uma gravação anterior ficou sem confirmação, a próxima tentativa consulta a pasta Rascunhos pelo assunto e pelo identificador antes de gravar. Se alterar o assunto ou mover um rascunho após uma falha sem confirmação, confira a pasta de destino antes de retomar.

## Arquivos e testes

- `src/` contém o servidor, a importação do Excel, o histórico e a integração PowerShell/COM.
- `public/` contém a interface local.
- `templates/email.html` contém o modelo adaptado em UTF-8.
- `contatos-teste.xlsx` contém os seis contatos fictícios.
- `npm.cmd test` testa a importação, a geração do HTML, a validação e o fluxo com respostas simuladas do Outlook.
- `npm.cmd run test:outlook` testa a conexão COM e preenche seis mensagens em memória. O comando termina antes da gravação.

Consulte [TESTES.md](TESTES.md) para os resultados da execução.

## Versão na Vercel

A Vercel publica a mesma interface do painel. A importação de Excel, a validação e a prévia funcionam no navegador. O arquivo escolhido permanece na aba e o histórico da versão web registra as operações dessa sessão. Use **Abrir painel local** para acessar o servidor Windows e salvar rascunhos no Outlook.

O `vercel.json` da raiz usa `npm.cmd run build:web` na pasta `automacao-binatek`. A saída `dist/` contém a interface, uma amostra fictícia e o modelo de e-mail.
