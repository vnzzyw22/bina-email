# Automação local de rascunhos Binatek

Importe contatos do Excel, revise a personalização e crie rascunhos no Outlook clássico. A automação termina na pasta **Rascunhos**. O envio, se aprovado pela equipe, é feito manualmente no Outlook.

## Inicialização no Windows

Use Node.js 22.13 ou superior e Outlook **clássico** com um perfil configurado na mesma sessão do Windows. Abra um PowerShell interativo na pasta `automacao-binatek`.

```powershell
npm.cmd ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm.cmd start
```

Abra o link privado exibido pelo terminal. Ele dá acesso ao painel e ao histórico do processo atual. Use-o na sua sessão e mantenha-o privado. Ao reiniciar o servidor, use o novo link. Antes de fechar o terminal, aguarde o lote atual ou clique em **Interromper** e aguarde o contato em curso terminar.

O servidor lê `.env` na raiz de `automacao-binatek`, inclusive quando `src/server.mjs` é chamado por caminho absoluto a partir de outra pasta. Variáveis já definidas no ambiente têm precedência. Reinicie o servidor após mudanças. Os arquivos `.env` locais ficam fora do Git e devem conter apenas a configuração da aplicação.

| Variável | Comportamento |
| --- | --- |
| `BINATEK_MODE` | `test` por padrão. Use `campaign` para ativar deliberadamente o modo real. |
| `BINATEK_CAMPAIGN_ID` | Identificador estável para retomadas. Pode conter letras minúsculas, números e hífens, começa com letra ou número e aceita até 64 caracteres. Em testes o padrão é `binatek-teste`. Use um ID próprio para cada campanha real. |
| `OUTLOOK_PREFERRED_ACCOUNT` | Endereço SMTP da conta a procurar no perfil ativo. O exemplo usa `comercial@binatek.com.br`. Se a variável estiver vazia, a seleção passa pela regra de fallback. |
| `OUTLOOK_FALLBACK_TO_DEFAULT` | `true` por padrão. Use `false` para exigir que a preferencial possa ser usada. |
| `BINATEK_PORT` | Porta do servidor local. O padrão é `3030`. |
| `BINATEK_DATA_DIR` | Opcional. Caminho absoluto para o diretório privado de dados. O padrão é `dados-locais/` dentro da aplicação. |
| `BINATEK_BANNER_URL` | Opcional no painel local. URL HTTPS pública do banner estático, em PNG ou JPEG, sem credenciais, consulta ou fragmento. |

## Planilha e modelo

Na primeira aba do `.xlsx`, use os cabeçalhos **Nome** e **Email** na primeira linha preenchida. A ordem é livre. A importação trata variações de caixa e espaços e também aceita **E-mail**. Colunas extras são ignoradas. Linhas vazias são ignoradas. Endereços são normalizados em minúsculas e todas as linhas de um mesmo endereço ficam bloqueadas como duplicadas. Na confirmação, **Inválidos** contabiliza os erros fora do grupo **Duplicados**. [Planilha de exemplo com contatos fictícios](examples/planilha-contatos.xlsx)

O limite é de 4 MB para o arquivo, 32 MiB descompactados, 10.000 linhas e 128 colunas por aba. Use endereços SMTP com parte local ASCII. Domínios internacionalizados podem ser informados em Punycode.

A importação recusa a planilha quando a primeira aba ou as colunas **Nome**/**Email** estão ocultas. Linhas ocultas e células de **Nome**/**Email** com fórmula ficam inválidas: o valor em cache da fórmula não é usado. Digite os valores e reexiba as linhas antes de importar.

Se uma nova planilha for rejeitada, a lista anterior continua visível, mas bloqueada. Carregue outra planilha ou clique em **Manter lista anterior** para voltar a ela.

### Modelos por planilha

O painel oferece três modelos, escolhidos explicitamente antes de carregar a planilha. O domínio dos endereços nunca define o modelo. A etapa Planilha mostra o modelo ativo, e a confirmação do lote repete o nome do modelo.

| Modelo | Arquivo | Campanha usada no histórico |
|---|---|---|
| Modelo atual | `templates/email.html` | `BINATEK_CAMPAIGN_ID` |
| Gmail | `templates/email-gmail.html` | `BINATEK_CAMPAIGN_ID--gmail` |
| Corporativo e outros provedores | `templates/email-corporativo.html` | `BINATEK_CAMPAIGN_ID--corporativo` |

