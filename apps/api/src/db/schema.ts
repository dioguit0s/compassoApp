import { ATRIBUTOS } from '@compasso/core';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  type AnyPgColumn,
  index,
  integer,
  pgPolicy,
  pgRole,
  pgTable,
  smallint,
  text,
  date,
  foreignKey,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Papel com que a API conecta. Não é dono das tabelas nem superusuário, então está sujeito ao
 * RLS. Criado fora das migrações (scripts/bootstrap.sql), porque papel é objeto do cluster.
 */
export const papelApp = pgRole('compasso_app').existing();

/** `userId` da transação corrente, definido pela camada de repositório com `SET LOCAL`. */
const usuarioAtual = sql`app_user_id()`;

const carimbos = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
};

export const users = pgTable(
  'users',
  {
    id: uuid().primaryKey(),
    displayName: text().notNull(),
    avatarKind: text({ enum: ['initials', 'uploaded'] })
      .notNull()
      .default('initials'),
    avatarPath: text(),
    accentColor: text().notNull(),
    /** Lembrete padrão de itens novos, em minutos antes (F8); null = sem lembrete. */
    defaultReminderMinutes: integer(),
    ...carimbos,
  },
  (t) => [
    check('users_avatar_kind_check', sql`${t.avatarKind} in ('initials', 'uploaded')`),
    check(
      'users_default_reminder_check',
      sql`${t.defaultReminderMinutes} is null or ${t.defaultReminderMinutes} between 0 and 10080`,
    ),
    check(
      'users_avatar_path_check',
      sql`(${t.avatarKind} = 'uploaded') = (${t.avatarPath} is not null)`,
    ),
    // A própria linha é o dono: a coluna comparada é `id`, não `user_id`.
    pgPolicy('users_dono', {
      for: 'all',
      to: papelApp,
      using: sql`${t.id} = ${usuarioAtual}`,
      withCheck: sql`${t.id} = ${usuarioAtual}`,
    }),
  ],
);

/**
 * Vínculo token → conta. Guarda só o SHA-256 do token: o valor em claro aparece uma vez, na
 * saída do script de criação de conta. Um token por aparelho permite revogar individualmente.
 */
export const apiTokens = pgTable(
  'api_tokens',
  {
    tokenHash: text().primaryKey(),
    /** Identificador público do token, para listar e revogar sem expor o hash (ADR-0012). */
    id: uuid()
      .notNull()
      .default(sql`gen_random_uuid()`),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    label: text().notNull(),
    /**
     * `session`: um aparelho, acesso total. `service`: integração servidor a servidor (a Luna),
     * gerado no app, só alcança /api/v1 e só com os escopos de `scopes` (ADR-0012).
     */
    kind: text({ enum: ['session', 'service'] })
      .notNull()
      .default('session'),
    scopes: text().array(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('api_tokens_user_id_idx').on(t.userId),
    uniqueIndex('api_tokens_id_idx').on(t.id),
    check('api_tokens_kind_check', sql`${t.kind} in ('session', 'service')`),
    check(
      'api_tokens_scopes_check',
      sql`(${t.kind} = 'service') = (${t.scopes} is not null) and (${t.scopes} is null or ${t.scopes} <@ array['agenda:read', 'agenda:write']::text[])`,
    ),
    pgPolicy('api_tokens_dono', {
      for: 'all',
      to: papelApp,
      using: sql`${t.userId} = ${usuarioAtual}`,
      withCheck: sql`${t.userId} = ${usuarioAtual}`,
    }),
  ],
);

/**
 * E-mail e senha da conta (F10, ADR-0008). Fora de `users` para que `GET /me` e o RLS de `users`
 * nunca toquem no hash. A API não lê esta tabela direto na entrada: `credencial_por_email` é
 * SECURITY DEFINER, porque antes do login não existe `app.user_id`.
 * O e-mail é gravado já normalizado (minúsculo, sem espaços) — o CHECK impede o contrário.
 */
export const credentials = pgTable(
  'credentials',
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id),
    email: text().notNull(),
    passwordHash: text().notNull(),
    ...carimbos,
  },
  (t) => [
    uniqueIndex('credentials_email_idx').on(t.email),
    check('credentials_email_check', sql`${t.email} = lower(btrim(${t.email}))`),
    pgPolicy('credentials_dono', {
      for: 'all',
      to: papelApp,
      using: sql`${t.userId} = ${usuarioAtual}`,
      withCheck: sql`${t.userId} = ${usuarioAtual}`,
    }),
  ],
);

