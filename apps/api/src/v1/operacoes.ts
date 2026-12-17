import {
  ATRIBUTOS,
  descreverRegra,
  diaDe,
  ESFORCOS,
  esquemaItem,
  FUSO_PADRAO,
  inicioDoDia,
  instantesDaAula,
  MAX_LEMBRETES,
  MAX_MINUTOS_DE_LEMBRETE,
  normalizarLembretes,
  novoId,
  somarDias,
  type EntradaAgenda,
  type ItemWire,
} from '@compasso/core';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ErroDeOcorrencia, type LinhaItem, type Repositorios } from '../db/repositorios';
import { ErroV1, erroDoZod, invalido } from './erros';
import {
  aulaV1,
  deEntrada,
  deLinha,
  eventoV1,
  isoComFuso,
  notaLimpa,
  TAMANHO_DA_NOTA,
  TAMANHO_DO_TITULO,
  tarefaV1,
  type EventoV1,
  type ItemV1,
  type TarefaV1,
} from './formato';

/**
 * As operações da agenda que a porta da Luna (`/api/v1`, ADR-0012) e o conector do Claude
 * (`/mcp`, ADR-0020) fazem. As duas portas só traduzem o pedido e a resposta: validação,
 * idempotência, projeção e escrita existem uma vez, aqui, sobre os mesmos repositórios do sync.
 */

const DIA_MS = 86_400_000;
export const INTERVALO_MAXIMO_DIAS = 366;
export const PAGINA_PADRAO = 100;
export const PAGINA_MAXIMA = 200;

// ---- validadores ------------------------------------------------------------------------------

const instante = z.iso.datetime({ offset: true });
const data = z.iso.date();
/** U+FFFD: o que sobra de texto que chegou fora de UTF-8; gravado, ficaria corrompido. */
const SUBSTITUICAO = String.fromCharCode(0xfffd);
export const titulo = z
  .string()
  .trim()
  .min(1)
  .max(TAMANHO_DO_TITULO)
  // Caractere de controle quebra a fala e o contexto do modelo.
  // eslint-disable-next-line no-control-regex
  .refine((t) => !/[\u0000-\u001f\u007f]/.test(t) && !t.includes(SUBSTITUICAO));
const textoDeBusca = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((q) => !q.includes(SUBSTITUICAO));
const busca = textoDeBusca.optional();

/** Até 5 lembretes, em minutos antes; a ordem e as repetições são normalizadas (ADR-0018). */
export const listaDeLembretes = z
  .array(z.number().int().min(0).max(MAX_MINUTOS_DE_LEMBRETE))
  .max(MAX_LEMBRETES);

/** Observações: texto puro, até 2000 caracteres. Vazio é o mesmo que não mandar. */
export const textoDeNotas = z.string().max(TAMANHO_DA_NOTA);

export const esforco = z.number().refine((v) => (ESFORCOS as readonly number[]).includes(v));
export const atributo = z.enum(ATRIBUTOS);

export const esquemaEvento = z
  .object({
    title: titulo,
    start: z.union([instante, data]),
    end: z.union([instante, data]).optional(),
    duration_minutes: z.number().int().min(1).max(10_080).optional(),
    all_day: z.boolean().default(false),
    notes: textoDeNotas.optional(),
    reminders_minutes_before: listaDeLembretes.optional(),
  })
  .strict();
export type PedidoDeEvento = z.infer<typeof esquemaEvento>;

export const esquemaTarefa = z
  .object({
    title: titulo,
    effort: esforco,
    attribute: atributo,
    secondary_attribute: atributo.optional(),
    due: z.union([instante, data]).optional(),
    notes: textoDeNotas.optional(),
    reminders_minutes_before: listaDeLembretes.optional(),
  })
  .strict();
export type PedidoDeTarefa = z.infer<typeof esquemaTarefa>;

export const esquemaConclusao = z.object({ occurrence_date: data.optional() }).strict();

