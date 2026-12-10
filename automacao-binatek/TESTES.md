# Relatório de testes

## Finalização — 10 de dezembro de 2026

Suíte completa: **58 testes, 57 aprovados na rodada conjunta**. O teste Chromium do painel local excedeu o tempo enquanto o ZIP era gerado em paralelo e passou ao repetir `node --test test/browser.test.mjs` (4 de 4). Testes novos:

- `middleware.test.mjs`: Basic exigido em `/`, nos arquivos e em `/api/campaign`. Somente `/api/agent` chega ao handler sem a senha do painel, inclusive sem configuração Basic.
- `package-agent.test.mjs`: o ZIP leva todos os módulos importados a partir de `agent-cli.mjs`, os scripts e os modelos, sem `.env`, SQLite, planilhas ou `dist`. Todo `-File` do PowerShell usa `-ExecutionPolicy Bypass`.

Verificações adicionais: build de produção aprovado. Middleware e funções `api/` executados localmente: `/api/agent` sem credencial devolve o JSON 401 do handler, com `Origin` de navegador devolve 403 e sem banco devolve 503, enquanto o painel devolve 401 do Basic. A política `Restricted` simulada bloqueou `-File` sem Bypass e aceitou com Bypass. A pré-validação Neon `--check`, somente leitura, confirmou a branch `br-cool-fire-b616p08r` e o banco `neondb`, com a fila pendente. Zero rascunhos reais e zero e-mails enviados.

## Preparação do Neon

`npm.cmd test` passou com **55 testes aprovados, zero falhas e zero ignorados**. A migração rodou em PostgreSQL em memória. Os testes conferiram destino divergente, retomada da mesma versão, preservação de objetos legados, RLS e privilégios mínimos. A integração da fila, incluindo os 178 contatos fictícios, usou a role restrita com o schema migrado. O build web e a análise de sintaxe dos scripts Windows também passaram.

O MCP confirmou o projeto e a branch. A pré-validação da migração confirmou o banco `neondb` da branch `br-cool-fire-b616p08r` com conexão direta TLS e transação somente leitura. A criação da estrutura e a verificação com a conexão de execução hospedada dependem de autorização. A consulta do painel web permaneceu somente leitura no teste de expiração.

## Painel web e agente Windows

`npm.cmd test` terminou com **52 testes aprovados, zero falhas e zero ignorados**. A suíte anterior tinha 43 verificações. As nove verificações novas cobrem a interface compilada no Chromium, a fila executando SQL PostgreSQL via PGlite, a conexão HTTPS com certificado verificado, a proteção DPAPI por usuário, o pareamento e a revogação. A validação inclui autenticação Basic, origem das solicitações, expiração dos lotes e ausência de segredos no bundle ou nos logs da aplicação.

Na campanha simulada, **178 contatos foram importados, 1 rascunho piloto foi criado depois da confirmação da conta e 177 só foram liberados após a aprovação**. Foram verificados clique duplo, repetição da tarefa, exclusão entre campanhas, falha individual, pausa e retomada. No cenário de perda de resposta depois do salvamento, o agente reiniciado consultou o mesmo SQLite e encontrou o item simulado pela chave do Outlook, sem duplicar a gravação.

A primeira execução da nova suíte encontrou uma palavra reservada na migração SQL. A execução isolada do teste web também expôs um timeout na inicialização do DevTools. A migração foi corrigida e o teste passou a aguardar o DevTools ficar disponível. A suíte completa passou depois das duas correções.

`npm.cmd run build:web` passou e gerou os cinco arquivos esperados em `dist/`. Os scripts PowerShell do instalador passaram na análise de sintaxe. O endereço público existente respondeu HTTP 401 sem sessão autenticada antes e depois do build local. A nova versão foi exercitada localmente pelo Chromium com as funções e o agente simulando o Outlook.

O PostgreSQL hospedado, o deploy das funções e o notebook da Juliana aguardam configuração e autorização. Nenhum rascunho ou e-mail real foi criado durante a validação.

## Assunto persistido e modelo estático

`npm.cmd test` passou com **30 testes**, sem falhas ou TODOs. Os mocks do Outlook cobriram perda do assunto na atribuição do corpo, falha de atribuição, assunto vazio ou alterado na reabertura e rascunho existente sem assunto. A confirmação da conta e a retomada por chave também passaram.

O Chromium percorreu importação, prévia e piloto com Outlook simulado, sem exceções JavaScript. O acesso pelo link privado na aba já aberta passou. Os testes conferiram assunto, personalização, links do original, HTML com cabeçalho textual e HTML com banner HTTPS configurado. Os dois ficam sem GIF, imagens embutidas ou referências CID. O PNG público do botão retornou HTTP 200 e corresponde byte a byte ao PNG do modelo oficial.

