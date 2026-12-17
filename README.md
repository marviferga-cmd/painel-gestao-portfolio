# Painel de Gestão v4

Painel único de **Gestão de Pessoas**, **Ordens de Serviço** e **Monitoramento de SLA**, agora com backend próprio e banco relacional:

- **Node.js 22 + Express 5** — API REST e servidor dos arquivos do painel
- **Prisma 6 + PostgreSQL** — esquema relacional com migrações versionadas
- **Frontend em HTML/CSS/JS puro** (mesmo visual da v1), servido pela própria API

## O que mudou em relação à v1

| v1 (Google Sheets / localStorage) | v2 (Prisma + PostgreSQL) |
|---|---|
| Cada gravação **apagava a aba inteira e regravava** tudo — duas pessoas editando ao mesmo tempo perdiam dados | Cada registro é criado/alterado/excluído **individualmente, pelo id** |
| Nomes de pessoas e clientes digitados em cada tabela (erros de digitação, duplicidade) | **Cadastros únicos** de Colaboradores, Clientes, Cargos e Serviços, ligados por chave estrangeira |
| Datas, valores e horas como texto (`"R$ 4.200,00"`, `"+3h20"`) | Datas reais, `DECIMAL(12,2)` para dinheiro e minutos inteiros para o banco de horas |
| "Tempo restante" e "risco" do chamado digitados à mão (ficavam desatualizados) | **Calculados a partir do prazo**; o prazo pode vir do SLA do serviço |
| "Ativos", "OS ativas", "Acompanhamento por responsável" digitados | **Calculados** a partir dos dados (sem duplicação) |
| Eventos presos a "segunda/terça…" (repetiam toda semana) | Eventos com **data e hora reais**; navegar entre semanas mostra eventos diferentes |
| Texto do banco inserido direto no HTML (risco de XSS) | Todo conteúdo é escapado; CSP com Helmet |
| URL do Apps Script aberta para "Qualquer pessoa" | **Login com cadastro e aprovação**, permissões por tela |
| Status livre (qualquer texto) | Listas de status por módulo, validadas no servidor |

## Estrutura

```
painel-gestao/
├── prisma/
│   ├── schema.prisma               → modelo de dados (23 tabelas, chaves UUID)
│   ├── migrations/                 → SQL versionado (aplicado com migrate deploy)
│   ├── seed.js                     → dados de exemplo
│   └── importar-colaboradores.js   → importação de planilha (CSV)
├── src/
│   ├── server.js                   → Express, segurança, login, arquivos estáticos
│   ├── auth.js                     → login, cadastro, convites, sessões, nível de acesso por tela
│   ├── config.js                   → configurações do painel + registro de atividades
│   ├── modules.js                  → definição das telas (colunas, validações, cálculos)
│   ├── crud.js                     → CRUD genérico + listas para os selects
│   ├── db.js                       → Prisma Client (driver pg, sem binário nativo)
│   ├── routes/
│   │   ├── index.js                → monta /api, /meta e tratamento de erros
│   │   ├── dados.js                → /modules e /lookups (tabelas genéricas)
│   │   ├── kanban.js · eventos.js  → quadro de tarefas e agenda
│   │   ├── resumos.js              → indicadores e visão geral (/resumo/*)
│   │   └── admin.js                → usuários, convites, perfis, configurações, histórico, importação
│   └── lib/
│       ├── format.js               → datas, horas, dinheiro, regras de SLA
│       └── http.js                 → validação de UUID e tradução de erros
├── public/
│   ├── index.html · login.html · convite.html
│   ├── css/style.css               → tema claro/escuro e cores de destaque
│   └── js/
│       ├── core/                   → ícones, utilitários, cliente da API, tema, exportação PDF/Excel
│       ├── views/                  → uma tela por arquivo (home, tabela, kanban, agenda, sla, relatórios, admin)
│       └── app.js                  → menu, rotas, busca Ctrl+K, modais e confirmações
├── test/                           → testes unitários (npm test, sem banco)
├── scripts/                        → check.js (sintaxe) e smoke.js (teste da API rodando)
├── .github/workflows/ci.yml        → CI: testes, migrações num Postgres limpo e smoke test
├── Dockerfile · docker-compose.yml · railway.json · render.yaml
└── .env.example
```