export const TIPOS = ['event', 'class', 'task'] as const;
export type Tipo = (typeof TIPOS)[number];
export const esquemaAgenda = z.object({
  from: instante,
  to: instante,
  types: z
    .string()
    .optional()
    .transform((t, ctx) => {
      if (t === undefined) return [...TIPOS];
      const lista = [...new Set(t.split(',').map((x) => x.trim()))];
      if (!lista.length || lista.some((x) => !(TIPOS as readonly string[]).includes(x))) {
        ctx.addIssue({ code: 'custom', message: 'types' });
        return z.NEVER;
      }
      return lista as Tipo[];
    }),
  q: busca,
  limit: z.coerce.number().int().min(1).max(PAGINA_MAXIMA).default(PAGINA_PADRAO),
  cursor: z.string().max(100).optional(),
});

export const esquemaTarefas = z.object({
  done: z.enum(['true', 'false']).optional(),
  q: busca,
  limit: z.coerce.number().int().min(1).max(PAGINA_MAXIMA).default(PAGINA_PADRAO),
  cursor: z.string().max(100).optional(),
});

export function validar<T extends z.ZodType>(esquema: T, valor: unknown): z.infer<T> {
  const r = esquema.safeParse(valor);
  if (!r.success) throw erroDoZod(r.error);
  return r.data;
}

// ---- auxiliares --------------------------------------------------------------------------------

/**
 * Idempotency-Key → id do item (ou da conclusão). SHA-256 de conta + operação + chave, no
 * formato UUID versão 8: a mesma chave gera sempre o mesmo id, então o reenvio após uma
 * reconexão encontra a linha já gravada em vez de duplicar. Sem tabela nova e sobrevive a
 * reinício da API.
 */