`npm.cmd run build:web` e `git diff --check` passaram. O npm reportou zero vulnerabilidades na auditoria executada. Os testes usaram destinatários fictícios e bases temporárias. A validação de um rascunho real reaberto no Outlook e dos cabeçalhos recebidos no Gmail depende do teste controlado. O PNG do banner aguarda uma URL pública para aparecer no painel local.

## Modelo oficial e planilha de duas colunas

A suíte verifica a importação de **Nome** e **Email**, a troca da ordem das colunas, a normalização dos dados e os limites do Excel. A prévia no Chromium carrega o GIF e o PNG embutidos do modelo oficial com contatos fictícios. A comparação entre duas mensagens confirma que apenas a saudação varia e que o endereço do destinatário fica fora do HTML.

Os testes verificam o bloqueio de HTML malformado, de marcadores incompatíveis e de personalização incompleta. O modelo oficial passou pelo PowerShell com Outlook simulado, incluindo atribuição de conta e confirmação no momento da gravação simulada. A base temporária confirmou a compatibilidade com o campo de empresa presente em registros antigos.

Nesta rodada, `npm.cmd test` passou com **27 testes aprovados e 1 TODO preexistente** sobre o link privado em uma aba já aberta. `npm.cmd run build:web` passou. A renderização do rascunho salvo no Outlook clássico, incluindo as duas imagens embutidas, ficou para a conferência manual. Os testes não criaram rascunhos reais nem enviaram mensagens.

## Rodada automatizada adicional

Esta rodada usou planilhas fictícias, diretórios temporários para o SQLite e um perfil temporário do Chromium. O Outlook real foi usado para atribuição em memória e busca de reconciliação sem gravação. Nenhum rascunho foi salvo e nenhum e-mail foi enviado.

| Verificação | Situação | Resultado |
| --- | --- | --- |
| Excel, contatos e histórico | APROVADO | A suíte cobriu 108 contatos sintéticos, cabeçalhos fora de ordem, limites da planilha, preservação de linhas e acentos, duplicidade, retomada após reabrir a base, compatibilidade legada e `PRAGMA integrity_check`. |
| HTML atual e personalização | APROVADO | Substituição, escaping, assunto e os bloqueios por marcadores ausentes foram confirmados. O Chromium renderizou a prévia com conteúdo fictício. As duas imagens existentes responderam com HTTP 200 e MIME de imagem. Os links foram inspecionados sem abrir WhatsApp ou cliente de e-mail. |
| Rejeição de HTML malformado | REPROVADO | Um modelo sintético com tag desbalanceada e todos os marcadores passou pelo validador. O caso foi registrado como TODO. O HTML atual ainda bloqueia campanha real. |
| HTTP e Chromium | APROVADO | A suíte validou o token, a ausência dele em respostas e na saída não interativa, a rejeição de rotas e dados inválidos, o upload, a prévia individual e a confirmação do piloto simulado. |
| Link privado na mesma aba | REPROVADO | A mudança de fragmento na mesma página não relê o token. Abrir o link em uma nova aba funciona. A limitação foi registrada como TODO. |
| PowerShell com mocks | APROVADO | Seleção e fallback, pasta Rascunhos inacessível, estabilidade da conta no lote, confirmação do `SendUsingAccount`, interrupções e exclusão mútua foram exercitados. |
| Outlook real via COM | APROVADO | A conta padrão foi confirmada em seis mensagens fictícias em memória. A busca por chave de teste terminou sem gravação. |
| Salvamento e reabertura com a conta comercial | DEPENDENTE DE VALIDAÇÃO MANUAL | Conferir essa associação em um piloto autorizado depois de integrar o novo HTML. |
| Envio | NÃO EXECUTADO | A inspeção do código não encontrou um caminho de envio. |

`npm.cmd test` registrou **25 aprovados e 2 TODO reprovados**. `npm.cmd run test:outlook`, `npm.cmd run build:web` e `git diff --check` concluíram. `npm.cmd audit` reportou zero vulnerabilidades.

## Revisão de 9 de dezembro de 2026

Executada em Windows com Node.js 26.13.1, Windows PowerShell, Chromium e Outlook clássico 16.0.0.20326. Os dados de teste usam pessoas fictícias e domínios reservados. As verificações que gravam histórico usam bases temporárias.

