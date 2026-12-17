import { ATRIBUTOS, ESFORCOS, FUSO_PADRAO } from '@compasso/core';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Banco } from '../db/banco';
import { ErroDeOcorrencia, type Repositorios } from '../db/repositorios';
import { ErroV1, invalido } from '../v1/erros';
import { isoComFuso } from '../v1/formato';
import {
  buscarItens,
  concluirTarefa,
  consultarAgenda,
  criarEvento,
  criarTarefa,
  detalharItem,
  editarItem,
  esquemaEdicao,
  esquemaEvento,
  esquemaTarefa,
  intervalo,
  listarTarefas,
  paginar,
  TIPOS,
  validar,
} from '../v1/operacoes';

/**
 * Servidor MCP do Compasso (ADR-0020): as ferramentas que o Claude usa para ler e mexer no
 * calendário. Uma instância por requisição HTTP, já presa à conta e aos escopos do token. Cada
 * ferramenta é uma transação escopada à conta (RLS), sobre as mesmas operações da /api/v1.
 */

export interface Acesso {
  userId: string;
  escopos: string[];
}

/** Página padrão menor que a da Luna: o resultado entra inteiro no contexto do modelo. */
const PAGINA_PADRAO = 50;

const FUSO = `Horários em ISO 8601 com deslocamento (fuso ${FUSO_PADRAO}, -03:00), como 2026-09-26T14:00:00-03:00; dia inteiro é só a data, como 2026-09-26.`;

// ---- descrições dos campos (o que o modelo lê) -------------------------------------------------

const dataOuInstante = z.string().max(40);
const campos = {
  id: z.string().max(40).describe('id do item, como veio na agenda, na busca ou na criação'),
  occurrence_date: z
    .string()
    .max(10)
    .describe(
      'Só em item que se repete: a data da ocorrência (campo occurrence_date da agenda), como 2026-09-26',
    ),
  title: z.string().max(200).describe('Título curto, numa linha (até 200 caracteres)'),
  notes: z
    .string()
    .max(2000)
    .describe('Observações, texto puro (até 2000 caracteres). Detalhes vão aqui, não no título'),
  reminders: z
    .array(z.number().int().min(0).max(40_320))
    .max(5)
    .describe(
      'Lembretes em minutos antes do início ou do prazo, até 5, como [60, 1440] (1 h e 1 dia antes); [] = sem lembrete. Sem o campo, vale o lembrete padrão da conta',
    ),
  effort: z
    .union(ESFORCOS.map((e) => z.literal(e)) as unknown as [z.ZodLiteral<1>, z.ZodLiteral<2>])
    .describe('Esforço declarado da tarefa: 1, 2, 3, 5 ou 8 (dá XP ao concluir)'),
  attribute: z
    .enum(ATRIBUTOS)
    .describe('Atributo principal da tarefa: corpo, mente, oficio, casa ou social'),
};

const entradaAgenda = z.strictObject({
  from: dataOuInstante.describe('Início do intervalo, com fuso, como 2026-09-26T00:00:00-03:00'),
  to: dataOuInstante.describe(
    'Fim do intervalo (exclusivo), com fuso, como 2026-09-27T00:00:00-03:00. No máximo 366 dias depois de from',
  ),
  types: z
    .array(z.enum(TIPOS))
    .min(1)
    .optional()
    .describe(
      'Filtra os tipos: event (compromisso), class (aula da grade), task (tarefa). Padrão: todos',
    ),
  query: z
    .string()
    .max(100)
    .optional()
    .describe('Filtra pelo título, sem acento nem caixa (palavras de 3+ letras, todas presentes)'),
  limit: z.number().int().min(1).max(200).optional().describe('Itens por página (padrão 50)'),
  cursor: z.string().max(100).optional().describe('next_cursor da resposta anterior'),
});

const entradaTarefas = z.strictObject({
  done: z.boolean().optional().describe('true = só concluídas; false = só pendentes; sem = todas'),
  query: z.string().max(100).optional().describe('Filtra pelo título, sem acento nem caixa'),
  limit: z.number().int().min(1).max(200).optional().describe('Itens por página (padrão 50)'),
  cursor: z.string().max(100).optional().describe('next_cursor da resposta anterior'),
});