export function idDaChave(userId: string, operacao: string, chave: string): string {
  const h = createHash('sha256').update(`${userId}\n${operacao}\n${chave}`, 'utf8').digest();
  h[6] = (h[6]! & 0x0f) | 0x80;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

const semAcento = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** Busca por título: toda palavra de 3+ letras da pergunta aparece no título, sem acento. */
export function buscador(q: string | undefined) {
  if (!q) return () => true;
  const palavras = semAcento(q)
    .split(/[^a-z0-9]+/)
    .filter((p) => p.length >= 3);
  const inteira = semAcento(q).trim();
  return (texto: string) => {
    const t = semAcento(texto);
    return palavras.length ? palavras.every((p) => t.includes(p)) : t.includes(inteira);
  };
}

/** Paginação por deslocamento sobre a lista já ordenada; o cursor é opaco para quem chama. */
export function paginar<T>(lista: T[], limite: number, cursor: string | undefined) {
  let inicio = 0;
  if (cursor !== undefined) {
    const n = Number(Buffer.from(cursor, 'base64url').toString('utf8').replace(/^o:/, ''));
    if (!Number.isInteger(n) || n < 0 || !cursor.length)
      throw invalido('cursor inválido', 'cursor');
    inicio = n;
  }
  const pagina = lista.slice(inicio, inicio + limite);
  const proximo = inicio + limite < lista.length ? inicio + limite : null;
  return {
    pagina,
    next_cursor: proximo === null ? null : Buffer.from(`o:${proximo}`).toString('base64url'),
  };
}

/** Instante de ordenação de um item da agenda. Dia inteiro conta como a meia-noite do dia. */
function instanteDe(i: ItemV1): number {
  if (!i.start) return Number.MAX_SAFE_INTEGER;
  return i.start.length === 10 ? inicioDoDia(i.start).getTime() : Date.parse(i.start);
}

const ORDEM_DO_TIPO = { event: 0, class: 1, task: 2 } as const;
function ordenar(a: ItemV1, b: ItemV1): number {
  return (
    instanteDe(a) - instanteDe(b) ||
    Number(b.all_day) - Number(a.all_day) ||
    ORDEM_DO_TIPO[a.type] - ORDEM_DO_TIPO[b.type] ||
    a.title.localeCompare(b.title, 'pt-BR') ||
    (a.occurrence_date ?? '').localeCompare(b.occurrence_date ?? '')
  );
}

/** Eventos, aulas e tarefas de `[de, ate)`, com a recorrência expandida, em ordem. */
export async function agendaV1(
  r: Repositorios,
  de: Date,
  ate: Date,
  tipos: readonly string[],
): Promise<ItemV1[]> {
  const saida: ItemV1[] = [];
  if (tipos.includes('event') || tipos.includes('task')) {
    for (const e of await r.agenda.projetar(de, ate)) {
      if (e.kind === 'event' && tipos.includes('event')) saida.push(eventoV1(deEntrada(e)));
      if (e.kind === 'task' && tipos.includes('task')) saida.push(tarefaV1(deEntrada(e)));
    }
  }
  if (tipos.includes('class')) {
    for (const a of await r.agenda.aulas(de, ate)) {
      const { inicio, fim } = instantesDaAula(a);
      if (inicio < ate && fim > de) saida.push(aulaV1(a));
    }
  }
  return saida.sort(ordenar);
}

/** Valida o intervalo de uma consulta: `to` depois de `from`, no máximo 366 dias. */
export function intervalo(from: string, to: string): { de: Date; ate: Date } {
  const de = new Date(from);
  const ate = new Date(to);
  if (ate <= de) throw invalido('to precisa ser depois de from', 'to');
  if (ate.getTime() - de.getTime() > INTERVALO_MAXIMO_DIAS * DIA_MS) {
    throw invalido(`o intervalo pode ter no máximo ${INTERVALO_MAXIMO_DIAS} dias`, 'to');
  }
  return { de, ate };
}

/** A agenda filtrada pela busca, que olha o título e, nas aulas, a disciplina. */
export async function consultarAgenda(
  r: Repositorios,
  de: Date,
  ate: Date,
  tipos: readonly string[],
  q: string | undefined,
): Promise<ItemV1[]> {
  const casa = buscador(q);
  return (await agendaV1(r, de, ate, tipos)).filter(
    (i) => casa(i.title) || (i.type === 'class' && casa(i.subject)),
  );
}

/** Tarefas simples (sem repetição), prazo primeiro; `done` filtra pelo estado. */
export async function listarTarefas(
  r: Repositorios,
  done: boolean | undefined,
  q: string | undefined,
): Promise<TarefaV1[]> {
  const casa = buscador(q);
  return (await r.itens.tarefasSimples())
    .filter((l) => done === undefined || (l.status === 'done') === done)
    .filter((l) => casa(l.title))
    .map((l) => tarefaV1(deLinha(l)));
}

/** Eventos com horário e aulas não canceladas que se sobrepõem a `[de, ate)`. */
export async function conflitos(r: Repositorios, de: Date, ate: Date, ignorar: string) {
  const lista = await agendaV1(r, de, ate, ['event', 'class']);
  return lista.filter((i) => {
    if (i.type === 'event') return !i.all_day && i.id !== ignorar;
    return i.type === 'class' && !i.cancelled;
  });
}

/** Tarefa lida de volta: simples pela linha, ocorrência pela projeção em volta da data. */
async function tarefaLida(r: Repositorios, item: LinhaItem, ocorrencia: string | null) {
  if (ocorrencia === null) return tarefaV1(deLinha(item));
  const e = await entradaDaOcorrencia(r, item.id, ocorrencia);
  if (!e) throw new ErroV1(404, 'not_found', 'não encontrei essa ocorrência da tarefa');
  return tarefaV1(deEntrada(e));
}

/** A ocorrência projetada de uma série numa data (já com o desvio aplicado), se existir. */
async function entradaDaOcorrencia(
  r: Repositorios,
  itemId: string,
  ocorrencia: string,
): Promise<EntradaAgenda | undefined> {
  const de = inicioDoDia(somarDias(ocorrencia, -31));
  const ate = inicioDoDia(somarDias(ocorrencia, 32));
  return (await r.agenda.projetar(de, ate)).find(
    (x: EntradaAgenda) => x.itemId === itemId && x.ocorrencia === ocorrencia,
  );
}

/** Campos que definem "o mesmo pedido" num reenvio com a mesma Idempotency-Key. */
function mesmoPedido(a: LinhaItem, b: ItemWire): boolean {
  const t = (d: Date | null) => d?.getTime() ?? null;
  const tw = (d: string | null) => (d ? Date.parse(d) : null);
  return (
    a.kind === b.kind &&
    a.title === b.title &&
    a.notes === b.notes &&
    a.allDay === b.allDay &&
    t(a.startAt) === tw(b.startAt) &&
    t(a.endAt) === tw(b.endAt) &&
    t(a.dueAt) === tw(b.dueAt) &&
    a.effort === b.effort &&
    a.primaryAttribute === b.primaryAttribute &&
    a.secondaryAttribute === b.secondaryAttribute &&
    // Só compara quando o pedido informou os lembretes; sem eles vale o padrão da conta.
    (b.remindersMinutesBefore === undefined ||
      a.remindersMinutesBefore.join() === normalizarLembretes(b.remindersMinutesBefore).join())
  );
}

/** Os lembretes informados no pedido; sem eles, nada — fica o padrão da conta. */
function lembretesDoPedido(lista: number[] | undefined): Partial<ItemWire> {
  return lista === undefined ? {} : { remindersMinutesBefore: normalizarLembretes(lista) };
}

export function itemNovo(
  agora: Date,
  lembrete: number | null,
  campos: Partial<ItemWire>,
): ItemWire {
  return {
    id: novoId(),
    title: '',
    notes: null,
    kind: 'event',
    effort: null,
    effortLockedAt: null,
    primaryAttribute: null,
    secondaryAttribute: null,
    dueAt: null,
    startAt: null,
    endAt: null,
    allDay: false,
    timezone: FUSO_PADRAO,
    rrule: null,
    sourceUid: null,
    courseId: null,
    recurrenceEndsAt: null,
    status: 'open',
    completedAt: null,
    postponeCount: 0,
    // Lembrete padrão da conta, como a captura do app (issue #85). Quando o pedido traz a lista
    // (`remindersMinutesBefore` em `campos`), ela manda e este campo vira o espelho (ADR-0018).
    reminderMinutesBefore: lembrete,
    deletedAt: null,
    createdAt: agora.toISOString(),
    updatedAt: agora.toISOString(),
    ...campos,
  };
}

/**
 * Grava pela porta da API com idempotência. Reenvio com a mesma chave e o mesmo pedido devolve o
 * já gravado (200); com outro pedido, `conflict`.
 */
async function gravar(r: Repositorios, w: ItemWire) {
  const valido = esquemaItem.safeParse(w);
  if (!valido.success) throw invalido(valido.error.issues[0]?.message ?? 'item inválido');
  const { linha, criado } = await r.itens.criarPelaApi(valido.data);
  if (!criado && !mesmoPedido(linha, valido.data)) {
    throw new ErroV1(409, 'conflict', 'essa Idempotency-Key já foi usada com outro pedido');
  }
  return { linha, criado };
}

// ---- criação e conclusão ----------------------------------------------------------------------

/** Início e fim (exclusivo) de um evento a partir do pedido, com as regras de dia inteiro. */
function horarioDoEvento(p: {
  start: string;
  end?: string;
  duration_minutes?: number;
  all_day: boolean;
}): { inicio: Date; fim: Date } {
  if (p.end !== undefined && p.duration_minutes !== undefined) {
    throw invalido('envie end ou duration_minutes, não os dois', 'duration_minutes');
  }
  if (p.all_day) {
    if (p.start.length !== 10) {
      throw invalido('com all_day, start é só a data, como 2026-09-26', 'start');
    }
    if (p.end !== undefined && p.end.length !== 10) {
      throw invalido('com all_day, end é só a data do último dia', 'end');
    }
    if (p.duration_minutes !== undefined) {
      throw invalido('evento de dia inteiro não usa duration_minutes', 'duration_minutes');
    }
    const ultimo = p.end ?? p.start;
    if (ultimo < p.start) throw invalido('end não pode ser antes de start', 'end');
    // Fim exclusivo (ADR-0003).
    return { inicio: inicioDoDia(p.start), fim: inicioDoDia(somarDias(ultimo, 1)) };
  }
  if (p.start.length === 10) {
    throw invalido('start precisa de hora e fuso, ou use all_day: true', 'start');
  }
  if (p.end !== undefined && p.end.length === 10) {
    throw invalido('end precisa de hora e fuso', 'end');
  }
  const inicio = new Date(p.start);
  const fim =
    p.end !== undefined
      ? new Date(p.end)
      : new Date(inicio.getTime() + (p.duration_minutes ?? 60) * 60_000);
  if (fim <= inicio) throw invalido('end precisa ser depois de start', 'end');
  return { inicio, fim };
}

/** Prazo de tarefa: data pura vira dia inteiro (meia-noite de São Paulo). */
function prazoDaTarefa(due: string): { dueAt: string; allDay: boolean } {
  const soData = due.length === 10;
  return {
    dueAt: (soData ? inicioDoDia(due) : new Date(due)).toISOString(),
    allDay: soData,
  };
}

export async function criarEvento(
  r: Repositorios,
  userId: string,
  p: PedidoDeEvento,
  chave: string | null,
): Promise<{ evento: EventoV1; criado: boolean; conflitos: ItemV1[] }> {
  const { inicio, fim } = horarioDoEvento(p);
  const usuario = await r.usuarios.atual();
  const w = itemNovo(new Date(), usuario?.defaultReminderMinutes ?? null, {
    id: chave ? idDaChave(userId, 'events', chave) : novoId(),
    title: p.title,
    kind: 'event',
    startAt: inicio.toISOString(),
    endAt: fim.toISOString(),
    allDay: p.all_day,
    notes: notaLimpa(p.notes ?? null),
    ...lembretesDoPedido(p.reminders_minutes_before),
  });
  const { linha, criado } = await gravar(r, w);
  // Só avisa: o evento já foi criado. Dia inteiro não conflita com nada.
  const sobrepostos =
    linha.allDay || !linha.startAt || !linha.endAt
      ? []
      : await conflitos(r, linha.startAt, linha.endAt, linha.id);
  return { evento: eventoV1(deLinha(linha)), criado, conflitos: sobrepostos };
}

export async function criarTarefa(
  r: Repositorios,
  userId: string,
  p: PedidoDeTarefa,
  chave: string | null,
): Promise<{ tarefa: TarefaV1; criado: boolean }> {
  if (p.secondary_attribute === p.attribute) {
    throw invalido('secondary_attribute precisa ser diferente de attribute', 'secondary_attribute');
  }
  const usuario = await r.usuarios.atual();
  const w = itemNovo(new Date(), usuario?.defaultReminderMinutes ?? null, {
    id: chave ? idDaChave(userId, 'tasks', chave) : novoId(),
    title: p.title,
    kind: 'task',
    effort: p.effort,
    primaryAttribute: p.attribute,
    secondaryAttribute: p.secondary_attribute ?? null,
    ...(p.due === undefined ? {} : prazoDaTarefa(p.due)),
    notes: notaLimpa(p.notes ?? null),
    ...lembretesDoPedido(p.reminders_minutes_before),
  });
  const { linha, criado } = await gravar(r, w);
  return { tarefa: tarefaV1(deLinha(linha)), criado };
}

const naoAcheiTarefa = () => new ErroV1(404, 'not_found', 'não encontrei essa tarefa');
const naoAcheiItem = () => new ErroV1(404, 'not_found', 'não encontrei esse item');

export async function concluirTarefa(
  r: Repositorios,
  userId: string,
  id: string,
  ocorrencia: string | null,
  chave: string | null,
): Promise<TarefaV1> {
  if (!z.uuid().safeParse(id).success) throw naoAcheiTarefa();
  const item = await r.itens.obterLinha(id);
  if (!item || item.kind !== 'task') throw naoAcheiTarefa();
  if (item.rrule && ocorrencia === null) {
    throw invalido('essa tarefa se repete: informe occurrence_date', 'occurrence_date');
  }
  if (!item.rrule && ocorrencia !== null) {
    throw invalido('essa tarefa não se repete: não envie occurrence_date', 'occurrence_date');
  }
  const agora = new Date().toISOString();
  // Concluir o concluído não credita de novo (ADR-0006): repetir é seguro mesmo sem chave.
  const conclusao = chave ? idDaChave(userId, `complete:${id}`, chave) : novoId();
  const { efeitos } = await r.conclusoes.aplicarPush([
    {
      id: conclusao,
      itemId: id,
      occurrenceDate: ocorrencia,
      action: 'complete',
      at: agora,
      createdAt: agora,
      updatedAt: agora,
    },
  ]);
  const efeito = efeitos.get(conclusao);
  if (efeito?.tipo === 'nada' && efeito.motivo === 'data não é ocorrência da série') {
    throw invalido('nessa data a tarefa não acontece', 'occurrence_date');
  }
  const atualizado = await r.itens.obterLinha(id);
  return tarefaLida(r, atualizado!, ocorrencia);
}

// ---- busca, detalhe e edição (conector do Claude, ADR-0020) -----------------------------------

/** Resultado da busca: o item (a série, não cada ocorrência), sem as aulas. */
export type ItemEncontrado = ItemV1 & { matched_in: 'title' | 'notes' };

/**
 * Busca em todos os itens vivos da conta, pelo título e pelas observações, sem janela de datas.
 * Série aparece uma vez, com o horário da primeira ocorrência; tarefa sem prazo também aparece.
 */
export async function buscarItens(r: Repositorios, q: string): Promise<ItemEncontrado[]> {
  const casa = buscador(q);
  const saida: ItemEncontrado[] = [];
  for (const w of await r.itens.listar()) {
    const noTitulo = casa(w.title);
    if (!noTitulo && !(w.notes && casa(w.notes))) continue;
    const linha = await r.itens.obterLinha(w.id);
    if (!linha) continue;
    const f = deLinha(linha);
    const item = linha.kind === 'task' ? tarefaV1(f) : eventoV1(f);
    saida.push({ ...item, matched_in: noTitulo ? 'title' : 'notes' });
  }
  return saida.sort(ordenar) as ItemEncontrado[];
}

export interface DetalheDoItem {
  item: ItemV1;
  /** Regra da série em português ("Toda semana às segundas e quartas"); `null` se não repete. */
  recurrence: string | null;
  recurrence_ends: string | null;
  effort: number | null;
  attribute: string | null;
  secondary_attribute: string | null;
  /** Esforço e atributos congelados: o item já entrou no dia e não muda mais (ADR-0006). */
  effort_locked: boolean;
  postponed_times: number;
  created_at: string;
  updated_at: string;
  /** Na série: as próximas ocorrências, já com os desvios (até 10, nos próximos 366 dias). */
  next_occurrences?: ItemV1[];
}

/** Um item pelo `id` (a série inteira) ou uma ocorrência (`id` + `occurrence_date`). */
export async function detalharItem(
  r: Repositorios,
  id: string,
  ocorrencia: string | null,
  agora: Date = new Date(),
): Promise<DetalheDoItem> {
  if (!z.uuid().safeParse(id).success) throw naoAcheiItem();
  const linha = await r.itens.obterLinha(id);
  if (!linha) throw naoAcheiItem();
  const formatar = (e: EntradaAgenda) =>
    linha.kind === 'task' ? tarefaV1(deEntrada(e)) : eventoV1(deEntrada(e));

  let item: ItemV1;
  if (ocorrencia !== null) {
    if (!linha.rrule) {
      throw invalido('esse item não se repete: não envie occurrence_date', 'occurrence_date');
    }
    const e = await entradaDaOcorrencia(r, id, ocorrencia);
    if (!e) {
      throw new ErroV1(404, 'not_found', 'nessa data o item não acontece (ou foi cancelado)');
    }
    item = formatar(e);
  } else {
    item = linha.kind === 'task' ? tarefaV1(deLinha(linha)) : eventoV1(deLinha(linha));
  }

  const inicio = linha.kind === 'task' ? linha.dueAt : linha.startAt;
  const detalhe: DetalheDoItem = {
    item,
    recurrence: linha.rrule && inicio ? descreverRegra(linha.rrule, inicio, linha.timezone) : null,
    recurrence_ends: linha.recurrenceEndsAt ? isoComFuso(linha.recurrenceEndsAt) : null,
    effort: linha.effort,
    attribute: linha.primaryAttribute,
    secondary_attribute: linha.secondaryAttribute,
    effort_locked: linha.effortLockedAt !== null,
    postponed_times: linha.postponeCount,
    created_at: isoComFuso(linha.createdAt),
    updated_at: isoComFuso(linha.updatedAt),
  };
  if (linha.rrule && ocorrencia === null) {
    const ate = new Date(agora.getTime() + INTERVALO_MAXIMO_DIAS * DIA_MS);
    detalhe.next_occurrences = (await r.agenda.projetar(agora, ate))
      .filter((e) => e.itemId === id)
      .slice(0, 10)
      .map(formatar);
  }
  return detalhe;
}

export const esquemaEdicao = z
  .object({
    title: titulo.optional(),
    notes: textoDeNotas.nullable().optional(),
    start: z.union([instante, data]).optional(),
    end: z.union([instante, data]).optional(),
    duration_minutes: z.number().int().min(1).max(10_080).optional(),
    all_day: z.boolean().optional(),
    due: z.union([instante, data]).nullable().optional(),
    effort: esforco.optional(),
    attribute: atributo.optional(),
    secondary_attribute: atributo.nullable().optional(),
    reminders_minutes_before: listaDeLembretes.optional(),
  })
  .strict();
export type PedidoDeEdicao = z.infer<typeof esquemaEdicao>;

const CAMPOS_DA_OCORRENCIA = ['title', 'notes', 'start', 'end', 'duration_minutes', 'due'];

/**
 * Edita um item. Sem `occurrence_date`, muda o item (numa série, a série inteira, mas não o
 * horário: mover a série mudaria a âncora dos desvios já feitos; isso fica no app). Com
 * `occurrence_date`, muda só aquela ocorrência: título, observações e horário, o mesmo desvio
 * que o app grava (ADR-0004). Tudo passa pela validação do sync (`itens.editar`, `esquemaItem`,
 * congelamento do esforço) e chega aos aparelhos no próximo pull.
 */
export async function editarItem(
  r: Repositorios,
  id: string,
  ocorrencia: string | null,
  p: PedidoDeEdicao,
): Promise<ItemV1> {
  if (!z.uuid().safeParse(id).success) throw naoAcheiItem();
  const campos = Object.keys(p).filter((k) => p[k as keyof PedidoDeEdicao] !== undefined);
  if (!campos.length) throw invalido('nada para alterar: informe ao menos um campo');
  const linha = await r.itens.obterLinha(id);
  if (!linha) throw naoAcheiItem();
  const ehTarefa = linha.kind === 'task';

  const soDeEvento = ['start', 'end', 'duration_minutes', 'all_day'].find(
    (k) => ehTarefa && k in p,
  );
  if (soDeEvento) throw invalido(`tarefa não tem ${soDeEvento}: use due`, soDeEvento);
  if (!ehTarefa && 'due' in p) throw invalido('evento não tem due: use start e end', 'due');
  const soDeTarefa = ['effort', 'attribute', 'secondary_attribute'].find(
    (k) => !ehTarefa && k in p,
  );
  if (soDeTarefa) throw invalido(`evento não tem ${soDeTarefa}`, soDeTarefa);

  if (ocorrencia !== null) {
    if (!linha.rrule) {
      throw invalido('esse item não se repete: não envie occurrence_date', 'occurrence_date');
    }
    const fora = campos.find((k) => !CAMPOS_DA_OCORRENCIA.includes(k));
    if (fora) {
      throw invalido(
        `numa ocorrência só mudam título, observações e horário; ${fora} é da série inteira (edite sem occurrence_date)`,
        fora,
      );
    }
    if (p.due === null) throw invalido('a ocorrência de uma série não fica sem prazo', 'due');
    const atual = await entradaDaOcorrencia(r, id, ocorrencia);
    if (!atual) {
      throw new ErroV1(404, 'not_found', 'nessa data o item não acontece (ou foi cancelado)');
    }
    const m: Parameters<Repositorios['ocorrencias']['registrar']>[3] = {};
    if (p.title !== undefined) m.titleOverride = p.title;
    if (p.notes !== undefined) m.notesOverride = notaLimpa(p.notes);
    if (ehTarefa && p.due) {
      const prazo = prazoDaTarefa(p.due);
      if (prazo.allDay !== linha.allDay) {
        throw invalido(
          linha.allDay
            ? 'essa série tem prazo só de data: envie due como data, como 2026-09-26'
            : 'essa série tem prazo com hora: envie due com hora e fuso',
          'due',
        );
      }
      m.startAt = new Date(prazo.dueAt);
      m.endAt = null;
    } else if (!ehTarefa && (p.start || p.end || p.duration_minutes)) {
      const { inicio, fim } = horarioDaEdicao(p, linha.allDay, atual.startAt!, atual.endAt);
      m.startAt = inicio;
      m.endAt = fim;
    }
    await r.ocorrencias.registrar(id, ocorrencia, 'alterar', m);
    const e = await entradaDaOcorrencia(r, id, ocorrencia);
    return ehTarefa ? tarefaV1(deEntrada(e!)) : eventoV1(deEntrada(e!));
  }

  const mudaHorario = ['start', 'end', 'duration_minutes', 'all_day', 'due'].find((k) => k in p);
  if (linha.rrule && mudaHorario) {
    throw invalido(
      'essa série se repete: para mudar o horário de um dia, informe occurrence_date; para mover a série inteira, use o app',
      mudaHorario,
    );
  }

  const mudancas: Partial<ItemWire> = {};
  if (p.title !== undefined) mudancas.title = p.title;
  if (p.notes !== undefined) mudancas.notes = notaLimpa(p.notes);
  if (p.reminders_minutes_before !== undefined) {
    mudancas.remindersMinutesBefore = normalizarLembretes(p.reminders_minutes_before);
  }
  if (p.effort !== undefined) mudancas.effort = p.effort;
  if (p.attribute !== undefined) mudancas.primaryAttribute = p.attribute;
  if (p.secondary_attribute !== undefined) mudancas.secondaryAttribute = p.secondary_attribute;
  const primario = p.attribute ?? linha.primaryAttribute;
  const secundario =
    p.secondary_attribute !== undefined ? p.secondary_attribute : linha.secondaryAttribute;
  if (ehTarefa && secundario !== null && secundario === primario) {
    throw invalido('secondary_attribute precisa ser diferente de attribute', 'secondary_attribute');
  }
  if (ehTarefa && p.due !== undefined) {
    if (p.due === null) {
      mudancas.dueAt = null;
      mudancas.allDay = false;
    } else {
      Object.assign(mudancas, prazoDaTarefa(p.due));
    }
  }
  if (!ehTarefa && mudaHorario) {
    const allDay = p.all_day ?? linha.allDay;
    if (p.all_day !== undefined && p.all_day !== linha.allDay && p.start === undefined) {
      throw invalido('ao mudar all_day, informe start no novo formato', 'start');
    }
    const { inicio, fim } = horarioDaEdicao(p, allDay, linha.startAt!, linha.endAt);
    mudancas.startAt = inicio.toISOString();
    mudancas.endAt = fim.toISOString();
    mudancas.allDay = allDay;
  }
  try {
    await r.itens.editar(id, mudancas);
  } catch (e) {
    if (e instanceof ErroDeOcorrencia && e.status === 409) {
      throw new ErroV1(
        409,
        'conflict',
        'o esforço e os atributos já estão congelados: a tarefa entrou no dia e não muda mais',
      );
    }
    throw e;
  }
  const atualizado = (await r.itens.obterLinha(id))!;
  return ehTarefa ? tarefaV1(deLinha(atualizado)) : eventoV1(deLinha(atualizado));
}

/**
 * Novo horário de um evento editado. O que não vier é mantido: mover só o início preserva a
 * duração; mudar só o fim mantém o início. Dia inteiro: `start` e `end` são datas, `end` é o
 * último dia, inclusive.
 */
function horarioDaEdicao(
  p: PedidoDeEdicao,
  allDay: boolean,
  inicioAtual: Date,
  fimAtual: Date | null,
): { inicio: Date; fim: Date } {
  const duracaoAtual = fimAtual ? fimAtual.getTime() - inicioAtual.getTime() : 3_600_000;
  const base = {
    ...(p.end !== undefined ? { end: p.end } : {}),
    ...(p.duration_minutes !== undefined ? { duration_minutes: p.duration_minutes } : {}),
  };
  if (allDay) {
    const start = p.start ?? diaDe(inicioAtual);
    if (p.start !== undefined && p.end === undefined && p.duration_minutes === undefined) {
      // Mover só o início mantém quantos dias o evento tinha.
      const dias = Math.max(1, Math.round(duracaoAtual / DIA_MS));
      return horarioDoEvento({ start, end: somarDias(p.start, dias - 1), all_day: true });
    }
    return horarioDoEvento({ start, ...base, all_day: true });
  }
  const start = p.start ?? isoComFuso(inicioAtual);
  if (p.end === undefined && p.duration_minutes === undefined) {
    // Dia inteiro que passa a ter hora começa com 60 min, como na criação.
    const minutos = p.all_day === false ? 60 : Math.max(1, Math.round(duracaoAtual / 60_000));
    return horarioDoEvento({
      start,
      duration_minutes: minutos,
      all_day: false,
    });
  }
  return horarioDoEvento({ start, ...base, all_day: false });
}