| Categoria | Resultado |
| --- | --- |
| Automação Node e SQLite | Passaram os casos de planilha com 108 contatos, cabeçalhos, vazios, acentos, nomes extensos, duplicidade, limites de upload, isolamento de campanha, migração legada e retomada. |
| Fluxo com Outlook simulado | Passaram a proteção do modo de testes, confirmação de campanha e fallback, piloto, identidade fixa, interrupção, limite de falhas, reconciliação e autorização de nova tentativa. |
| PowerShell com Outlook simulado | Passaram a seleção preferencial, o fallback, a ausência da padrão, alterações de conta, perfil ou pasta, a associação antes do Save, a leitura simulada após Save, a busca por chave na pasta legada e a exclusão mútua entre processos. |
| Integração HTTP e Chromium | Foram verificados acesso com token, rejeição de Host e origem externos, cabeçalho de operação, upload, escaping da prévia, bloqueio de uma segunda instância com o mesmo histórico e piloto de três contatos com mock. A prévia foi renderizada no iframe isolado. |
| Build e dependências | `npm.cmd run build:web` concluiu. `npm.cmd audit` retornou zero vulnerabilidades reportadas pelo registro na execução. |
| Integração com Outlook real | `npm.cmd run test:outlook` confirmou o fallback para a conta padrão do perfil, a identidade fixa e os campos de seis mensagens em memória. A busca COM de reconciliação usou uma chave fictícia e terminou sem gravação. |

`npm.cmd test` terminou com **20 testes aprovados**. A revisão estática não encontrou chamada a `.Send()` no código de execução. Nenhum rascunho foi salvo e nenhum e-mail foi enviado nos testes. A base de histórico existente ficou fora dos testes.

### Roteiro manual pendente

Após instalar o novo HTML e configurar a conta comercial no Outlook clássico, abra o painel local no Windows, prepare um piloto de três contatos sob aprovação e compare **De**, **Para**, assunto e corpo nos rascunhos salvos. Feche e reabra o painel com o mesmo ID e confira o histórico. Execute uma retomada controlada para confirmar que um item localizado não é recriado. Se a conta comercial for compartilhada, valide a associação e a pasta no perfil autorizado. Preserve os itens antigos para revisão manual posterior.

## Relatório anterior

Execução em 7 de dezembro de 2026, no Windows com Node.js v26.13.1, npm 11.20.0, Windows PowerShell e Outlook clássico 16.0.0.20326.

| Verificação | Resultado observado |
| --- | --- |
| Inspeção inicial | O registro do Windows apontou para `Office16\OUTLOOK.EXE`. A classe `Outlook.Application` estava registrada e o COM abriu a pasta padrão `Drafts`. |
| Planilha | O leitor abriu `contatos-teste.xlsx` e confirmou seis registros, incluindo os telefones, os planos e os endereços `@binatek.invalid`. A aba foi renderizada e o arquivo salvo passou nas verificações de formato e fórmulas. |
| HTML e UTF-8 | Foram gerados seis HTMLs distintos. O teste conferiu as quatro variáveis, os valores opcionais, os acentos, as tabelas, o CSS responsivo, os links, os dois arquivos de imagem remotos e a ausência de scripts. Também conferiu o tratamento de caracteres especiais nos campos personalizados. |
| Validação | Foram identificados endereços inválidos, campos obrigatórios vazios, domínios fora de `.invalid` e duplicados com espaços ou maiúsculas. |
| Processamento e persistência | Com respostas do Outlook simuladas, o teste interrompeu o lote entre contatos, reabriu o histórico SQLite, confirmou que o contato já processado não entrou de novo na fila e registrou uma falha por destinatário. |
| Interface local | No Chrome, foram testados o carregamento da amostra, o upload do arquivo, os contadores, a troca de contato na prévia, a conexão com o Outlook, o histórico e o layout estreito. O GIF e a imagem do WhatsApp carregaram na prévia. A API recusou solicitações de criação sem o cabeçalho local ou com origem externa. |
| Integração COM | O Outlook confirmou os campos **Para**, **Assunto** e **HTMLBody** das seis mensagens em memória, incluindo a saudação e os links de imagem. O teste também conferiu a chave de deduplicação e a ausência de identificador de mensagem salva. |

`npm.cmd test` terminou com **4 testes aprovados**. `npm.cmd run test:outlook` confirmou **6 de 6 mensagens em memória**.

A gravação efetiva em **Rascunhos**, a busca de um rascunho já salvo e a renderização na janela do Outlook ficaram para a revisão manual descrita no [README](README.md). Durante os testes foram gravados **zero rascunhos** e enviados **zero e-mails**.