/**
 * Convites de cadastro (F10, ADR-0008). Criados pelo administrador por script; o código em claro
 * aparece uma vez. A API não tem privilégio nenhum aqui: resgatar é `cadastrar_conta`, SECURITY
 * DEFINER, que consome o convite e cria a conta na mesma transação.
 */
export const invites = pgTable(
  'invites',
  {
    codeHash: text().primaryKey(),
    note: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    usedBy: uuid().references(() => users.id),
  },
  (t) => [
    check('invites_used_check', sql`(${t.usedAt} is null) = (${t.usedBy} is null)`),
    // Nega tudo ao papel da API (que nem tem GRANT aqui): a política existe para a regra "toda
    // tabela tem RLS e política" valer sem exceção (test/rls.test.ts).
    pgPolicy('invites_nenhum', {
      for: 'all',
      to: papelApp,
      using: sql`false`,
      withCheck: sql`false`,
    }),
  ],
);

const tz = { withTimezone: true } as const;
const listaAtributos = sql.raw(ATRIBUTOS.map((a) => `'${a}'`).join(', '));

/**
 * Tarefa e evento na mesma tabela (especificação §5). Os invariantes que dependem só da própria
 * linha são CHECK: valem até contra um retry com bug ou uma edição manual no psql.
 *
 * Três carimbos de tempo com papéis diferentes:
 * - `updated_at`: relógio do APARELHO que fez a última edição. Decide o last-write-wins.
 * - `server_updated_at`: relógio do SERVIDOR na última escrita aceita, preenchido por trigger.
 *   É a única coluna que o cursor do pull consulta — o relógio do aparelho nunca entra nele.
 * - `deleted_at`: tombstone. A linha só sai fisicamente pela purga, depois da retenção.
 */
