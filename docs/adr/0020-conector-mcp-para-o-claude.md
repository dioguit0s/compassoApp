# ADR-0020: Conector MCP para o Claude, com OAuth próprio, na API

- **Data:** 2026-12-17
- **Status:** aceito
- **Envolvidos:** Diogo (autor, pedido e caminho técnico), Claude Code (modelo, registro e
  implementação)

> O número 0020 apareceu antes num ADR das agendas do Google por link iCal, numa branch que nunca
> chegou à `main` e foi revertida em `da60619`. Este é outro assunto.

## Contexto

O autor quer que o Claude (claude.ai, desktop e celular) leia e mexa no calendário do Compasso:
listar eventos e tarefas por intervalo, buscar, ver detalhes, criar e editar. O caminho escolhido
pelo autor: um servidor MCP remoto (Streamable HTTP) junto da API, no homeserver, exposto em HTTPS
pelo túnel da Cloudflare, com OAuth 2.1 (descoberta de metadados e registro dinâmico de cliente),
adicionado em Configurações → Conectores → Adicionar conector personalizado colando a URL.

O que o Claude exige de um conector personalizado (documentação de conectores do Claude,
consultada em 2026-12-17; o texto da especificação do MCP não pôde ser lido nesta sessão):

- URL pública em HTTPS na porta 443; o Claude chama a partir dos IPs da Anthropic;
- `401` com `WWW-Authenticate: Bearer resource_metadata=...` e os metadados do recurso
  (RFC 9728), cujo `resource` é a URL como a pessoa colou; metadados do servidor de autorização
  (RFC 8414) com `code_challenge_methods_supported: ["S256"]`;
- registro dinâmico (RFC 7591) a cada conexão nova; endereço de retorno
  `https://claude.ai/api/mcp/auth_callback` (o Claude Code usa loopback, em porta qualquer);
- `resource` (RFC 8707) na autorização e no token; corpo do token em
  `application/x-www-form-urlencoded`;
- refresh token para manter a pessoa conectada, rotacionado em cliente público, e `invalid_grant`
  quando ele morre. O Claude renova ao receber 401 e um pouco antes do vencimento.

Já existia uma porta para assistentes: a `/api/v1` da Luna ([ADR-0012](0012-api-v1-para-a-assistente-de-voz-luna.md)),
com token de serviço, escopos `agenda:read`/`agenda:write` e as regras de criação. Ela não tem
busca, detalhe nem edição, e o token dela é colado à mão, sem OAuth.

O histórico pesou em duas coisas. A sincronização com o Google por link iCal foi revertida
(`da60619`) porque dependia de um recurso que a conta do serviço não oferece; aqui nada depende de
terceiro além do próprio Claude. E aquela branch tinha corrigido, de passagem, o carimbo da escrita
do servidor (`max(agora, anterior + 1 ms)`), correção que se perdeu na reversão e que a edição pelo
Claude volta a precisar.

## Alternativas consideradas

| Opção | Problema |
|---|---|
| Processo separado para o MCP, chamando a `/api/v1` por HTTP | Mais um container, mais um token entre os dois, e busca, detalhe e edição teriam de entrar na `/api/v1` só para o MCP consumir |
| Só token colado à mão (sem OAuth) | O Claude na web não tem onde colar um Bearer fixo num conector personalizado; o pedido é OAuth com registro dinâmico |
| OAuth delegado a um provedor (Cloudflare Access, Auth0) | Conta e configuração fora do repositório, e o login deixa de ser a senha do Compasso (ADR-0008) |
| Tabela de clientes para o registro dinâmico | O Claude registra um cliente a cada conexão; a tabela só cresce. O `client_id` assinado ou codificado resolve sem estado |
| Access token sem prazo (como o da Luna), sem refresh | A documentação do Claude pede refresh e renova antes do vencimento; sem `expires_in`, o comportamento não está garantido |
| Tabela nova só para as conexões OAuth | Elas não apareceriam na lista do app nem cairiam com a troca de senha sem mexer no app e nas funções; `api_tokens` já faz as duas coisas |
| Editar o horário da série inteira | Mover a âncora da série desloca as datas dos desvios já feitos (ADR-0004); no app, a edição da série é uma tela com essas consequências à vista |

## Decisão

1. **No mesmo processo da API**, em `/mcp`, com o SDK oficial (`@modelcontextprotocol/server`,
   v2) atrás do Hono: sem sessão, uma instância do servidor MCP por requisição, presa à conta e aos
   escopos do token. Serve as revisões 2025 do protocolo (o que o Claude fala) e a 2026-07-28. Nada
   muda no compose nem no túnel: o hostname público já leva tudo à API.
2. **As operações são as da Luna.** A lógica da `/api/v1` saiu de `v1/rotas.ts` para
   `v1/operacoes.ts`, que as duas portas chamam. O contrato da `/api/v1` não mudou (os testes dela
   passam iguais). Entram ali as operações novas: busca em todos os itens (título e observações,
   sem janela de datas), detalhe (regra de repetição em português, esforço, congelamento, próximas
   ocorrências) e edição.
