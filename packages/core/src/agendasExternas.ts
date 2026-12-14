/**
 * Agendas externas assinadas pelo link iCal (ADR-0020). Os eventos delas são itens comuns, criados
 * pelo servidor, marcados pelo `sourceUid` com o prefixo `agenda:<id da assinatura>:` seguido do
 * UID do evento. O prefixo, e não uma coluna nova, porque toda versão do app já guarda e devolve o
 * `sourceUid` intacto: nada muda no SQLite nem no transporte, e o app antigo segue funcionando.
 */
export const PREFIXO_AGENDA_EXTERNA = 'agenda:';

/** Mesmo teto do `sourceUid` no transporte (`esquemaItem`): acima dele o push do app recusaria. */
export const TAMANHO_MAXIMO_SOURCE_UID = 1000;

export function prefixoDaAgenda(assinaturaId: string): string {
  return `${PREFIXO_AGENDA_EXTERNA}${assinaturaId}:`;
}

/** Id da assinatura de onde o item veio, ou null para item nativo ou de importação única. */
export function agendaDoItem(sourceUid: string | null | undefined): string | null {
  if (!sourceUid?.startsWith(PREFIXO_AGENDA_EXTERNA)) return null;
  const resto = sourceUid.slice(PREFIXO_AGENDA_EXTERNA.length);
  const fim = resto.indexOf(':');
  return fim > 0 ? resto.slice(0, fim) : null;
}
