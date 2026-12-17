# Compasso

Calendário principal + registrador de esforço, num único app. Compasso junta o compromisso que
você tem que cumprir e a tarefa pela qual você ganha pontos na mesma tela, disputando as mesmas
horas — porque um app de tarefa que ignora a agenda mente sobre o tempo disponível.

## O que é

- **Calendário primário**, não um complemento ao Google Calendar.
- **Camada de medição**: toda tarefa carrega uma estimativa de esforço declarada antes da execução,
  distribuída entre 5 atributos de vida — **Corpo, Mente, Ofício, Casa, Social**.
- **Camada econômica**: concluir tarefas gera moeda; a moeda compra recompensas reais cadastradas
  pelo próprio usuário.
- **Sem punição**: sem decaimento de atributo, sem streak, sem penalidade por atraso. A única
  consequência de não fazer algo é não ganhar nada por aquilo.

## Status

✅ **Todas as fases do [roadmap](docs/roadmap.md) concluídas (F0 a F10 e a Luna), em uso real
desde 2026-09-25.** Calendário offline-first com recorrência, lembretes locais, importação
do Google Calendar, grade acadêmica, gamificação (esforço, XP, radar) e economia (moedas,
recompensas). API no servidor doméstico, exposta pelo túnel; a F9 (calibração) manteve os números da
especificação.

**Validado no emulador Android (2026-09-23):** o mecanismo de F0 a F8 — sync offline e LWW com
dois clientes, calendário e fuso fixo, recorrência, lembretes com modo avião/tela bloqueada/app
fechado/reboot, tarefa de background, importação de ICS, grade, gamificação, economia, foto,
lixeira, sair da conta, tema escuro e fonte grande. 15 correções em commits `fix:` (lista em
`TASKS.md`). Falta: uso real e o servidor doméstico com túnel.

**Redesign "Compasso em códice" (2026-09-23, branch `feat/redesign`):** todas as telas no visual
do protótipo RPG — pergaminho, Cinzel e Archivo, dourado, cores por atributo, diálogo próprio no
lugar do `Alert` nativo. Tema único (o escuro saiu; temas estão fora do escopo, §3).

**F10 — abrir para os amigos (2026-09-23):** e-mail e senha, cadastro por código de convite,
sessão revogável por aparelho, troca de senha e APK de release gerado localmente
([ADR-0008](docs/adr/0008-senha-propria-convite-e-sessao-por-aparelho.md)). Atributos e régua
fixos para todos (ADR-0009); backup continua só no servidor (ADR-0010). A API ainda não está no
túnel.

**Atualizações automáticas (2026-09-29):** o bundle JS chega aos celulares por OTA própria
(`expo-updates` contra a API), publicada pelo runner a cada push na `main`. Um APK novo, quando há
mudança nativa, é instalado pelo próprio app com um toque
([ADR-0013](docs/adr/0013-atualizacoes-do-app-pelo-proprio-servidor.md)). Desde 2026-10-07 o
runner também gera e assina esse APK, que entra no ar com um clique de aprovação do autor
([ADR-0016](docs/adr/0016-apk-gerado-no-runner-com-aprovacao.md)).

**Novidades das atualizações (2026-10-06):** cada commit do app traz, no trailer `Novidade:`, o
texto para quem usa. A página de download, o feed `/novidades.xml` e o próprio app mostram o que
mudou em cada publicação
([ADR-0014](docs/adr/0014-novidades-das-atualizacoes-escritas-nos-commits.md)).

## Estrutura

```
compasso/
├── apps/
│   ├── api/                          # API Node (Hono + Drizzle + PostgreSQL)
│   └── mobile/                       # app Expo (development build) com SQLite local
├── packages/
│   └── core/                         # lógica pura compartilhada: IDs, invariantes, sync, datas
├── deploy/                           # compose de produção, deploy.sh e manutencao.sh (ADR-0011)
├── .github/workflows/api.yml         # esteira: verifica e faz deploy no homeserver
├── .github/workflows/app.yml         # esteira do app: verifica, publica o OTA ou gera o APK (ADR-0013, ADR-0016)
├── CLAUDE.md                         # instruções do Claude Code: quando continuar e quando parar
├── TASKS.md                          # checklist persistente para tarefas longas do Claude
├── .claude/commands/                 # comandos do projeto: /revisar-diff, /auditoria
└── docs/
    ├── especificacao-tecnica-v1.md   # o que vai ser construído: escopo, modelo de dados,
    │                                 # arquitetura, regras de gamificação e decisões
    ├── roadmap.md                    # em que ordem construir: fases, critérios de saída
    ├── desenvolvimento.md            # como rodar, testar e evoluir o schema
    ├── sincronizacao.md              # como a F1 implementou o protocolo da §6.6
    ├── notificacoes.md               # lembretes locais e importação de ICS (F4)
    ├── deploy.md                     # esteira de deploy, instalação, backup e restauração
    ├── luna.md                       # integração com a assistente de voz (/api/v1, curl)
    ├── claude-mcp.md                 # conector do Claude (MCP + OAuth em /mcp): subir e conectar
    ├── guia-opus-5-5.md              # como pedir, revisar e usar comandos com o Opus 5.5
    └── adr/                          # decisões isoladas e datadas, com as alternativas
```

## Stack

- **Client**: React Native / Expo SDK 57 (development build), Expo Router, SQLite local via
  `expo-sqlite` + Drizzle (offline-first)
- **API**: Node.js 22, Hono, zod
- **Banco**: PostgreSQL com Drizzle, migrações versionadas e Row-Level Security
  ([ADR-0001](docs/adr/0001-postgresql-em-vez-de-mongodb.md), [ADR-0002](docs/adr/0002-ferramentas-e-convencoes-da-fundacao.md))
- **Infra**: servidor doméstico, Docker Compose com deploy por GitHub Actions (runner
  self-hosted), exposto via Cloudflare Tunnel ([ADR-0011](docs/adr/0011-deploy-em-docker-com-runner-self-hosted.md))

## Começar

```sh
npm install
npm run lint && npm run typecheck && npm test   # os testes sobem um PostgreSQL descartável sozinhos
```

O resto — banco de desenvolvimento, conta, app no aparelho — está em
[`docs/desenvolvimento.md`](docs/desenvolvimento.md).

## Pilares de design

1. **Não-punitivo** — progresso medido por janela de 30 dias, não por streak.
2. **Moeda lastreada em esforço**, não em tempo.
3. **Radar de 5 atributos** como resposta visual a "estou negligenciando alguma área?".
4. Estética de fantasia medieval / D&D (tavernas, exploradores, cartógrafos) como camadas de
   apresentação sobre as mesmas regras.

## Onde ler primeiro

A especificação em [`docs/especificacao-tecnica-v1.md`](docs/especificacao-tecnica-v1.md) é a
fonte de verdade atual. Ela é dividida em seções normativas (marcadas `DECIDIDO`) e propostas
sujeitas a revisão (marcadas `PROPOSTA`), além de uma seção final de questões em aberto — vale
começar por ali para saber o que ainda está em jogo antes de qualquer decisão de código.

As decisões que foram revistas depois da especificação inicial vivem em
[`docs/adr/`](docs/adr/), uma por arquivo, com as alternativas descartadas e o motivo. Quando um ADR
e a especificação divergirem, o ADR é mais recente.

## Próximos passos

Nenhum do roadmap: todas as fases foram concluídas e validadas. Continua em aberto, sem prazo, a
questão "grade versus RRULE" (seção 10 da especificação).