O modelo Gmail usa o HTML de `Email Bina - trials v3.html`, com o assunto "Laudo NR-12 em menos de 30 minutos por máquina" e a assinatura fixa **Bina**, independentemente de `BINATEK_SIGNATURE`. O painel personaliza a saudação com o nome do contato. O modelo corporativo é o arquivo `Email Bina - trials.html`, idêntico a `templates/email.trials.original.html`.

O modelo corporativo tem 890 KB porque embute o GIF do cabeçalho e o PNG do botão como imagens em base64 (`data:`). Antes da campanha real, faça um piloto e confira o rascunho no Outlook: parte dos clientes de e-mail bloqueia imagens `data:`. Nesses casos, aparece o texto alternativo, e o botão continua clicável. O `BINATEK_BANNER_URL` altera somente o modelo atual. Os modelos Gmail e corporativo mantêm a própria arte.

Cada modelo é uma campanha própria, mas o bloqueio por e-mail vale entre campanhas: um contato processado com um modelo não recebe outro rascunho com o modelo seguinte sem autorização individual.

O modelo atual está em `templates/email.html`. A versão fornecida como `Email Bina - trials.html` foi arquivada em `templates/email.trials.original.html`. A versão anterior a ela permanece em `templates/email.previous.html`.

O título `<title>` fornece o assunto. A aplicação escapa o nome e o insere no marcador `[NOME]` da saudação. A coluna **Email** fornece o destinatário. O servidor valida a estrutura do documento e bloqueia a criação se houver marcadores pendentes. A integração atribui e verifica o assunto antes de salvar. Depois reabre o rascunho pelo identificador e confere a conta, a existência de exatamente um destinatário no campo Para, o endereço SMTP efetivo, o assunto, a saudação personalizada e todos os links e imagens do modelo. A mesma conferência vale para um rascunho já existente localizado pela chave. Qualquer divergência deixa o contato **Sem confirmação**, com o ID do rascunho registrado, e interrompe o lote para revisão.

O modelo atual atende destinatários em todos os domínios. Ele usa o PNG público do botão WhatsApp, com a URL fixada em uma versão do arquivo, mais um link em texto para o mesmo número, que funciona quando o cliente de e-mail bloqueia imagens. O modelo também exibe um cabeçalho em HTML por padrão. Para usar a arte completa, hospede `assets/bina-trials-banner.png` em uma URL HTTPS pública que devolva `image/png` sem login. Configure a URL direta em `BINATEK_BANNER_URL` e reinicie o painel local. A versão web de prévia usa o cabeçalho em HTML. Use um novo identificador se o modelo ou o banner mudar após o primeiro lote confirmado.

## Testes e campanha real

1. Abra o Outlook clássico e o painel local. No modo de testes, use **Usar planilha de teste** para carregar seis pessoas e endereços fictícios `.invalid`. O painel e o PowerShell bloqueiam endereços reais nesse modo.
2. Para testar o fluxo real, configure `BINATEK_MODE=campaign` e um identificador próprio. Use uma planilha com **Nome** e **Email**, confira o indicador **Campanha real** e revise a prévia.
3. O primeiro lote de cada campanha é sempre um piloto de 1 rascunho. Depois de salvo, abra o rascunho no Outlook, confira-o e marque a revisão em **Liberar demais contatos**. Só então os demais contatos podem ser preparados. A aprovação fica no histórico da campanha. Depois dela, **Piloto** limita os lotes seguintes aos primeiros contatos elegíveis. Clique em **Preparar lote**.
4. Confira modo, ID, assunto, conta, pasta e quantidades, incluindo os contatos deste lote. Confirme os dados em **Confirmar e criar rascunhos**. Quando a conta padrão for proposta no modo real, marque também a confirmação específica da alternativa.
5. Abra **Rascunhos** no repositório da conta exibida. Compare **De**, **Para**, assunto, saudação, cabeçalho e botão de WhatsApp com a prévia. Se necessário, habilite **De** em **Opções > De**. Mantenha os itens em Rascunhos durante a validação. Para a primeira conferência de um destinatário, informe **1** no limite do piloto.

O Outlook precisa expor a conta em `Session.Accounts` com endereço SMTP e pasta Rascunhos acessível. A automação fixa endereço, perfil, repositório e pasta na confirmação do lote. O fallback ocorre na preparação. Se a conta ou a pasta mudar depois disso, o lote para. A conta padrão é aceita quando o Outlook a informa diretamente ou quando o perfil tem apenas uma conta. Perfis com várias contas e padrão implícita exigem uma preferencial configurada e acessível.