export const items = pgTable(
  'items',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    title: text().notNull(),
    notes: text(),
    kind: text({ enum: ['task', 'event'] }).notNull(),
    effort: smallint(),
    effortLockedAt: timestamp(tz),
    primaryAttribute: text({ enum: ATRIBUTOS }),
    secondaryAttribute: text({ enum: ATRIBUTOS }),
    dueAt: timestamp(tz),
    startAt: timestamp(tz),
    endAt: timestamp(tz),
    allDay: boolean().notNull().default(false),
    timezone: text().notNull(),
    rrule: text(),
    recurrenceEndsAt: timestamp(tz),
    status: text({ enum: ['open', 'done'] })
      .notNull()
      .default('open'),
    completedAt: timestamp(tz),
    /** UID do VEVENT de origem na importação de ICS; null para itens nativos. */
    sourceUid: text(),
    /**
     * Disciplina de prova/trabalho (F5). A FK composta (user_id, course_id) → courses, com
     * ON DELETE SET NULL (course_id), está na migração 0009 (o Drizzle não expressa o SET NULL de
     * uma coluna só): excluir a disciplina não exclui a prova.
     */
    courseId: uuid(),
    postponeCount: integer().notNull().default(0),
    /** Espelho do primeiro lembrete, para as versões do app que só conhecem um (ADR-0018). */
    reminderMinutesBefore: integer(),
    /** Lembretes em minutos antes: até 5, sem repetição, em ordem crescente (ADR-0018). */
    remindersMinutesBefore: integer()
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    deletedAt: timestamp(tz),
    createdAt: timestamp(tz).notNull(),
    updatedAt: timestamp(tz).notNull(),
    serverUpdatedAt: timestamp(tz)
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index('items_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    index('items_user_id_start_at_idx').on(t.userId, t.startAt),
    index('items_user_id_due_at_idx').on(t.userId, t.dueAt),
    index('items_deleted_at_idx').on(t.deletedAt),
    index('items_user_id_course_id_idx').on(t.userId, t.courseId),
    // Alvo da FK composta de item_occurrences: o desvio só aponta para item da mesma conta.
    uniqueIndex('items_user_id_id_idx').on(t.userId, t.id),
    // Reimportar o mesmo .ics atualiza em vez de duplicar (especificação §6.5).
    uniqueIndex('items_user_id_source_uid_idx').on(t.userId, t.sourceUid),
    check('items_kind_check', sql`${t.kind} in ('task', 'event')`),
    check('items_status_check', sql`${t.status} in ('open', 'done')`),
    check('items_effort_check', sql`${t.effort} in (1, 2, 3, 5, 8)`),
    check('items_primary_attribute_check', sql`${t.primaryAttribute} in (${listaAtributos})`),
    check('items_secondary_attribute_check', sql`${t.secondaryAttribute} in (${listaAtributos})`),
    check(
      'items_task_campos_check',
      sql`${t.kind} <> 'task' or (${t.startAt} is null and ${t.endAt} is null and ${t.effort} is not null)`,
    ),
    check(
      'items_event_campos_check',
      sql`${t.kind} <> 'event' or (${t.dueAt} is null and ${t.startAt} is not null)`,
    ),
    check('items_intervalo_check', sql`${t.endAt} is null or ${t.endAt} >= ${t.startAt}`),
    check('items_pontua_check', sql`(${t.effort} is null) = (${t.primaryAttribute} is null)`),
    check(
      'items_secundario_check',
      sql`${t.secondaryAttribute} is null or (${t.primaryAttribute} is not null and ${t.secondaryAttribute} <> ${t.primaryAttribute})`,
    ),
    check('items_timezone_check', sql`length(${t.timezone}) > 0`),
    check('items_postpone_count_check', sql`${t.postponeCount} >= 0`),
    check('items_reminders_check', sql`cardinality(${t.remindersMinutesBefore}) <= 5`),
    pgPolicy('items_dono', {
      for: 'all',
      to: papelApp,
      using: sql`${t.userId} = ${usuarioAtual}`,
      withCheck: sql`${t.userId} = ${usuarioAtual}`,
    }),
  ],
);

/**
 * Desvios de ocorrência de série (especificação §5). Só vira linha quando a ocorrência desvia.
 * Identidade `(item_id, occurrence_date)` com índice único — o push faz LWW por ela, não pelo
 * `id`, para dois aparelhos que criem offline o desvio da mesma data convergirem (ADR-0004).
 */
