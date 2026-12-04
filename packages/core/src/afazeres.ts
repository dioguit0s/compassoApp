/**
 * Afazeres (ADR-0019): lista simples de coisas a fazer. NÃO é `item`: não tem esforço nem
 * atributo, não aparece no calendário, não pesa na carga do dia e não gera XP nem moeda. O que
 * ocupa horário é compromisso; o que pontua é tarefa — os dois continuam em `items`.
 */
import { z } from 'zod';

const dataIso = z.iso.datetime({ offset: true });

export const esquemaAfazer = z.object({
  id: z.uuid(),
  title: z.string().trim().min(1, 'título vazio').max(500),
  /** Quando avisar; null = só na lista. Não é prazo: passar da hora não muda nada (§4.7). */
  remindAt: dataIso.nullable(),
  /** Quando foi concluído; null = aberto. */
  doneAt: dataIso.nullable(),
  deletedAt: dataIso.nullable(),
  createdAt: dataIso,
  updatedAt: dataIso,
});
export type AfazerWire = z.infer<typeof esquemaAfazer>;

interface AfazerDaLista {
  id: string;
  doneAt: Date | null;
  createdAt: Date;
}

/**
 * A lista na ordem da tela: abertos do mais novo para o mais antigo (o que acabou de ser digitado
 * aparece logo abaixo do campo) e concluídos do último concluído para o primeiro.
 */
export function separarAfazeres<T extends AfazerDaLista>(
  lista: T[],
): { abertos: T[]; concluidos: T[] } {
  const porId = (a: T, b: T) => b.id.localeCompare(a.id);
  return {
    abertos: lista
      .filter((a) => !a.doneAt)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || porId(a, b)),
    concluidos: lista
      .filter((a) => a.doneAt)
      .sort((a, b) => b.doneAt!.getTime() - a.doneAt!.getTime() || porId(a, b)),
  };
}
