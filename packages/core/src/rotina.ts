/**
 * Rotina diária (ADR-0019): um checklist que se repete pelos dias da semana e volta desmarcado a
 * cada dia. NÃO é `item` nem série: passo não pontua, não vai para o calendário e não gera
 * ocorrência. Também não há sequência (streak) nem contagem de falhas — dia sem marcar é só um dia
 * sem marcar (especificação §1 e §4.7).
 *
 * O passo é a regra; a marca é o fato ("feito neste dia"). Só o que foi feito vira linha.
 */
import { z } from 'zod';
import { diaDaSemana, type Dia } from './calendario';
import { REGEX_HORA } from './grade';

const dataIso = z.iso.datetime({ offset: true });
const carimbos = {
  deletedAt: dataIso.nullable(),
  createdAt: dataIso,
  updatedAt: dataIso,
};

/** Dias da semana numa máscara de 7 bits: bit 0 = domingo … bit 6 = sábado. */
export const TODOS_OS_DIAS = 0b1111111;
export const DIAS_UTEIS = 0b0111110;

export function valeNoDiaDaSemana(mascara: number, diaSemana: number): boolean {
  return (mascara & (1 << diaSemana)) !== 0;
}

export function alternarDiaDaSemana(mascara: number, diaSemana: number): number {
  return mascara ^ (1 << diaSemana);
}

const NOMES = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/** "todos os dias", "dias úteis", "seg, qua, sex". */
export function rotuloDosDias(mascara: number): string {
  if (mascara === TODOS_OS_DIAS) return 'todos os dias';
  if (mascara === DIAS_UTEIS) return 'dias úteis';
  return NOMES.filter((_, i) => valeNoDiaDaSemana(mascara, i)).join(', ');
}

export const esquemaPasso = z
  .object({
    id: z.uuid(),
    title: z.string().trim().min(1, 'nome vazio').max(200),
    /** Hora de parede em São Paulo (ADR-0003); null = a qualquer hora do dia. */
    time: z.string().regex(REGEX_HORA, 'horário no formato HH:mm (00:00 a 23:59)').nullable(),
    weekdays: z.number().int().min(1, 'escolha ao menos um dia da semana').max(TODOS_OS_DIAS),
    notify: z.boolean(),
    ...carimbos,
  })
  .refine((p) => !p.notify || p.time !== null, 'aviso exige horário');
export type PassoWire = z.infer<typeof esquemaPasso>;

/**
 * "Feito neste dia". Sem unicidade por (passo, dia): dois aparelhos podem marcar o mesmo passo
 * offline e as duas linhas convivem — feito é existir alguma marca viva, e desmarcar exclui todas.
 */
export const esquemaMarca = z.object({
  id: z.uuid(),
  stepId: z.uuid(),
  date: z.iso.date(),
  ...carimbos,
});
export type MarcaWire = z.infer<typeof esquemaMarca>;

export interface PassoDaRotina {
  id: string;
  title: string;
  time: string | null;
  weekdays: number;
  notify: boolean;
  createdAt: Date;
  deletedAt: unknown;
}

export interface MarcaDaRotina {
  stepId: string;
  date: Dia;
  deletedAt: unknown;
}

export type PassoDoDia<T extends PassoDaRotina = PassoDaRotina> = T & { feito: boolean };

/** Os passos de um dia: com horário primeiro, em ordem; os sem horário no fim, por criação. */
export function passosDoDia<T extends PassoDaRotina>(
  passos: T[],
  marcas: MarcaDaRotina[],
  dia: Dia,
): PassoDoDia<T>[] {
  const semana = diaDaSemana(dia);
  const feitos = new Set(marcas.filter((m) => !m.deletedAt && m.date === dia).map((m) => m.stepId));
  return passos
    .filter((p) => !p.deletedAt && valeNoDiaDaSemana(p.weekdays, semana))
    .sort(
      (a, b) =>
        (a.time ?? '99').localeCompare(b.time ?? '99') ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    )
    .map((p) => ({ ...p, feito: feitos.has(p.id) }));
}

export function progressoDaRotina(passos: { feito: boolean }[]): { feitos: number; total: number } {
  return { feitos: passos.filter((p) => p.feito).length, total: passos.length };
}
