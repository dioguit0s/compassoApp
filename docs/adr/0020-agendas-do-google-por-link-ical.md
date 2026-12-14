# ADR-0020: Agendas do Google acompanhadas pelo link iCal, só leitura

- **Data:** 2026-12-14
- **Status:** aceito
- **Envolvidos:** Diogo (autor, pedido e decisões de produto), Claude Code (modelo, registro e
  implementação)

## Contexto

A especificação diz que o Compasso **substitui** o Google Calendar e não convive com ele (§2), põe
"sincronização contínua com calendários externos" entre os não-objetivos da v1 e escolheu a
importação única de ICS em vez de sincronização (§6.5). A premissa era que o autor era dono de
toda a própria agenda.

Isso deixou de valer: a agenda do serviço é do Google Workspace da empresa, os compromissos são
marcados lá por outras pessoas, e o autor não pode abandoná-la. O pedido: os eventos de uma ou
mais agendas do Google (contas diferentes) aparecem no Compasso e se atualizam sozinhos. O autor
conferiu que a conta do serviço oferece o **"Endereço secreto no formato iCal"**.

O que a decisão da §6.5 queria evitar continua valendo: sincronização **bidirecional** traz
conflito, exclusão propagada e tokens que expiram, e tira do Compasso a posse do dado.

## Alternativas consideradas

| Opção | Problema |
|---|---|
| Manter só a importação única | Não atende: a agenda do serviço muda todo dia, e reimportar à mão não acontece |
| Google Calendar API com OAuth | Projeto no Google Cloud, tela de consentimento, app não verificado com aviso, refresh token que expira em 7 dias no modo teste, e a empresa pode bloquear apps de terceiros. Uns 35–50 h contra 15–25 h |
| Bidirecional (Compasso → Google também) | Conflito de edição e exclusão nos dois sentidos: o problema que a §6.5 recusou com razão |
| Baixar no aparelho | Cada aparelho baixaria a mesma agenda e criaria os mesmos itens com ids diferentes; o link secreto ficaria em todo celular |
| Coluna nova em `items` para a origem | Versões antigas do app não conhecem a coluna: o push delas mandaria `null` e apagaria a origem no servidor. Exigiria migração no app e atualização obrigatória |
| **Link iCal, baixado pelo servidor, só leitura, origem no prefixo do `sourceUid`** | O Google atualiza o arquivo do link com algum atraso (não confirmado quanto); a empresa pode desligar o link |

## Decisão

1. **Só leitura, da agenda para o Compasso.** Nada sai do Compasso para o Google.
2. **O servidor baixa.** Tabela `calendar_subscriptions` (nome, URL, última tentativa, último
   sucesso, último erro), só do servidor, sem sync. A API confere a cada minuto quais assinaturas
   passaram de `AGENDAS_INTERVALO_MINUTOS` (padrão 15) desde a última tentativa e baixa uma de cada
   vez. As de todas as contas são achadas pela função `agendas_vencidas`, SECURITY DEFINER, que
   devolve só `(id, user_id)`; cada uma é aplicada numa transação escopada à conta dona, como
   qualquer pedido. "Atualizar agora" na tela faz a mesma coisa na hora.
3. **O mesmo conversor da importação única** (`ics.ts`): séries viram séries, exceções viram
   desvios, regras exóticas viram itens avulsos numa janela. Todo evento entra como compromisso
   puro, sem esforço: não pontua.
4. **A agenda de origem manda.** O que some do arquivo (evento ou exceção de série) vai para a
   lixeira; o que foi excluído no Compasso volta na próxima atualização; título, horário,
   repetição e observações mudados no Compasso são desfeitos. A tela do item mostra esses campos só
   para leitura.
5. **Os lembretes são do Compasso.** Na criação, o evento recebe o lembrete padrão da conta; depois
   a pessoa pode mudar, e a atualização nunca os compara nem sobrescreve.
6. **Origem no prefixo do `sourceUid`:** `agenda:<id da assinatura>:<UID do evento>`. Toda versão
   do app já guarda e devolve o `sourceUid` como recebeu, então nada muda no SQLite nem no
   transporte, e o índice único `(user_id, source_uid)` separa a mesma reunião em duas agendas. O
   evento cujo UID prefixado passaria de 1000 caracteres (o teto do transporte) fica de fora, com
   aviso.
7. **O link é um segredo.** Quem o tem lê a agenda inteira. Fica só no banco do servidor e nunca
   volta para o app: a lista mostra o id da agenda (o e-mail da conta).
8. **Só `calendar.google.com`, só https.** A API baixa o que a pessoa cola; aceitar qualquer
   endereço faria dela uma ponte para a rede de casa (SSRF); redirecionamento só é seguido para o
   mesmo host. Até 10 agendas por conta, 20 MB por arquivo (o teto da importação), 30 s por
   download.
9. **Escrita do servidor vence a versão anterior.** O `updated_at` que a atualização grava é
   `max(agora, anterior + 1 ms)`, a mesma regra da edição no aparelho. Sem ela, um celular com o
   relógio adiantado que tivesse acabado de mexer no evento recusaria a versão nova no pull. Vale
   também para a importação única.

## Consequências

- O não-objetivo "sincronização contínua com calendários externos" cai, na forma estreita acima:
  só leitura e só pelo link iCal. A especificação e o roadmap foram atualizados.
- Os dados da agenda do serviço passam a ficar no servidor de casa, inclusive o link secreto. É
  escolha do autor; cada amigo que usar decide pela própria conta.
- Atraso: até 15 minutos do lado do Compasso, mais o que o Google levar para atualizar o arquivo
  do link. Não serve para um compromisso marcado para daqui a 5 minutos.
- Uma versão antiga do app, ou a Luna, ainda consegue editar um evento da agenda. A edição dura até
  a próxima atualização (15 minutos) e é desfeita; a exclusão volta. Nada se perde.
- Removendo a assinatura, os eventos dela vão para a lixeira e saem com a purga. Adicionar de novo
  cria uma assinatura nova (outro prefixo), com eventos novos.
- Regras de repetição exóticas são expandidas numa janela que anda com o tempo: as ocorrências que
  saem da janela (mais de 1 ano para trás) vão para a lixeira. Nas regras comuns, nada muda.
- Se o Google redefinir o link ou a empresa desligar o recurso, a atualização falha, o erro aparece
  na tela da agenda e os eventos já baixados ficam como estavam.
- Sem atualização obrigatória: a API nova funciona com o app antigo, e o app novo só ganha a tela e
  o detalhe só leitura.