export const itemOccurrences = pgTable(
  'item_occurrences',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    itemId: uuid().notNull(),
    occurrenceDate: date({ mode: 'string' }).notNull(),
    type: text({ enum: ['completed', 'cancelled', 'moved', 'edited'] }).notNull(),
    status: text({ enum: ['open', 'done'] })
      .notNull()
      .default('open'),
    completedAt: timestamp(tz),
    startAt: timestamp(tz),
    endAt: timestamp(tz),
    titleOverride: text(),
    notesOverride: text(),
    deletedAt: timestamp(tz),
    createdAt: timestamp(tz).notNull(),
    updatedAt: timestamp(tz).notNull(),
    serverUpdatedAt: timestamp(tz)
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    uniqueIndex('item_occurrences_item_data_idx').on(t.itemId, t.occurrenceDate),
    index('item_occurrences_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    index('item_occurrences_deleted_at_idx').on(t.deletedAt),
    foreignKey({
      name: 'item_occurrences_item_fk',
      columns: [t.userId, t.itemId],
      foreignColumns: [items.userId, items.id],
    }).onDelete('cascade'),
    check(
      'item_occurrences_type_check',
      sql`${t.type} in ('completed', 'cancelled', 'moved', 'edited')`,
    ),
    check('item_occurrences_status_check', sql`${t.status} in ('open', 'done')`),
    check(
      'item_occurrences_conclusao_check',
      sql`(${t.status} = 'done') = (${t.completedAt} is not null)`,
    ),
    check(
      'item_occurrences_intervalo_check',
      sql`${t.endAt} is null or (${t.startAt} is not null and ${t.endAt} >= ${t.startAt})`,
    ),
    pgPolicy('item_occurrences_dono', {
      for: 'all',
      to: papelApp,
      using: sql`${t.userId} = ${usuarioAtual}`,
      withCheck: sql`${t.userId} = ${usuarioAtual}`,
    }),
  ],
);

// ---- grade acadêmica (F5, especificação §5, ADR-0005) ---------------------------------------

const regexHora = sql.raw(`'^([01][0-9]|2[0-3]):[0-5][0-9]$'`);
const politica = (nome: string, userId: AnyPgColumn) =>
  pgPolicy(nome, {
    for: 'all',
    to: papelApp,
    using: sql`${userId} = ${usuarioAtual}`,
    withCheck: sql`${userId} = ${usuarioAtual}`,
  });
const colunasDeSync = {
  deletedAt: timestamp(tz),
  createdAt: timestamp(tz).notNull(),
  updatedAt: timestamp(tz).notNull(),
  serverUpdatedAt: timestamp(tz)
    .notNull()
    .default(sql`clock_timestamp()`),
};

export const semesters = pgTable(
  'semesters',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    label: text().notNull(),
    startDate: date({ mode: 'string' }).notNull(),
    endDate: date({ mode: 'string' }).notNull(),
    active: boolean().notNull().default(false),
    /** 'semester' | 'quadrimester' — só rótulo (ADR-0017). */
    kind: text({ enum: ['semester', 'quadrimester'] })
      .notNull()
      .default('semester'),
    ...colunasDeSync,
  },
  (t) => [
    uniqueIndex('semesters_user_id_id_idx').on(t.userId, t.id),
    index('semesters_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    check('semesters_intervalo_check', sql`${t.endDate} >= ${t.startDate}`),
    check('semesters_label_check', sql`length(${t.label}) > 0`),
    check('semesters_kind_check', sql`${t.kind} in ('semester', 'quadrimester')`),
    politica('semesters_dono', t.userId),
  ],
);

export const courses = pgTable(
  'courses',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    semesterId: uuid().notNull(),
    name: text().notNull(),
    code: text(),
    professor: text(),
    color: text().notNull(),
    defaultRoom: text(),
    notes: text(),
    ...colunasDeSync,
  },
  (t) => [
    uniqueIndex('courses_user_id_id_idx').on(t.userId, t.id),
    index('courses_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    foreignKey({
      name: 'courses_semester_fk',
      columns: [t.userId, t.semesterId],
      foreignColumns: [semesters.userId, semesters.id],
    }).onDelete('cascade'),
    check('courses_color_check', sql`${t.color} ~ '^#[0-9A-Fa-f]{6}$'`),
    check('courses_name_check', sql`length(${t.name}) > 0`),
    politica('courses_dono', t.userId),
  ],
);