3. **Ferramentas** (`compasso_*`): `listar_agenda`, `listar_tarefas`, `buscar`, `ver_item`
   (escopo `agenda:read`); `criar_evento`, `criar_tarefa`, `editar_item`, `concluir_tarefa`
   (`agenda:write`). Só as do escopo concedido são listadas. Respostas em JSON, com `now` na agenda
   para o modelo resolver datas relativas. Erros voltam como resultado de ferramenta, com o código
   e a mensagem da `/api/v1`.
4. **Edição** pelo mesmo caminho do servidor que já existia (`itens.editar` e
   `ocorrencias.registrar`, §6.3): `esquemaItem`, CHECK do banco e congelamento do esforço
   (ADR-0006) valem. Numa série, sem `occurrence_date` mudam título, observações, lembretes,
   esforço e atributos da série; com `occurrence_date`, título, observações e horário daquele dia
   (o desvio da ADR-0004). Mover a série inteira, mudar a regra, apagar e desfazer conclusão ficam
   no app. Aulas não são editáveis.
5. **Carimbo da escrita do servidor:** `updated_at = max(agora, anterior + 1 ms)` em `editar`,
   `adiar` e `ocorrencias.registrar`, a mesma regra da edição no aparelho. Sem ela, um celular com
   o relógio adiantado que acabou de mexer no item recusaria a versão do Claude no pull.
6. **OAuth 2.1 próprio**, em `mcp/oauth.ts`:
   - descoberta em `/.well-known/oauth-protected-resource[/mcp]` e
     `/.well-known/oauth-authorization-server`; o emissor é `URL_PUBLICA`;
   - registro em `/oauth/register`, sem tabela: o `client_id` é `compasso.` + os endereços de
     retorno codificados, conferidos contra a lista permitida a cada uso. Aceitos:
     `https://claude.ai/api/mcp/auth_callback` (configurável em `MCP_REDIRECT_URIS`) e loopback
     `http://localhost`/`127.0.0.1` (Claude Code). Cliente sempre público (`none`);
   - `/oauth/authorize`: página com e-mail e senha do Compasso, no visual do site, que divide os
     limites de tentativa com `/auth/entrar` (ADR-0008); uma caixa marcada concede a escrita.
     PKCE S256 obrigatório; `resource`, quando vem, tem de ser a URL do `/mcp`. Os códigos vivem 5
     minutos, em memória, e valem uma vez;
   - `/oauth/token`: `authorization_code` e `refresh_token`. Access token de 1 hora; refresh de 90
     dias, trocado a cada renovação junto com o access (o antigo morre na hora).
7. **As conexões são tokens de serviço** em `api_tokens` (migrações 0023 e 0024): colunas
   `expires_at`, `refresh_hash` e `refresh_expires_at`; `resolver_sessao` passa a recusar token
   vencido; `emitir_token_oauth` e `renovar_token_oauth` são SECURITY DEFINER, como as outras
   (ADR-0002). Consequência: a conexão aparece no app em Configurações → Luna como "Conector MCP
   (Claude)", é revogada pelo mesmo botão, conta no teto de 10 e cai quando a senha muda.
8. **Limites:** 120 chamadas por minuto por token no `/mcp`; registro (30 por 15 min) e token
   (60 por minuto) por IP. `Origin` de outro site é recusado no `/mcp`.

## Consequências

- O Diogo adiciona o conector colando `https://compasso.homelab-server.space/mcp`, entra com o
  e-mail e a senha do Compasso, e o Claude passa a ler e escrever na conta dele. Os amigos podem
  fazer o mesmo com as próprias contas: o OAuth e o RLS separam.
- Os dados do calendário que o Claude lê vão para a Anthropic como contexto da conversa. É escolha
  de quem conecta, conta por conta.
- Sem atualização do app: a API nova funciona com o APK de hoje, e a conexão aparece na tela da
  Luna, cujo título não muda. Sem `Atualizacao-obrigatoria`.
- Reconectar no Claude cria outra conexão; a anterior fica na lista do app até ser revogada ou
  passar 90 dias sem uso (aí sai da lista sozinha). Com 10, a página de autorização avisa.
- Reiniciar a API no meio de uma autorização invalida o código: é só tentar de novo.
- O token do Claude também alcança a `/api/v1`, como o da Luna: é a mesma conta e os mesmos
  escopos.
- Criação pelo Claude não usa `Idempotency-Key`: uma repetição da mesma chamada pelo cliente
  criaria o item duas vezes. Não foi observado; se acontecer, entra uma chave derivada.
- O protocolo MCP e o SDK mudam rápido. O SDK v2 é recente; a negociação com as revisões 2025 é
  coberta por teste, mas a conexão com o Claude de verdade só se confirma no servidor.