const entradaBusca = z.strictObject({
  query: z
    .string()
    .min(1)
    .max(100)
    .describe('Texto procurado no título e nas observações, sem acento nem caixa'),
});

const entradaItem = z.strictObject({
  id: campos.id,
  occurrence_date: campos.occurrence_date.optional(),
});

const entradaEvento = z.strictObject({
  title: campos.title,
  start: dataOuInstante.describe(
    'Início, com fuso (2026-09-26T14:00:00-03:00); com all_day, só a data (2026-09-26)',
  ),
  end: dataOuInstante
    .optional()
    .describe(
      'Fim, com fuso; com all_day, a data do ÚLTIMO dia, inclusive. Sem end nem duration_minutes, o evento dura 60 min (ou um dia)',
    ),
  duration_minutes: z
    .number()
    .int()
    .min(1)
    .max(10_080)
    .optional()
    .describe('Duração em minutos, no lugar de end'),
  all_day: z.boolean().optional().describe('Evento de dia inteiro (padrão false)'),
  notes: campos.notes.optional(),
  reminders_minutes_before: campos.reminders.optional(),
});

const entradaTarefa = z.strictObject({
  title: campos.title,
  effort: campos.effort,
  attribute: campos.attribute,
  secondary_attribute: z
    .enum(ATRIBUTOS)
    .optional()
    .describe('Atributo secundário opcional, diferente do principal'),
  due: dataOuInstante
    .optional()
    .describe('Prazo: só a data (2026-09-26) ou data e hora com fuso. Sem prazo, fica sem data'),
  notes: campos.notes.optional(),
  reminders_minutes_before: campos.reminders.optional(),
});

const entradaEdicao = z.strictObject({
  id: campos.id,
  occurrence_date: campos.occurrence_date
    .optional()
    .describe(
      'Em item que se repete: muda só essa ocorrência (título, observações, horário/prazo). Sem ela, a mudança vale para a série inteira (exceto horário)',
    ),
  title: campos.title.optional(),
  notes: campos.notes.nullable().optional().describe('Novas observações; null apaga'),
  start: dataOuInstante
    .optional()
    .describe('Evento: novo início (mantém a duração se end não vier)'),
  end: dataOuInstante
    .optional()
    .describe('Evento: novo fim (com all_day, o último dia, inclusive)'),
  duration_minutes: z.number().int().min(1).max(10_080).optional().describe('Evento: nova duração'),
  all_day: z
    .boolean()
    .optional()
    .describe('Evento: passa a ser (ou deixa de ser) de dia inteiro; exige start no novo formato'),
  due: dataOuInstante.nullable().optional().describe('Tarefa: novo prazo; null tira o prazo'),
  effort: campos.effort.optional().describe('Tarefa: novo esforço (recusado se já congelado)'),
  attribute: campos.attribute.optional(),
  secondary_attribute: z
    .enum(ATRIBUTOS)
    .nullable()
    .optional()
    .describe('Tarefa: null tira o secundário'),
  reminders_minutes_before: campos.reminders
    .optional()
    .describe('Substitui a lista de lembretes do item (da série inteira)'),
});

const entradaConclusao = z.strictObject({
  id: campos.id,
  occurrence_date: campos.occurrence_date.optional(),
});

/** Confere um campo solto com a mensagem de formato que o modelo precisa para corrigir. */
function conferir<T extends z.ZodType>(esquema: T, valor: unknown, campo: string, formato: string) {
  const r = esquema.safeParse(valor);
  if (!r.success) throw invalido(`${campo} precisa ser ${formato}`, campo);
  return r.data as z.infer<T>;
}
const comFuso = (valor: string, campo: string) =>
  conferir(
    z.iso.datetime({ offset: true }),
    valor,
    campo,
    'data e hora com fuso, como 2026-09-26T00:00:00-03:00',
  );
const umaData = (valor: string | undefined) =>
  valor === undefined
    ? null
    : conferir(z.iso.date(), valor, 'occurrence_date', 'uma data, como 2026-09-26');

