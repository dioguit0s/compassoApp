import { describe, expect, it } from 'vitest';
import { agendaDoItem, prefixoDaAgenda } from '../src/agendasExternas';

describe('agendaDoItem (ADR-0020)', () => {
  const id = '01939a7e-0000-7000-8000-000000000001';

  it('acha a assinatura no prefixo do sourceUid, também com UID que tem dois-pontos', () => {
    expect(agendaDoItem(`${prefixoDaAgenda(id)}reuniao@google.com`)).toBe(id);
    expect(agendaDoItem(`${prefixoDaAgenda(id)}a:b#20261215`)).toBe(id);
  });

  it('item nativo ou da importação única não é de agenda', () => {
    expect(agendaDoItem(null)).toBeNull();
    expect(agendaDoItem(undefined)).toBeNull();
    expect(agendaDoItem('reuniao@google.com')).toBeNull();
    expect(agendaDoItem('agenda:')).toBeNull();
  });
});
