# Binatek na Vercel e Outlook clássico no Windows

O site importa a planilha, personaliza a prévia e controla a campanha. O agente do notebook consulta a fila por HTTPS de saída. Ele usa o Outlook clássico da sessão da Juliana, sempre na conta configurada. O painel local continua disponível para o fluxo independente com a API restrita a `127.0.0.1`.

## Preparar a publicação

O projeto **bina-email** da Vercel usa a raiz Git. O arquivo `vercel.json` define o build, a pasta de saída e a limpeza diária. As funções ficam em `api/`. Use o PostgreSQL com pool para as funções e a conexão direta para a migração. Use banco e chave separados em produção e pré-visualização.

### Ativar o schema da fila

Na raiz do Git, a pré-validação abaixo consulta o CLI do Neon e o catálogo do PostgreSQL em uma transação somente leitura. Ela confirma o projeto `blue-surf-79671048`, a organização `org-wispy-wildflower-97515896` e o destino do `.env.local`. Para migrar, o comando usa a URL direta do vínculo Neon, sem depender de uma URL de aplicação herdada do ambiente.

```powershell
npm.cmd --prefix automacao-binatek run queue:migrate -- --check
```

Após autorização explícita para criar a estrutura e a role de execução no Neon, use o destino confirmado na pré-validação. O destino validado para esta instalação é a branch `br-cool-fire-b616p08r`, banco `neondb`.

```powershell
npm.cmd --prefix automacao-binatek run queue:migrate -- --apply --branch br-cool-fire-b616p08r --database neondb
```

A aplicação é transacional. O comando cria o schema `binatek_queue` e a role restrita `binatek_app`, valida RLS e permissões e testa a conexão com pool em modo somente leitura. A URL de execução é armazenada com exclusividade em `.env.binatek-runtime.local` na raiz, ignorado pelo Git. Use esse valor de `BINATEK_DATABASE_URL` no cadastro da Vercel. Mantenha a credencial administrativa do `.env.local` no computador que executa a migração.

O comando interrompe ao encontrar tabelas legadas, objetos inesperados, role preexistente fora desta instalação ou versão divergente. A instalação identifica a mesma versão pelo registro `schema_version`. Repetir a aplicação nessa versão somente valida o estado existente. Se a transação falhar após criar o arquivo local da role, uma nova execução pode reaproveitá-lo para o mesmo destino. Mantenha os arquivos de credenciais e as chaves fora do repositório.

| Estrutura | Proteção |
| --- | --- |
| Agentes, códigos e limite de tentativas | Credenciais e códigos ficam em hashes. Códigos expiram. Índices cobrem propriedade e expiração. |
| Campanhas | A chave estrangeira vincula agente e operador. Índices únicos parciais impedem campanhas simultâneas por agente ou operador. Restrições validam estado, autorização, reserva e presença de dados criptografados. |
| Tarefas | A chave estrangeira exige campanha existente. A combinação de campanha e linha é única. Restrições validam estado e tentativas. |
| Permissões | RLS em todas as tabelas. A role de execução tem acesso às cinco tabelas operacionais e recebe `DELETE` somente nos códigos de pareamento. O backend ainda aplica a autorização por operador e por agente nas consultas. |

### Configurar o ambiente da Vercel

Mantenha a autenticação Basic existente. Ela identifica a conta operadora do painel e deve ficar restrita a quem pode parear notebooks, revogar acessos e executar campanhas.