export const classSlots = pgTable(
  'class_slots',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    courseId: uuid().notNull(),
    /** 0 = domingo … 6 = sábado. */
    weekday: smallint().notNull(),
    /** Hora de parede `HH:mm` — nunca timestamp (especificação §5). */
    startTime: text().notNull(),
    endTime: text().notNull(),
    room: text(),
    /** A cada quantas semanas, e em qual, contando do início do período (ADR-0017). */
    weekInterval: smallint().notNull().default(1),
    weekOffset: smallint().notNull().default(0),
    ...colunasDeSync,
  },
  (t) => [
    uniqueIndex('class_slots_user_id_id_idx').on(t.userId, t.id),
    index('class_slots_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    foreignKey({
      name: 'class_slots_course_fk',
      columns: [t.userId, t.courseId],
      foreignColumns: [courses.userId, courses.id],
    }).onDelete('cascade'),
    check('class_slots_weekday_check', sql`${t.weekday} between 0 and 6`),
    check('class_slots_start_time_check', sql`${t.startTime} ~ ${regexHora}`),
    check('class_slots_end_time_check', sql`${t.endTime} ~ ${regexHora}`),
    check('class_slots_intervalo_check', sql`${t.endTime} > ${t.startTime}`),
    check('class_slots_week_interval_check', sql`${t.weekInterval} between 1 and 4`),
    check(
      'class_slots_week_offset_check',
      sql`${t.weekOffset} >= 0 and ${t.weekOffset} < ${t.weekInterval}`,
    ),
    politica('class_slots_dono', t.userId),
  ],
);

export const classExceptions = pgTable(
  'class_exceptions',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    slotId: uuid().notNull(),
    date: date({ mode: 'string' }).notNull(),
    type: text({ enum: ['cancelled', 'room_change', 'extra'] }).notNull(),
    room: text(),
    note: text(),
    /** Só em `extra`: horário da reposição quando difere do regular (ADR-0005). */
    startTime: text(),
    endTime: text(),
    ...colunasDeSync,
  },
  (t) => [
    index('class_exceptions_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    index('class_exceptions_slot_id_date_idx').on(t.slotId, t.date),
    foreignKey({
      name: 'class_exceptions_slot_fk',
      columns: [t.userId, t.slotId],
      foreignColumns: [classSlots.userId, classSlots.id],
    }).onDelete('cascade'),
    check('class_exceptions_type_check', sql`${t.type} in ('cancelled', 'room_change', 'extra')`),
    check(
      'class_exceptions_sala_check',
      sql`${t.type} <> 'room_change' or length(coalesce(${t.room}, '')) > 0`,
    ),
    check(
      'class_exceptions_horario_check',
      sql`(${t.startTime} is null and ${t.endTime} is null) or (${t.type} = 'extra' and ${t.startTime} ~ ${regexHora} and ${t.endTime} ~ ${regexHora} and ${t.endTime} > ${t.startTime})`,
    ),
    politica('class_exceptions_dono', t.userId),
  ],
);

// ---- gamificação (F6/F7): eventos de conclusão e ledger (ADR-0006) ---------------------------
// Append-only: a API tem só SELECT e INSERT nestas tabelas (migração 0011) — não existe caminho
// de UPDATE ou DELETE. Sem FK para items: o ledger sobrevive à purga do item (especificação §5).

