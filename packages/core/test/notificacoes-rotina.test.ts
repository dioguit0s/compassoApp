import { describe, expect, it } from 'vitest';
import {
  aplicarOrcamento,
  DIAS_UTEIS,
  instanteDoDisparo,
  listarDisparosDaRotina,
  listarDisparosDeAfazeres,
  planejarReagendamento,
  TODOS_OS_DIAS,
  type PassoDaRotina,
} from '../src';

// Quinta, 2026-12-03, 12:00 em São Paulo (UTC−3).
const AGORA = new Date('2026-12-03T15:00:00Z');
const passo = (p: Partial<PassoDaRotina> & { id: string }): PassoDaRotina => ({
  title: p.id,
  time: '18:00',
  weekdays: TODOS_OS_DIAS,
  notify: true,
  createdAt: new Date('2026-12-01T12:00:00Z'),
  deletedAt: null,
  ...p,
});

describe('avisos da rotina', () => {
  it('só os próximos 3 dias, na hora de São Paulo, sem o horário que já passou', () => {
    const d = listarDisparosDaRotina(
      [passo({ id: 'treino' }), passo({ id: 'agua', time: '07:00' })],
      [],
      AGORA,
    );
    expect(d.map((x) => [x.refId, x.instante.toISOString()])).toEqual([
      ['treino', '2026-12-03T21:00:00.000Z'],
      ['agua', '2026-12-04T10:00:00.000Z'],
      ['treino', '2026-12-04T21:00:00.000Z'],
      ['agua', '2026-12-05T10:00:00.000Z'],
      ['treino', '2026-12-05T21:00:00.000Z'],
    ]);
    expect(d[0]).toMatchObject({ tipo: 'rotina', dia: '2026-12-03', concluivel: true });
    expect(instanteDoDisparo(d[0]!.id)).toBe(d[0]!.instante.getTime());
  });

  it('marcado no dia, sem aviso ou fora do dia da semana não dispara', () => {
    const d = listarDisparosDaRotina(
      [
        passo({ id: 'feito' }),
        passo({ id: 'mudo', notify: false }),
        passo({ id: 'util', weekdays: DIAS_UTEIS }),
      ],
      [{ stepId: 'feito', date: '2026-12-03', deletedAt: null }],
      AGORA,
    );
    expect(d.map((x) => `${x.refId} ${x.dia}`).sort()).toEqual([
      'feito 2026-12-04',
      'feito 2026-12-05',
      'util 2026-12-03',
      'util 2026-12-04', // sábado, 05, fica de fora
    ]);
  });

  it('rotina cheia deixa vaga no orçamento para um compromisso distante', () => {
    const passos = Array.from({ length: 10 }, (_, i) => passo({ id: `p${i}`, time: '20:00' }));
    const longe = listarDisparosDeAfazeres(
      [
        {
          id: 'longe',
          title: 'longe',
          remindAt: new Date('2027-01-10T15:00:00Z'),
          doneAt: null,
          deletedAt: null,
        },
      ],
      AGORA,
    );
    const { selecao, descartados } = aplicarOrcamento([
      ...listarDisparosDaRotina(passos, [], AGORA),
      ...longe,
    ]);
    expect(selecao).toHaveLength(31);
    expect(descartados).toEqual([]);
  });
});

describe('avisos de afazeres', () => {
  const a = (id: string, remindAt: string | null, feito = false) => ({
    id,
    title: id,
    remindAt: remindAt ? new Date(remindAt) : null,
    doneAt: feito ? AGORA : null,
    deletedAt: null,
  });

  it('só aberto, com data futura', () => {
    const d = listarDisparosDeAfazeres(
      [
        a('b', '2026-12-10T15:00:00Z'),
        a('a', '2026-12-04T15:00:00Z'),
        a('sem', null),
        a('passou', '2026-12-03T14:00:00Z'),
        a('feito', '2026-12-05T15:00:00Z', true),
      ],
      AGORA,
    );
    expect(d.map((x) => x.refId)).toEqual(['a', 'b']);
  });

  it('mudar o título troca a notificação agendada', () => {
    const antes = listarDisparosDeAfazeres([a('x', '2026-12-04T15:00:00Z')], AGORA);
    const depois = listarDisparosDeAfazeres(
      [{ ...a('x', '2026-12-04T15:00:00Z'), title: 'outro' }],
      AGORA,
    );
    const plano = planejarReagendamento([antes[0]!.id], depois);
    expect(plano.cancelar).toEqual([antes[0]!.id]);
    expect(plano.agendar).toHaveLength(1);
    expect(planejarReagendamento([antes[0]!.id], antes)).toEqual({ cancelar: [], agendar: [] });
  });
});