| Variável | Valor esperado |
| --- | --- |
| `BINATEK_DATABASE_URL` | URL com pool da role `binatek_app`, gerada pela migração. O backend usa TLS com certificado válido. Obrigatória: em host Neon, a API recusa a `DATABASE_URL` padrão da integração (role `neondb_owner`) e responde 503. |
| `BINATEK_QUEUE_KEY` | Chave de 32 bytes em Base64 URL sem preenchimento, 43 caracteres. Use a chave do ambiente. Mantenha a mesma chave enquanto houver lotes ativos. |
| `BINATEK_WEB_USER` e `BINATEK_WEB_PASSWORD` | Credenciais Basic já configuradas para a conta operadora. A senha continua a exigir pelo menos 12 caracteres. |
| `CRON_SECRET` | Segredo aleatório com pelo menos 16 caracteres para a limpeza diária por Vercel Cron. |
| `BINATEK_SIGNATURE` e `BINATEK_BANNER_URL` | Não configurar. A assinatura "Bina" está fixa no modelo Gmail e o instalador envia ambos vazios. Configurá-los na Vercel faria a prévia divergir do agente ("O modelo instalado no notebook é diferente da prévia"). |

Para desenvolver localmente com a fila hospedada, use o arquivo da role de execução e a chave presente no `.env.local`. As credenciais Basic são exigidas se você for servir o painel web localmente. O cron é necessário após a publicação. O instalador do Windows usa apenas o endereço HTTPS do painel, as opções do Outlook e o código de pareamento. Nenhum segredo do banco ou da fila precisa ser entregue ao notebook.

Após a autorização de publicação e com as variáveis cadastradas, confirme que `GET /api/campaign` exige autenticação Basic e que, com login, exibe os resultados da fila. A consulta do painel é somente leitura. `/api/agent` usa a credencial do agente. Se a proteção da plataforma for habilitada no endereço de destino, confirme que a rota permanece alcançável pelo notebook antes de parear. Para repetir apenas o teste SQL com a role de execução, use `npm.cmd --prefix automacao-binatek run queue:migrate -- --runtime-check`.

### Diagnóstico do HTTP 401 em `/api/agent`

O `middleware.js` deixa somente `/api/agent` fora do Basic. Esse endpoint autentica por conta própria: código de pareamento, credencial `Bearer` do agente ou, no `GET` do cron, `CRON_SECRET`. Diferencie a origem do 401 pela resposta:

| Resposta | Origem | Situação |
| --- | --- | --- |
| `text/plain` "Autenticação necessária." com `WWW-Authenticate: Basic` | Basic do middleware | Versão publicada antiga, sem a exceção do agente. Publique a versão atual. |
| JSON `{"error":"Agente não autorizado."}` sem `WWW-Authenticate` | Handler do agente | Correto para chamada sem credencial válida. |
| Página da Vercel pedindo login | Deployment Protection da plataforma | Libere o domínio de produção ou configure um bypass antes de parear. |

Teste após publicar: `curl.exe -si https://bina-email.vercel.app/api/agent` deve devolver o JSON do handler.

## Instalar no notebook da Juliana

1. Gere o pacote com `npm.cmd --prefix automacao-binatek run package:agent`. O ZIP fica em `automacao-binatek/entrega-local/` e leva só uma lista fechada de arquivos: `src`, `templates` usados, `windows`, `package.json`, `package-lock.json`, este guia e o `GUIA-JULIANA.md`. Planilhas, `.env`, bancos locais e credenciais ficam fora. Gere o pacote a partir da mesma versão publicada no site. Os scripts rodam com `-ExecutionPolicy Bypass` no escopo do processo, e o instalador remove a marca de arquivo baixado da cópia instalada. Isso funciona com a política padrão `Restricted` do Windows sem alterar a configuração da máquina.
2. Entre na sessão Windows da Juliana e abra o Outlook **clássico** com o perfil comercial. Se a conta for compartilhada, confirme que o perfil a expõe como conta e que permite gravar na pasta Rascunhos dela.
3. No site, clique em **Parear notebook**. No pacote, clique duas vezes em **`windows/Instalar-Binatek.cmd`**. O instalador verifica Outlook clássico, instala o Node.js LTS pelo Windows Package Manager se necessário e prepara as dependências. Se a política corporativa restringir o Winget, PowerShell, Windows Script Host ou o Agendador de Tarefas, a TI deve disponibilizar os pré-requisitos e aprovar a execução do instalador.
4. Informe o endereço do painel, a conta comercial do Outlook, o modo e os valores públicos opcionais do modelo. Cole o código de uso único com validade de cinco minutos quando o instalador pedir. Na campanha real, selecione o modo de campanha. Para uma validação fictícia, selecione o modo de teste com endereços `.invalid`.
5. Escolha a opção de iniciar com a sessão, se desejar. A tarefa roda sob o usuário Windows da Juliana. **Iniciar Agente Binatek**, **Encerrar Agente Binatek** e **Parear Agente Binatek** ficam na área de trabalho. O encerramento aguarda a operação em curso. Se o agente ainda estiver em execução, o atalho pede que aguarde e tente novamente.
6. No site, selecione o notebook listado, clique em **Verificar conexão** e compare a conta e a pasta mostradas. Se trocar de notebook, preserve o histórico SQLite original e revise qualquer campanha interrompida antes de reiniciar. Revogue o notebook anterior no painel.

