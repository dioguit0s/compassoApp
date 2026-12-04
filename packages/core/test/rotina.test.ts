import { describe, expect, it } from 'vitest';
import {
  alternarDiaDaSemana,
  DIAS_UTEIS,
  esquemaAfazer,
  esquemaPasso,
  novoId,
  passosDoDia,
  progressoDaRotina,
  rotuloDosDias,
  separarAfazeres,
  TODOS_OS_DIAS,
  type PassoDaRotina,
} from '../src';

const passo = (p: Partial<PassoDaRotina> & { id: string }): PassoDaRotina => ({
  title: p.id,
  time: null,
  weekdays: TODOS_OS_DIAS,
  notify: false,
  createdAt: new Date('2026-12-01T12:00:00Z'),
  deletedAt: null,
  ...p,
});

// 2026-12-03 é quinta; 2026-12-05, sábado.
const QUINTA = '2026-12-03';
const SABADO = '2026-12-05';

describe('passos do dia', () => {
  it('só os do dia da semana, por horário, sem horário no fim', () => {
    const passos = [
      passo({ id: 'ler' }),
      passo({ id: 'treino', time: '18:00', weekdays: DIAS_UTEIS }),
      passo({ id: 'agua', time: '07:00' }),
      passo({ id: 'apagado', deletedAt: new Date() }),
    ];
    expect(passosDoDia(passos, [], QUINTA).map((p) => p.id)).toEqual(['agua', 'treino', 'ler']);
    expect(passosDoDia(passos, [], SABADO).map((p) => p.id)).toEqual(['agua', 'ler']);
  });

  it('a marca vale só para o dia dela: amanhã volta desmarcado', () => {
    const passos = [passo({ id: 'a' }), passo({ id: 'b' })];
    const marcas = [{ stepId: 'a', date: QUINTA, deletedAt: null }];
    expect(progressoDaRotina(passosDoDia(passos, marcas, QUINTA))).toEqual({ feitos: 1, total: 2 });
    expect(progressoDaRotina(passosDoDia(passos, marcas, SABADO))).toEqual({ feitos: 0, total: 2 });
  });

  it('marca duplicada por dois aparelhos conta uma vez; marca excluída não conta', () => {
    const passos = [passo({ id: 'a' }), passo({ id: 'b' })];
    const marcas = [
      { stepId: 'a', date: QUINTA, deletedAt: null },
      { stepId: 'a', date: QUINTA, deletedAt: null },
      { stepId: 'b', date: QUINTA, deletedAt: new Date() },
    ];
    expect(progressoDaRotina(passosDoDia(passos, marcas, QUINTA))).toEqual({ feitos: 1, total: 2 });
  });
});

describe('dias da semana', () => {
  it('rótulos', () => {
    expect(rotuloDosDias(TODOS_OS_DIAS)).toBe('todos os dias');
    expect(rotuloDosDias(DIAS_UTEIS)).toBe('dias úteis');
    expect(rotuloDosDias(alternarDiaDaSemana(alternarDiaDaSemana(0, 1), 6))).toBe('seg, sáb');
  });
});

describe('esquemas', () => {
  const carimbos = {
    deletedAt: null,
    createdAt: '2026-12-03T12:00:00.000Z',
    updatedAt: '2026-12-03T12:00:00.000Z',
  };
  const base = {
    id: novoId(),
    title: 'x',
    time: '07:00',
    weekdays: 127,
    notify: true,
    ...carimbos,
  };

  it('passo: aviso exige horário, e ao menos um dia', () => {
    expect(esquemaPasso.safeParse(base).success).toBe(true);
    expect(esquemaPasso.safeParse({ ...base, time: null }).success).toBe(false);
    expect(esquemaPasso.safeParse({ ...base, time: null, notify: false }).success).toBe(true);
    expect(esquemaPasso.safeParse({ ...base, time: '24:00' }).success).toBe(false);
    expect(esquemaPasso.safeParse({ ...base, weekdays: 0 }).success).toBe(false);
    expect(esquemaPasso.safeParse({ ...base, weekdays: 128 }).success).toBe(false);
  });

  it('afazer: título não pode ser vazio', () => {
    const a = { id: novoId(), title: ' ', remindAt: null, doneAt: null, ...carimbos };
    expect(esquemaAfazer.safeParse(a).success).toBe(false);
    expect(esquemaAfazer.safeParse({ ...a, title: 'pilha' }).success).toBe(true);
  });
});

it('afazeres: abertos do mais novo, concluídos do último concluído', () => {
  const a = (id: string, criado: number, feito: number | null) => ({
    id,
    createdAt: new Date(criado),
    doneAt: feito === null ? null : new Date(feito),
  });
  const r = separarAfazeres([a('1', 1, null), a('2', 2, 50), a('3', 3, null), a('4', 4, 10)]);
  expect(r.abertos.map((x) => x.id)).toEqual(['3', '1']);
  expect(r.concluidos.map((x) => x.id)).toEqual(['2', '4']);
});
