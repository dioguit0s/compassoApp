# Conector do Claude (MCP)

O Compasso tem um servidor MCP em `/mcp`, dentro da própria API, que deixa o Claude (claude.ai,
desktop, celular e Claude Code) ler e mexer no seu calendário. A entrada é por OAuth, com o e-mail
e a senha do Compasso. As decisões estão no
[ADR-0020](adr/0020-conector-mcp-para-o-claude.md).

| O quê | Onde |
|---|---|
| URL do conector | `https://compasso.homelab-server.space/mcp` |
| Metadados do recurso | `/.well-known/oauth-protected-resource/mcp` |
| Metadados do servidor de autorização | `/.well-known/oauth-authorization-server` |
| Registro, autorização, token | `/oauth/register`, `/oauth/authorize`, `/oauth/token` |
| Código | `apps/api/src/mcp/` (OAuth, rota, ferramentas), `apps/api/src/v1/operacoes.ts` (lógica) |

## Subir no servidor

Nada muda no compose nem no túnel: o hostname público já entrega tudo à API.

1. **Merge na `main`.** O push dispara a esteira da API ([deploy.md](deploy.md)): constrói a
   imagem, aplica as migrações **0023 e 0024** (colunas novas em `api_tokens` e funções) e troca o
   container. As migrações são aditivas: se for preciso voltar, a imagem anterior funciona sobre o
   banco migrado.
2. **Conferir de fora** (no 4G, ou de qualquer máquina fora de casa):

   ```bash
   curl -i https://compasso.homelab-server.space/mcp -X POST -d '{}'
   ```

   Tem de responder `401` com o cabeçalho
   `www-authenticate: Bearer resource_metadata="https://compasso.homelab-server.space/.well-known/oauth-protected-resource/mcp", ...`.

   ```bash
   curl https://compasso.homelab-server.space/.well-known/oauth-authorization-server
   ```

   Tem de devolver um JSON com `"issuer": "https://compasso.homelab-server.space"`. Se o `issuer`
   vier com `http://` ou outro host, falta `URL_PUBLICA` no ambiente da API (o compose já passa).
3. **Cloudflare.** O Claude chama a partir dos servidores da Anthropic, não do seu navegador. Se o
   hostname tiver Cloudflare Access, Bot Fight Mode ou regra de WAF que desafie robôs, o Claude
   não passa: libere pelo menos `/mcp`, `/.well-known/*` e `/oauth/*`. Sem nada disso configurado
   (o padrão do túnel), não há o que fazer.

Variável opcional na API (`~/compasso/api.env`): `MCP_REDIRECT_URIS`, lista separada por vírgula
dos endereços de retorno aceitos. Padrão: `https://claude.ai/api/mcp/auth_callback`. O loopback do
Claude Code (`http://localhost:<porta>/...`) é sempre aceito.

## Adicionar no Claude

1. No Claude (web ou desktop): **Configurações → Conectores → Adicionar conector personalizado**
   (em alguns planos o menu aparece como "Plugins" ou "Personalizar"; o nome muda com as versões
   do app).
2. Nome: `Compasso`. URL: `https://compasso.homelab-server.space/mcp`. Deixe a autenticação em
   OAuth, sem preencher client ID nem segredo (o Claude se registra sozinho).
3. **Conectar.** Abre a página do Compasso: e-mail, senha e, marcada por padrão, a caixa
   "Permitir também criar, editar e concluir". Desmarque para dar só leitura.
4. Pronto. Numa conversa, ative o conector e peça, por exemplo: "o que eu tenho amanhã no
   Compasso?", "acha a prova de cálculo e passa pra 10h", "cria uma tarefa de 3 de esforço, mente,
   estudar para a prova, prazo sexta".

No celular, o conector adicionado na web já vale. No Claude Code:
`claude mcp add --transport http compasso https://compasso.homelab-server.space/mcp` e depois
`/mcp` para entrar.

## O que o Claude pode fazer

| Ferramenta | Escopo | O que faz |
|---|---|---|
| `compasso_listar_agenda` | leitura | Eventos, aulas e tarefas com prazo num intervalo (até 366 dias), com repetição expandida |
| `compasso_listar_tarefas` | leitura | Tarefas que não se repetem, com ou sem prazo |
| `compasso_buscar` | leitura | Procura no título e nas observações, em qualquer data |
| `compasso_ver_item` | leitura | Detalhes: regra de repetição, lembretes, esforço, próximas ocorrências |
| `compasso_criar_evento` | escrita | Evento com horário ou de dia inteiro; avisa conflitos |
| `compasso_criar_tarefa` | escrita | Tarefa com esforço e atributo obrigatórios |
| `compasso_editar_item` | escrita | Título, observações, horário, prazo, esforço/atributos, lembretes; numa série, um dia só com `occurrence_date` |
| `compasso_concluir_tarefa` | escrita | Marca como feita (credita o XP uma vez) |

Fica no app: apagar, mover a série inteira, mudar a regra de repetição, desfazer conclusão, aulas e
grade, rotina e afazeres. As regras são as da Luna ([luna.md](luna.md)): tarefa sem esforço e
atributo é recusada, esforço congelado não muda, tudo em horário de São Paulo.

O que o Claude cria ou edita chega aos celulares no próximo sync, como qualquer escrita do
servidor.

## Ver e revogar a conexão

No app: **Perfil → Configurações → Luna (assistente de voz)**. A conexão aparece como
"Conector MCP (Claude)" na lista de tokens; **Revogar** desconecta o Claude na hora (ele pede para
entrar de novo). Trocar a senha também desconecta.

- O acesso do Claude dura 1 hora e é renovado sozinho; sem uso por 90 dias, a conexão expira e sai
  da lista.
- Cada vez que você remove e adiciona o conector de novo, nasce outra conexão. Revogue as antigas
  na lista; com 10 tokens ativos, a página de entrada avisa e não conecta.

## Quando algo dá errado

| Sintoma | Causa provável |
|---|---|
| O Claude diz que não alcança o servidor | Túnel fora do ar, ou Cloudflare desafiando o robô (passo 3) |
| A página de entrada diz "O Claude não se registrou direito" | Endereço de retorno fora de `MCP_REDIRECT_URIS` (o Claude mudou o callback?) |
| "Muitas tentativas" | Cinco senhas erradas no e-mail em 15 min, o mesmo limite do app |
| Conectou, mas sem as ferramentas de escrita | A caixa de escrita estava desmarcada: revogue no app e conecte de novo |
| Funcionava e parou | Conexão revogada, senha trocada ou 90 dias sem uso: conecte de novo |

Os erros das ferramentas voltam para o Claude com o código e a mensagem da `/api/v1`
(`validation_error`, `not_found`, `conflict`), e ele costuma corrigir o pedido sozinho.

## Testes

`apps/api/test/mcp.test.ts` cobre o fluxo inteiro como o Claude faz (registro, página de entrada,
PKCE, troca do código, renovação com rotação, vencimento, revogação no app), o cliente MCP oficial
pela rede e em JSON-RPC cru na revisão 2025-06-18, e cada ferramenta.