A instalação usa `%LOCALAPPDATA%\Binatek\Agente`. A credencial do agente é protegida pelo Windows DPAPI no escopo do usuário. O histórico SQLite do agente fica em `%LOCALAPPDATA%\Binatek\Historico`. Guarde esse histórico junto à política de backup, acesso e retenção da equipe.

## Executar um lote

1. Importe o Excel, selecione o modelo correto e confira a prévia. O limite do lote web é de 500 contatos válidos. O modo do agente precisa corresponder aos endereços importados.
2. Clique em **Preparar lote** e, na confirmação, em **Conferir lote**. O agente confronta os contatos com o histórico local, informa os já processados e preserva os bloqueios anteriores.
3. Clique em **Criar rascunho piloto** e confirme a conta e a pasta. Abra o rascunho salvo no Outlook e confira destinatário, assunto, saudação, links e imagens. Marque **Revisei o piloto no Outlook** e clique em **Liberar demais contatos**.
4. Acompanhe progresso, pendências e resultados por linha no site. **Pausar** preserva os rascunhos existentes e permite que a gravação em curso termine. **Retomar** consulta o registro local e, para gravações incertas, procura a chave existente na pasta Rascunhos. Uma gravação incerta sem item correspondente permanece bloqueada para revisão.

## Dados, retomada e registros

- A fila permite uma campanha ativa por conta operadora e vincula cada lote ao agente, perfil, conta, pasta e versão do modelo usados na preparação. A autorização por tarefa vence e é revalidada antes de cada operação no Outlook.
- Cada linha válida tem um ID na fila. O Outlook recebe a chave estável já usada pelo projeto, derivada do modo, da campanha e do destinatário. O histórico SQLite registra a tentativa antes da gravação. Depois de salvar e reabrir, o agente confirma conta, destinatário, assunto e conteúdo. Se perder a confirmação, busca a mesma chave na pasta original antes de prosseguir.
- O Excel é interpretado no navegador. A fila recebe somente nome, e-mail e número de linha válidos, criptografados em repouso com AES-GCM. O conteúdo HTML é gerado no notebook. A fila remove os contatos ao finalizar, revogar, encerrar ou expirar o lote. O prazo de acesso é de 72 horas. A limpeza ocorre no processamento da fila e na rotina diária autenticada da Vercel. O histórico web mantém estado, linha e tentativas. Limites de retenção de backups do PostgreSQL dependem do provedor.
- Os logs operacionais da aplicação registram mensagens genéricas. O histórico local preserva os dados necessários à reconciliação. Restrinja o acesso aos arquivos SQLite e ao notebook.

## Validação antes da campanha real

Depois da validação somente leitura, autorize separadamente as gravações de teste no ambiente escolhido. Teste o pareamento, a criação e a retomada do lote com endereços fictícios. No notebook da Juliana, valide a conta comercial e crie um único rascunho autorizado. Reabra-o e confira conteúdo, assunto, destinatário e pasta. Teste pausa e retomada sem duplicar o rascunho. Libere a planilha real depois dessa conferência.