Para **adicionar uma coluna** a uma tela: inclua o campo no `schema.prisma`, rode `npm run db:migrate -- --name nome-da-mudanca` e acrescente a coluna em `src/modules.js`. Tabela, filtros, ordenação, exportação e formulário se ajustam sozinhos (`filter: true` cria um filtro para colunas de texto).

**Identificadores.** Todas as tabelas usam UUID (`gen_random_uuid()` no PostgreSQL). A API recusa IDs em outro formato com `400 id inválido`.

## Recursos da interface

- **Visão geral**: indicadores de pessoas, cobertura do contrato, férias, afastamentos, OS, SLA e financeiro, além de uma lista "Precisa de atenção" e dos próximos eventos. Cada bloco só aparece para quem pode ver a tela de origem.
- **Tabelas**: busca, filtros, ordenação por coluna (clique no cabeçalho), paginação (25/50/100), cabeçalho fixo e duplo clique na linha para editar.
- **Busca rápida**: `Ctrl+K` (ou `⌘K`) abre a busca de telas de qualquer lugar.
- **Menu lateral** com grupos recolhíveis (a escolha fica salva no navegador) e trilha de navegação no topo.
- **Confirmações** próprias para ações destrutivas, tema claro/escuro e 6 cores de destaque.

## Rodando localmente

Pré-requisitos: Node 22+ e um PostgreSQL (local ou Docker).

```bash
cp .env.example .env            # ajuste DATABASE_URL
npm install
npm run db:deploy               # cria as tabelas
npm run db:seed                 # opcional: dados de exemplo
npm run dev                     # http://localhost:3000
```

Na primeira vez, abra o painel e use **Criar conta**: em desenvolvimento, o primeiro cadastro de um banco vazio já vira administrador. (Ou defina `ADMIN_EMAIL`/`ADMIN_PASSWORD` no `.env`.)

Sem Postgres instalado? Suba tudo com Docker:

```bash
docker compose up -d --build
docker compose exec app npm run db:seed   # opcional
```

## Testes

```bash
npm run check        # sintaxe de todos os .js
npm test             # regras de negócio (format.js, beforeSave, validações) — não precisa de banco
npm run test:smoke   # com o servidor rodando e o seed aplicado: login, todas as telas, CRUD, histórico, Kanban, sessões
```

O smoke test usa `ADMIN_EMAIL`/`ADMIN_PASSWORD` do `.env` e cria/apaga registros de teste. Não rode em produção.

A cada push, o GitHub Actions roda tudo isso num PostgreSQL limpo e ainda confere se as migrações batem com o `schema.prisma`.

## Deploy

### Opção 1 — Railway (recomendado)

O `railway.json` já configura tudo: build pelo `Dockerfile`, migrações automáticas na inicialização (`npm run start:prod`) e health check em `/healthz`.