// ---- resultado -------------------------------------------------------------------------------

type Resultado = {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function json(dados: Record<string, unknown>): Resultado {
  return { content: [{ type: 'text', text: JSON.stringify(dados) }], structuredContent: dados };
}

/** Erro que o modelo lê e corrige: a mensagem da /api/v1, com o campo culpado. */
function erro(e: unknown): Resultado {
  let v: ErroV1;
  if (e instanceof ErroV1) v = e;
  else if (e instanceof ErroDeOcorrencia) {
    v =
      e.status === 404
        ? new ErroV1(404, 'not_found', 'não encontrei esse item')
        : new ErroV1(
            e.status === 409 ? 409 : 400,
            e.status === 409 ? 'conflict' : 'validation_error',
            e.message,
          );
  } else {
    console.error(e);
    v = new ErroV1(500, 'internal', 'erro interno no Compasso');
  }
  const texto = `${v.codigo}: ${v.message}${v.campo ? ` (campo: ${v.campo})` : ''}`;
  return { content: [{ type: 'text', text: texto }], isError: true };
}

const LEITURA = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export function criarServidorMcp(banco: Banco, acesso: Acesso, versao: string): McpServer {
  const servidor = new McpServer(
    { name: 'compasso', title: 'Compasso', version: versao },
    {
      instructions: `Calendário e tarefas do Compasso. ${FUSO} Resolva datas relativas ("amanhã", "sexta") antes de chamar; a resposta da agenda traz "now". Itens que se repetem aparecem uma vez por ocorrência, com o mesmo id e occurrence_date diferente. Aulas (type class) vêm da grade e não são editáveis aqui. Antes de criar ou editar, confirme com a pessoa o que vai mudar.`,
    },
  );
  const naConta = <T>(fn: (r: Repositorios) => Promise<T>) => banco.comUsuario(acesso.userId, fn);
  const pode = (escopo: string) => acesso.escopos.includes(escopo);

  if (pode('agenda:read')) {
    servidor.registerTool(
      'compasso_listar_agenda',
      {
        title: 'Listar agenda',
        description: `Lista eventos, aulas e tarefas com prazo num intervalo de datas, em ordem, com as repetições expandidas. ${FUSO} Use para "o que eu tenho amanhã", "minha semana", "quando é a prova de X". Tarefas sem prazo não aparecem aqui: use compasso_listar_tarefas.`,
        inputSchema: entradaAgenda,
        annotations: LEITURA,
      },
      async (a) => {
        try {
          const { de, ate } = intervalo(comFuso(a.from, 'from'), comFuso(a.to, 'to'));
          const lista = await naConta((r) =>
            consultarAgenda(r, de, ate, a.types ?? [...TIPOS], a.query),
          );
          const { pagina, next_cursor } = paginar(lista, a.limit ?? PAGINA_PADRAO, a.cursor);
          return json({
            timezone: FUSO_PADRAO,
            now: isoComFuso(new Date()),
            items: pagina,
            next_cursor,
          });
        } catch (e) {
          return erro(e);
        }
      },
    );

    servidor.registerTool(
      'compasso_listar_tarefas',
      {
        title: 'Listar tarefas',
        description:
          'Lista as tarefas que não se repetem, com ou sem prazo (prazo mais próximo primeiro). Use para "o que falta fazer", "minhas pendências". Tarefas que se repetem aparecem em compasso_listar_agenda, por ocorrência.',
        inputSchema: entradaTarefas,
        annotations: LEITURA,
      },
      async (a) => {
        try {
          const lista = await naConta((r) => listarTarefas(r, a.done, a.query));
          const { pagina, next_cursor } = paginar(lista, a.limit ?? PAGINA_PADRAO, a.cursor);
          return json({
            timezone: FUSO_PADRAO,
            now: isoComFuso(new Date()),
            items: pagina,
            next_cursor,
          });
        } catch (e) {
          return erro(e);
        }
      },
    );

    servidor.registerTool(
      'compasso_buscar',
      {
        title: 'Buscar itens',
        description:
          'Procura eventos e tarefas pelo título e pelas observações, em qualquer data (passada ou futura, inclusive tarefas sem prazo). Um item que se repete aparece uma vez, com o horário da primeira ocorrência. Use para achar o id de algo antes de ver os detalhes ou editar.',
        inputSchema: entradaBusca,
        annotations: LEITURA,
      },
      async (a) => {
        try {
          const lista = await naConta((r) => buscarItens(r, a.query));
          const { pagina } = paginar(lista, 100, undefined);
          return json({ timezone: FUSO_PADRAO, items: pagina, total: lista.length });
        } catch (e) {
          return erro(e);
        }
      },
    );

    servidor.registerTool(
      'compasso_ver_item',
      {
        title: 'Ver detalhes do item',
        description:
          'Detalhes de um evento ou tarefa: horário, observações, lembretes, regra de repetição em português, esforço e atributos, e as próximas ocorrências de uma série. Com occurrence_date, mostra aquela ocorrência (com as mudanças feitas só nela).',
        inputSchema: entradaItem,
        annotations: LEITURA,
      },
      async (a) => {
        try {
          const ocorrencia = umaData(a.occurrence_date);
          return json({ ...(await naConta((r) => detalharItem(r, a.id, ocorrencia))) });
        } catch (e) {
          return erro(e);
        }
      },
    );
  }

  if (pode('agenda:write')) {
    servidor.registerTool(
      'compasso_criar_evento',
      {
        title: 'Criar evento',
        description: `Cria um compromisso (evento) no calendário. ${FUSO} Devolve o evento gravado e, em "conflicts", o que se sobrepõe a ele (só aviso: o evento é criado mesmo assim). Não cria eventos que se repetem nem local.`,
        inputSchema: entradaEvento,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      async (a) => {
        try {
          const p = validar(esquemaEvento, a);
          const r = await naConta((rep) => criarEvento(rep, acesso.userId, p, null));
          return json({ ...r.evento, conflicts: r.conflitos });
        } catch (e) {
          return erro(e);
        }
      },
    );

    servidor.registerTool(
      'compasso_criar_tarefa',
      {
        title: 'Criar tarefa',
        description: `Cria uma tarefa. Esforço (1, 2, 3, 5 ou 8) e atributo (corpo, mente, oficio, casa ou social) são obrigatórios: se a pessoa não disse, proponha e confirme antes. ${FUSO} Não cria tarefas que se repetem.`,
        inputSchema: entradaTarefa,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      async (a) => {
        try {
          const p = validar(esquemaTarefa, a);
          const r = await naConta((rep) => criarTarefa(rep, acesso.userId, p, null));
          return json({ ...r.tarefa });
        } catch (e) {
          return erro(e);
        }
      },
    );

    servidor.registerTool(
      'compasso_editar_item',
      {
        title: 'Editar item',
        description: `Muda título, observações, horário (evento), prazo (tarefa), esforço e atributos (tarefa, se ainda não congelados) ou lembretes de um item. Só os campos enviados mudam. Em item que se repete: com occurrence_date muda só aquele dia (título, observações, horário); sem ela muda a série inteira, mas o horário da série só pelo app. ${FUSO} Não apaga itens nem muda a regra de repetição.`,
        inputSchema: entradaEdicao,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (a) => {
        try {
          const { id, occurrence_date, ...resto } = a;
          const ocorrencia = umaData(occurrence_date);
          const p = validar(esquemaEdicao, resto);
          return json({ ...(await naConta((r) => editarItem(r, id, ocorrencia, p))) });
        } catch (e) {
          return erro(e);
        }
      },
    );

    servidor.registerTool(
      'compasso_concluir_tarefa',
      {
        title: 'Concluir tarefa',
        description:
          'Marca uma tarefa como feita (credita o XP; repetir não credita de novo). Em tarefa que se repete, informe occurrence_date. Não desfaz conclusão.',
        inputSchema: entradaConclusao,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (a) => {
        try {
          const ocorrencia = umaData(a.occurrence_date);
          return json({
            ...(await naConta((r) => concluirTarefa(r, acesso.userId, a.id, ocorrencia, null))),
          });
        } catch (e) {
          return erro(e);
        }
      },
    );
  }

  return servidor;
}