Caixas adicionais ou automapeadas podem aparecer no painel de pastas sem aparecer como conta na coleção do Outlook. Se a comercial for compartilhada, solicite à administração a validação das permissões e da configuração como conta adicional. A automação depende de `SendUsingAccount` e da pasta da conta. [Como adicionar uma caixa compartilhada como conta adicional no Outlook clássico](https://learn.microsoft.com/microsoft-365-apps/outlook/profiles-and-accounts/add-shared-mailbox-as-additional-account)

## Histórico e retomada

A base SQLite fica em `dados-locais/historico.sqlite` por padrão. A migração preserva os registros existentes, inclusive os dados de empresa gravados por versões anteriores. Os novos eventos registram modo, campanha, e-mail, hora, estado, conta, resultado e ID do rascunho quando disponível. A interface mostra os 200 eventos recentes da campanha ativa. Os eventos legados aparecem no contexto de teste `binatek-teste`.

Para retomar, use o mesmo modo, identificador, conta, perfil e diretório de dados. Reimporte a planilha. Os contatos com rascunho já confirmado ficam fora da fila. A aplicação interrompe o lote em caso de resultado incerto, alteração da conta, falha de comunicação relevante ou três falhas consecutivas.

O painel mostra os totais de contatos importados, já processados, disponíveis e bloqueados. Contatos elegíveis podem seguir em um lote mesmo quando outros estão bloqueados. Alterar o ID da campanha no mesmo histórico SQLite mantém o bloqueio por e-mail.

Para liberar um contato já processado, selecione-o na lista, clique em **Permitir novo processamento**, revise o e-mail e o histórico e confirme. A autorização vale para um novo processamento individual na campanha em que foi registrada. O histórico guarda a autorização com data e um vínculo ao resultado anterior. Prepare e confirme o lote normalmente. Enquanto houver uma operação anterior sem confirmação, uma nova autorização fica bloqueada.

- **Falha** indica que a gravação ficou bloqueada antes de sua confirmação. Corrija a causa registrada e prepare outro lote.
- **Sem confirmação** indica que a aplicação não pode garantir o estado. Prepare outro lote com a conta original. A aplicação busca pela chave do contato na pasta Rascunhos da conta e na pasta Rascunhos padrão do perfil, O resultado encontrado só é confirmado quando a conta, o destinatário, o assunto, a saudação e os links conferem. Um item editado à mão continua sem confirmação.
- Se a busca não localizar o item em um processamento comum, confira o Outlook manualmente antes de autorizar outra gravação na confirmação do lote. Em um reprocessamento autorizado, a retomada se limita à busca do rascunho pela chave da autorização. Verifique também pastas para onde o item pode ter sido movido e aguarde eventual sincronização. A busca automática cobre as duas pastas indicadas.
- Para identificar rascunhos de teste antigos, procure na pasta Rascunhos padrão pelo assunto **O NR-12 Software agora é Binatek, e vem aí a Bina** e confira se **Para** contém um endereço `.invalid` da amostra antiga. Compare com o histórico de teste e inspecione cada item antes de qualquer limpeza manual.

A aplicação aceita uma instância por diretório de histórico. Dentro da mesma sessão do Windows, o mutex serializa a busca e a gravação no Outlook. Use a mesma base e uma única sessão operacional para a campanha. A base guarda dados pessoais. Mantenha-a em pasta com acesso restrito à conta Windows autorizada e faça cópias de segurança pelo procedimento da equipe com o painel fechado.

## Verificações e versão web

- `npm.cmd test` roda os testes automatizados com dados fictícios e bases temporárias.
- `npm.cmd run test:outlook` valida o Outlook clássico em memória e executa uma busca somente de leitura com chave fictícia. O comando utiliza o modo de testes.
- `npm.cmd run build:web` compila a interface publicada. A API da fila fica nas funções `api/campaign.mjs` e `api/agent.mjs`, na raiz Git.
- A conferência manual do primeiro rascunho salvo no Outlook inclui conta, assunto e apresentação do HTML. A verificação da mensagem recebida no Gmail depende de um teste autorizado. O formato MIME final é produzido pelo Outlook e pelo transporte de e-mail.

### Campanhas pelo painel publicado

O [guia de instalação e operação](AGENTE.md) descreve a configuração do PostgreSQL, o pareamento do notebook e o fluxo pelo site. A planilha é lida no navegador. Ao confirmar a conferência do lote, o painel envia à fila somente as linhas válidas, com nome e endereço. O agente instalado na sessão da Juliana consulta a fila por HTTPS e executa o mesmo fluxo que o painel local usa para criar e verificar os rascunhos.

[Registro de testes](TESTES.md)