export const completions = pgTable(
  'completions',
  {
    /** Gerado no aparelho no toque: é a chave de idempotência da conclusão. */
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    itemId: uuid().notNull(),
    occurrenceDate: date({ mode: 'string' }),
    action: text({ enum: ['complete', 'uncomplete'] }).notNull(),
    at: timestamp(tz).notNull(),
    /** Resultado do processamento no servidor: `creditar`, `estornar` ou o motivo do no-op. */
    efeito: text().notNull(),
    createdAt: timestamp(tz).notNull(),
    serverUpdatedAt: timestamp(tz)
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index('completions_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    index('completions_alvo_idx').on(t.userId, t.itemId, t.occurrenceDate),
    check('completions_action_check', sql`${t.action} in ('complete', 'uncomplete')`),
    politica('completions_dono', t.userId),
  ],
);

export const xpEntries = pgTable(
  'xp_entries',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    itemId: uuid().notNull(),
    occurrenceDate: date({ mode: 'string' }),
    completionId: uuid()
      .notNull()
      .references(() => completions.id),
    attribute: text({ enum: ATRIBUTOS }).notNull(),
    /** Décimos inteiros; negativo só em estorno. */
    points: integer().notNull(),
    earnedAt: timestamp(tz).notNull(),
    serverUpdatedAt: timestamp(tz)
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    // Janela de 30 dias do radar (especificação §5).
    index('xp_entries_user_id_attribute_earned_at_idx').on(t.userId, t.attribute, t.earnedAt),
    index('xp_entries_alvo_idx').on(t.userId, t.itemId, t.occurrenceDate),
    index('xp_entries_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    check('xp_entries_attribute_check', sql`${t.attribute} in (${listaAtributos})`),
    check('xp_entries_points_check', sql`${t.points} <> 0`),
    politica('xp_entries_dono', t.userId),
  ],
);

export const coinEntries = pgTable(
  'coin_entries',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    /** + ganho, − resgate ou estorno. O saldo é a soma, sem campo materializado (§5). */
    amount: integer().notNull(),
    source: text({ enum: ['task', 'redemption'] }).notNull(),
    /** Conclusão (source = task) ou resgate (source = redemption) que gerou o lançamento. */
    refId: uuid().notNull(),
    createdAt: timestamp(tz).notNull(),
    serverUpdatedAt: timestamp(tz)
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index('coin_entries_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    index('coin_entries_ref_idx').on(t.userId, t.refId),
    check('coin_entries_source_check', sql`${t.source} in ('task', 'redemption')`),
    check('coin_entries_amount_check', sql`${t.amount} <> 0`),
    politica('coin_entries_dono', t.userId),
  ],
);

// ---- afazeres e rotina (ADR-0019): fora de `items`, sem pontuação ------------------------------

export const todos = pgTable(
  'todos',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    title: text().notNull(),
    /** Quando avisar; null = só na lista. */
    remindAt: timestamp(tz),
    doneAt: timestamp(tz),
    ...colunasDeSync,
  },
  (t) => [
    index('todos_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    check('todos_title_check', sql`length(${t.title}) > 0`),
    politica('todos_dono', t.userId),
  ],
);

export const routineSteps = pgTable(
  'routine_steps',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    title: text().notNull(),
    /** `HH:mm`, hora de parede em São Paulo; null = a qualquer hora. */
    time: text(),
    /** Máscara de 7 bits: bit 0 = domingo. */
    weekdays: integer().notNull(),
    notify: boolean().notNull().default(false),
    ...colunasDeSync,
  },
  (t) => [
    uniqueIndex('routine_steps_user_id_id_idx').on(t.userId, t.id),
    index('routine_steps_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    check('routine_steps_title_check', sql`length(${t.title}) > 0`),
    check('routine_steps_time_check', sql`${t.time} is null or ${t.time} ~ ${regexHora}`),
    check('routine_steps_weekdays_check', sql`${t.weekdays} between 1 and 127`),
    check('routine_steps_notify_check', sql`not ${t.notify} or ${t.time} is not null`),
    politica('routine_steps_dono', t.userId),
  ],
);

/**
 * Passo feito num dia. Sem índice único em (passo, dia) de propósito: dois aparelhos que marcam
 * offline criam duas linhas, e "feito" é existir alguma viva (ADR-0019).
 */
export const routineChecks = pgTable(
  'routine_checks',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    stepId: uuid().notNull(),
    date: date({ mode: 'string' }).notNull(),
    ...colunasDeSync,
  },
  (t) => [
    index('routine_checks_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    index('routine_checks_user_id_step_id_idx').on(t.userId, t.stepId),
    foreignKey({
      name: 'routine_checks_step_fk',
      columns: [t.userId, t.stepId],
      foreignColumns: [routineSteps.userId, routineSteps.id],
    }).onDelete('cascade'),
    politica('routine_checks_dono', t.userId),
  ],
);

// ---- economia (F7, especificação §4.6, ADR-0007) ---------------------------------------------

export const rewards = pgTable(
  'rewards',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    name: text().notNull(),
    price: integer().notNull(),
    cooldownDays: integer().notNull().default(0),
    /** Carência: o preço só vale a partir daqui (a segunda-feira seguinte à criação). */
    priceEffectiveFrom: date({ mode: 'string' }).notNull(),
    pendingPrice: integer(),
    pendingFrom: date({ mode: 'string' }),
    active: boolean().notNull().default(true),
    ...colunasDeSync,
  },
  (t) => [
    uniqueIndex('rewards_user_id_id_idx').on(t.userId, t.id),
    index('rewards_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    check('rewards_price_check', sql`${t.price} > 0`),
    check('rewards_pending_price_check', sql`${t.pendingPrice} is null or ${t.pendingPrice} > 0`),
    check('rewards_pendente_check', sql`(${t.pendingPrice} is null) = (${t.pendingFrom} is null)`),
    check('rewards_cooldown_check', sql`${t.cooldownDays} >= 0`),
    check('rewards_name_check', sql`length(${t.name}) > 0`),
    politica('rewards_dono', t.userId),
  ],
);

/**
 * Resgates: append-only (SELECT e INSERT para a API). `price_paid` é gravado no resgate e nunca
 * recalculado; `reward_name` guarda o nome da época, para o histórico sobreviver à purga da
 * recompensa (por isso também não há FK).
 */
export const redemptions = pgTable(
  'redemptions',
  {
    /** Chave de idempotência do resgate (header Idempotency-Key). */
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    rewardId: uuid().notNull(),
    rewardName: text().notNull(),
    pricePaid: integer().notNull(),
    redeemedAt: timestamp(tz).notNull(),
    serverUpdatedAt: timestamp(tz)
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index('redemptions_user_id_reward_idx').on(t.userId, t.rewardId, t.redeemedAt),
    index('redemptions_user_id_server_updated_at_idx').on(t.userId, t.serverUpdatedAt),
    check('redemptions_price_paid_check', sql`${t.pricePaid} > 0`),
    politica('redemptions_dono', t.userId),
  ],
);

/**
 * Agendas externas assinadas pelo link iCal secreto (ADR-0020). Só do servidor: não sincroniza
 * com os aparelhos — eles recebem os eventos como itens comuns. A URL é um segredo (quem a tem lê
 * a agenda) e nunca volta inteira para o app. Excluir a assinatura apaga a linha (os itens dela
 * vão para a lixeira); não há tombstone porque nenhum aparelho guarda cópia desta tabela.
 *
 * - `last_attempt_at`: última tentativa de baixar, com ou sem sucesso; o agendador usa para saber
 *   quem está vencido, então uma agenda quebrada não é tentada a cada minuto.
 * - `last_synced_at`: último sucesso. `last_error`: mensagem da última falha (null depois de um
 *   sucesso).
 */
export const calendarSubscriptions = pgTable(
  'calendar_subscriptions',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    name: text().notNull(),
    url: text().notNull(),
    lastAttemptAt: timestamp(tz),
    lastSyncedAt: timestamp(tz),
    lastError: text(),
    createdAt: timestamp(tz).notNull(),
    updatedAt: timestamp(tz).notNull(),
  },
  (t) => [
    index('calendar_subscriptions_user_id_idx').on(t.userId),
    index('calendar_subscriptions_last_attempt_at_idx').on(t.lastAttemptAt),
    check('calendar_subscriptions_name_check', sql`length(${t.name}) between 1 and 100`),
    check('calendar_subscriptions_url_check', sql`${t.url} like 'https://%'`),
    politica('calendar_subscriptions_dono', t.userId),
  ],
);
