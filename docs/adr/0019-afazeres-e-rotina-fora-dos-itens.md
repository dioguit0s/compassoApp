# ADR-0019: Afazeres e rotina fora dos itens, e o menu lateral

- **Data:** 2026-12-03
- **Status:** aceito
- **Envolvidos:** Diogo (autor, pedido e decisões de produto), Claude Code (modelo, registro e
  implementação)

## Contexto

O autor pediu três coisas: um menu lateral, uma rotina diária editável e uma lista simples de
afazeres. As três esbarram em regras escritas:

- **Toda tarefa exige esforço** (§4.8). "Comprar pilha" e "beber água" não têm esforço que valha
  estimar, e obrigar a estimar faz a pessoa não registrar ou inflar a régua.
- **Série de itens exige data, e tarefa em série pontua.** Um passo diário como tarefa recorrente
  geraria XP e moeda todo dia e ocuparia o calendário.
- **Quatro abas, não cinco** (§7).

Decisões do autor: nada disso pontua; a rotina é um checklist por dia da semana que volta
desmarcado no dia seguinte; afazer com data e hora e passo com horário podem avisar; o menu convive
com as abas.

## Alternativas consideradas

| Opção | Problema |
|---|---|
| Afrouxar `items`: tarefa sem esforço é afazer | Derruba um invariante que está no `CHECK`, no zod, na API v1 e na tela. "Existe esforço, pontua" deixa de separar tarefa de compromisso, e toda consulta de agenda, carga e ledger ganha uma exceção |
| Rotina como série de `items` sem esforço | Só evento pode não ter esforço, e evento não é concluível. Encheria calendário, widget e resumo da manhã com as mesmas linhas todo dia |
| Passos e marcas num JSON só, por conta | LWW da linha inteira: marcar no celular e editar no tablet perde uma das duas mudanças |
| **Entidades próprias, fora de `items`** | Três tabelas sincronizadas a mais — que seguem o caminho genérico já usado por `rewards` |

Para o menu: trocar as abas por ele economiza altura, mas põe um toque a mais em Hoje e Calendário,
que se abrem dezenas de vezes por dia; cinco ou seis abas espremem os rótulos.

## Decisão

- **Três tabelas**, com LWW por `id` e tombstone como as outras:
  - `todos` (`afazeres` no sync): `title`, `remindAt` e `doneAt`, ambos opcionais.
  - `routineSteps` (`passos`): `title`, `time` `HH:mm` opcional (hora de parede, ADR-0003),
    `weekdays` (máscara de 7 bits, bit 0 = domingo) e `notify`, que exige `time`.
  - `routineChecks` (`marcas`): `stepId` e `date`. O passo é a regra, a marca é o fato — a mesma
    ideia das ocorrências (§5), só que sem desvio possível.
- **A marca não tem índice único em (passo, dia).** Dois aparelhos que marcam offline criam duas
  linhas; "feito" é existir alguma viva, e desmarcar exclui todas. Converge sem a regra de
  identidade composta que `itemOccurrences` precisou (ADR-0004).
- **Fora da gamificação e do calendário.** Sem XP, moeda, carga do dia, widget, resumo da manhã ou
  API v1. **Sem sequência (streak) nem contagem de falhas** (§1, §4.7): dia sem marcar não vira nada.
- **`remindAt` é um aviso, não um prazo.** Passar da hora não muda a aparência do afazer. O que tem
  hora marcada de verdade continua sendo compromisso.
- **Avisos no mesmo orçamento de 60, com a rotina limitada aos próximos 3 dias.** Cinco passos
  diários sem teto ocupariam as 60 vagas em 12 dias e empurrariam para fora o lembrete de um
  compromisso, que é o que custa caro perder (§2).
- **Menu lateral além das abas.** Rotina e Afazeres são telas do mesmo navegador de abas, sem botão
  na barra. O menu é desenhado no app, sem biblioteca nativa nova: chega por OTA.
- **A migração do app (0010) zera o cursor do sync.** Um aparelho que se atualiza depois de outro já
  passou do ponto em que as linhas das tabelas novas foram escritas e nunca as receberia. O pull
  completo é idempotente. Por isso o motor reconcilia sempre que o pull é completo e o aparelho já
  tinha sincronizado, e não só quando havia cursor.

## Consequências

- **Ordem do deploy:** as migrações 0021 e 0022 da API entram antes da atualização do app. Se o app
  chegar primeiro nada quebra: o motor trata tabela que o servidor não conhece como vazia, e as
  linhas ficam sujas até ele conhecer.
- Sem atualização obrigatória: o app antigo ignora as chaves novas do pull e não as manda no push.
- Quem passar três dias sem abrir o app, com o background bloqueado pelo sistema, deixa de receber
  os avisos da rotina até abrir de novo. Os dos compromissos seguem com o horizonte de 45 dias.
- As marcas crescem sem purga (uma linha por passo feito). Dez passos por dia são 3.650 linhas por
  ano, dentro do que a §2 aceita.
- Existem agora duas coisas parecidas, tarefa e afazer. A fronteira é a da §4.8: com esforço
  declarado é tarefa; sem, é afazer. As telas dizem isso, e a linha do afazer não usa o cartão
  dourado do pontuável.