1. No [Railway](https://railway.com): **New Project → Deploy from GitHub repo** e escolha este repositório.
2. No mesmo projeto: **+ Create → Database → PostgreSQL**.
3. No serviço do painel, aba **Variables**, adicione:

   | Variável | Valor |
   |---|---|
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (referência ao banco do projeto) |
   | `NODE_ENV` | `production` |
   | `APP_TZ` | `America/Sao_Paulo` |
   | `ADMIN_EMAIL` / `ADMIN_PASSWORD` | conta do primeiro administrador (senha com 8+ caracteres) |
   | `ALLOW_DEMO_RESET` | `false` |

4. Aba **Settings → Networking → Generate Domain** para ter a URL pública (HTTPS).
5. Dados de exemplo (opcional): `railway run npm run db:seed` com a CLI ligada ao projeto.

Pela CLI (`npm i -g @railway/cli`), o equivalente é `railway init`, `railway add --database postgres`, `railway variables --set ...` e `railway up`.

### Opção 2 — Render

1. No Render: **New → Blueprint** e escolha o repositório. O `render.yaml` cria o banco PostgreSQL e o serviço web.
2. Informe `ADMIN_EMAIL` e `ADMIN_PASSWORD` quando o Render pedir.
3. Para dados de exemplo, abra o **Shell** do serviço e rode `npm run db:seed`.

### Opção 3 — Docker em qualquer servidor/VM

```bash
docker build -t painel-gestao .
docker run -d -p 3000:3000 \
  -e DATABASE_URL="postgresql://usuario:senha@host:5432/painel" \
  -e ADMIN_EMAIL=voce@empresa.com -e ADMIN_PASSWORD=troque-esta-senha \
  painel-gestao
```

O contêiner aplica as migrações ao iniciar e expõe `/healthz` para o health check.

## Variáveis de ambiente

| Variável | Para que serve |
|---|---|
| `DATABASE_URL` | Conexão PostgreSQL (obrigatória) |
| `PORT` | Porta HTTP (padrão 3000; as plataformas definem sozinhas) |
| `APP_TZ` | Fuso para "hoje" em vencimentos e prazos (padrão `America/Sao_Paulo`) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NOME` | Conta do administrador inicial, criada se não existir. **Obrigatório em produção.** A senha só vale na criação. |
| `ALLOW_DEMO_RESET` | `true` mostra o botão "Restaurar dados de exemplo" (apaga o banco). Use `false` em produção. |
| `PLANILHA_TOKEN` | Chave do computador que envia a planilha da *Planilha ao vivo* (veja abaixo) |
| `MS_TENANT_ID` / `MS_CLIENT_ID` / `MS_CLIENT_SECRET` | Aplicativo do Azure AD, se a *Planilha ao vivo* for ler direto do SharePoint |
| `PLANILHA_URL` ou `PLANILHA_SITE` + `PLANILHA_CAMINHO` | Onde está o Excel no SharePoint |
| `PLANILHA_ARQUIVO` | `.xlsx` local, para testar a tela sem SharePoint |
| `PLANILHA_ABA` / `PLANILHA_INTERVALO` | Aba aberta por padrão e segundos entre verificações (padrão 60) |

Nome do painel, cor, cadastro público, perfil padrão e validade dos convites ficam no banco e são alterados pela tela *Administração → Configurações*.

## API

| Método | Rota | Descrição |
|---|---|---|
| GET | `/api/meta` | Módulos, colunas e opções (o frontend monta as telas a partir disso) |
| GET | `/api/modules/:modulo` | Lista registros (já com campos calculados) |
| POST / PUT / DELETE | `/api/modules/:modulo[/:id]` | Cria, altera ou exclui um registro |
| GET | `/api/lookups/:lista` | Opções dos selects (`colaboradores`, `clientes`, `servicos`, `cargos`, `ordens`, `faturas`) |
| GET / POST / PATCH / DELETE | `/api/kanban/...` | Quadro Kanban |
| GET / POST / DELETE | `/api/eventos` | Agenda (`?de=ISO&ate=ISO`) |
| GET | `/api/resumo/geral` · `/os` · `/clientes` · `/sla` · `/alertas` | Visão geral e indicadores calculados |
| POST | `/api/auth/login` · `/cadastro` · `/logout` · `/senha` | Sessão e conta do usuário |
| GET | `/api/auth/config` | Nome, cor e se o cadastro público está aberto (usado no login) |
| GET / POST | `/api/auth/convite[/:token]` | Valida o link e define a senha (convite ou redefinição) |
| GET / POST / PATCH / DELETE | `/api/admin/usuarios[/:id]` · POST `/convite` · POST `/:id/link` | Usuários e convites (só admin) |
| GET / POST / PUT / DELETE | `/api/admin/perfis[/:id]` | Perfis de acesso (só admin) |
| GET / PUT | `/api/admin/config` | Configurações do painel (só admin) |
| GET | `/api/admin/atividades?tela=&antes=` | Histórico de alterações (só admin) |
| GET | `/api/planilha?aba=&filtros=&atualizar=1` | Planilha ao vivo: indicadores, registros e métricas de cada coluna |
| GET | `/api/planilha/eventos` | Eventos (SSE) avisando que chegou uma versão nova |
| POST | `/api/planilha/arquivo` | Admin envia o .xlsx pela tela |
| GET / POST | `/api/planilha/envio` | Computador de envio (chave `PLANILHA_TOKEN`): versão atual / novo arquivo |
| GET | `/healthz` | Verifica servidor e banco |

## Planilha ao vivo

A tela *Geral → Planilha ao vivo* acompanha um Excel do SharePoint e se atualiza sozinha, na hora, quando ele muda (eventos SSE). **Nada da planilha é gravado no banco**: fica só em memória.

Se o arquivo tiver um quadro de indicadores (colunas *Indicador*, faixas de *Meta*/*Pontuação*, *Valor atingido* e *Pontuação aplicada*, como uma aba de IMR), ele aparece no topo: um cartão por indicador com valor, meta, pontos e situação (na meta, atenção, fora da meta), agrupados por serviço, mais os totais e o abatimento.

Abaixo, o detalhamento de qualquer aba. O cabeçalho é encontrado mesmo fora da linha 1, com células mescladas ou em duas linhas. Cada coluna é uma questão e ganha métricas conforme o tipo detectado:

| Tipo | Quando | Métricas |
|---|---|---|
| Escolha | poucas respostas diferentes (ex.: Sim/Não, notas de 1 a 5) | quantidade e % de cada resposta |
| Múltipla escolha | respostas separadas por `;` (padrão do Microsoft Forms) | quantidade e % de cada opção |
| Número | valores numéricos | média, mediana, soma, mínimo e máximo |
| Percentual / Tempo | células com formato `%` ou `h:mm:ss` | as mesmas, já formatadas |
| Data | datas | primeira, última e registros por mês |
| Texto livre | respostas abertas | preenchidas e diferentes |

Clicar numa resposta filtra todas as questões por ela.

**Envio pelo OneDrive (padrão, sem Azure)**

1. No servidor, configure `PLANILHA_TOKEN` com uma chave longa e aleatória.
2. No computador que tem a pasta do SharePoint sincronizada pelo OneDrive, crie `.env.agente` na pasta do projeto (`PAINEL_URL`, `PLANILHA_TOKEN`, `PLANILHA_LOCAL` e, se `PLANILHA_LOCAL` for uma pasta, `PLANILHA_PADRAO`; veja `.env.example`).
3. Rode `npm run planilha:enviar`. O script envia na hora em que o arquivo muda, confere a cada 5 s e, a cada 30 s, pergunta ao painel qual versão ele tem (se o servidor reiniciou, reenvia sozinho). Log em `%TEMP%\painel-planilha.log`.
4. Para iniciar junto com o Windows, coloque um atalho na pasta *Inicializar* (`shell:startup`).

O atraso total é o do OneDrive trazer a alteração do SharePoint para o computador (em geral segundos) mais 1–2 s. Com o computador desligado, a tela mostra a última versão recebida e avisa que está sem contato. Admins também podem enviar o .xlsx pela própria tela.

**Leitura direta pelo Microsoft Graph (opcional, Azure AD / Entra ID)**

1. Registre um aplicativo e crie um *client secret*.
2. Dê a permissão de **aplicativo** `Sites.Selected` do Microsoft Graph (com consentimento do administrador) e libere leitura no site da planilha:
   `POST https://graph.microsoft.com/v1.0/sites/{site-id}/permissions` com `{"roles":["read"],"grantedToIdentities":[{"application":{"id":"<client-id>","displayName":"Painel de Gestão"}}]}`.
   Alternativa mais ampla: `Files.Read.All` ou `Sites.Read.All`.
3. Preencha `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET` e o local do arquivo:
   - com `Sites.Selected`, prefira `PLANILHA_SITE` (`empresa.sharepoint.com:/sites/Equipe`) + `PLANILHA_CAMINHO` (caminho dentro da biblioteca *Documentos*);
   - com permissões amplas, basta o link de compartilhamento em `PLANILHA_URL`.

Sem essas variáveis, a tela mostra o que falta configurar. Quem pode vê-la é definido em *Perfis de acesso*, como nas demais telas.

## Acesso de colaboradores

**Convite (recomendado).** Em *Administração → Usuários e convites → Convidar colaborador*, escolha o colaborador já cadastrado (nome e e-mail vêm sozinhos) ou digite os dados, defina o acesso e clique em *Criar convite*. O painel gera um link para a pessoa criar a própria senha, com botões para copiar, enviar por e-mail ou WhatsApp. O link vale por alguns dias (configurável), serve uma única vez e não fica salvo: se perder, gere outro.

**Cadastro público.** Opcional (liga/desliga em *Configurações*). A pessoa cria a conta na tela de login e espera a aprovação; ao aprovar, o admin escolhe o acesso, ou o *perfil padrão* é aplicado.

**O que cada pessoa pode fazer.** Cada tela tem um nível por usuário:

| Nível | Efeito |
|---|---|
| Nenhum | A tela não aparece no menu e a API recusa o acesso |
| Ver | Abre a tela, filtra e exporta CSV, mas não cria, altera, exclui nem move cards |
| Editar | Acesso completo à tela |

Telas calculadas (relatórios, indicadores, dashboards) só aceitam *Ver*. Administradores editam tudo e são os únicos que veem a Administração.

**Perfis de acesso.** Modelos reutilizáveis (vêm prontos: *Gestão de Pessoas (RH)*, *Operação e Atendimento*, *Financeiro* e *Consulta*). Quem usa um perfil acompanha as mudanças nele na hora; mexer na matriz de uma pessoa transforma o acesso dela em *personalizado*. Excluir um perfil não tira acesso de ninguém: as pessoas ficam com uma cópia das mesmas permissões.

**Outros recursos.** Bloquear (desconecta na hora), gerar link de nova senha, promover administrador (o sistema nunca fica sem um admin ativo), histórico de quem criou/alterou/excluiu cada registro e configurações de nome, subtítulo e cor de destaque do painel.

**Segurança.** Senhas com scrypt; sessão em cookie `HttpOnly` de 7 dias; no banco ficam só os hashes SHA-256 dos tokens de sessão e de convite; limite de tentativas por IP guardado no banco (vale entre reinícios e com mais de uma instância; no login só contam as senhas erradas); trocar a senha desconecta os outros dispositivos.

**Tabelas.** Clique no cabeçalho para ordenar (crescente → decrescente → original). Cada tela carrega até 2000 registros; acima disso, a contagem avisa.

**Exportar (PDF ou Excel).** O botão *Exportar*, no topo, aparece em toda tela com dados (cadastros, Kanban, relatórios, indicadores, SLA, agenda, usuários, perfis e histórico) e baixa exatamente o que está na tela, com filtros e ordenação:
- **PDF** — cabeçalho com o painel e a seção, filtros aplicados, indicadores-resumo e a tabela, paginado (A4, deitado quando há muitas colunas).
- **Excel (.xlsx)** — mesmos dados, com dinheiro, números e datas como valores de verdade (dá para somar e filtrar), cabeçalho congelado e filtro automático.

Os arquivos são gerados no navegador (jsPDF e ExcelJS, servidos pelo próprio painel em `/vendor`, carregados só no primeiro uso). 

## Regras de SLA

Chamados abertos são classificados pelo tempo até o prazo: **Atrasado** (venceu), **Crítico** (< 4 h), **Atenção** (< 24 h) e **No prazo**. Ao concluir, o chamado vira "Concluído no prazo" ou "Concluído com atraso". Os limites ficam em `src/lib/format.js` (`SLA_LIMITES`).

## Importando colaboradores de planilha

No Excel, salve a planilha como **CSV UTF-8** e rode:

```bash
npm run db:importar -- equipe.csv --dominio stf.jus.br --simular   # confere sem gravar
npm run db:importar -- equipe.csv --dominio stf.jus.br             # grava
```

Ou, mais simples: na tela *Colaboradores*, botão **Importar planilha** (só administradores), que mostra quantos serão criados e atualizados antes de gravar.

Cabeçalhos reconhecidos (com ou sem acento): Nome / Nome completo, Matrícula, Login, E-mail, Setor / Lotação, Função, Ramal, Celular / Tel. Celular, Nascimento / Dt. Nascimento, Formação / Curso, Home Office, Situação da vaga. Quem já existe (mesma matrícula, login ou e-mail) é atualizado; os demais são criados. `--dominio` monta o e-mail como `login@dominio` quando a planilha não tem e-mail. Para gravar no banco do Railway, use a `DATABASE_PUBLIC_URL` do serviço Postgres como `DATABASE_URL`.

## Migrando os dados da planilha da v1

Os cadastros mudaram de formato (ex.: o nome do colaborador agora é uma referência ao cadastro). O caminho mais seguro é cadastrar primeiro **Colaboradores, Cargos, Clientes e Serviços** pelo painel e depois lançar os demais registros; para volumes grandes, exporte as abas em CSV e importe com `psql \copy` após converter os nomes em ids.
