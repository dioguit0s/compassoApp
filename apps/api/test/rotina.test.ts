/** Afazeres e rotina (ADR-0019): repositório local, sync entre aparelhos, isolamento e purga. */
import {
  MotorDeSync,
  passosDoDia,
  type LinhasSync,
  type RespostaPull,
  type RespostaPush,
} from '@compasso/core';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { comToken } from './ajuda';
import { DIA, novoEvento, usarClientes, type Cliente } from './clientes';

const { ctx, criarCliente, doisAparelhos } = usarClientes();
const HOJE = '2026-12-03'; // quinta
const TODOS = 127;

async function sincronizar(...cs: Cliente[]) {
  for (const c of cs) {
    c.online = true;
    await c.motor.sincronizar();
  }
}

const afazeres = (c: Cliente) => c.repo.consultaAfazeres().all();
const doDia = (c: Cliente, dia = HOJE) => {
  const q = c.repo.consultasDaRotina(dia, dia);
  return passosDoDia(q.passos.all(), q.marcas.all(), dia);
};

describe('afazeres', () => {
  it('criado offline com aviso chega ao outro aparelho; concluir e reabrir também', async () => {
    const { a, b } = await doisAparelhos('Afazeres');
    const aviso = new Date('2026-12-04T13:30:00.000Z');
    const x = a.repo.criarAfazer('  comprar pilha ', aviso);
    a.repo.criarAfazer('sem aviso');
    await sincronizar(a, b);
    expect(afazeres(b)).toHaveLength(2);
    expect(afazeres(b).find((t) => t.id === x.id)).toMatchObject({
      title: 'comprar pilha',
      remindAt: aviso,
      doneAt: null,
      dirty: false,
    });

    b.tempo(1000);
    b.repo.concluirAfazer(x.id);
    const feitoEm = afazeres(b).find((t) => t.id === x.id)!.doneAt;
    b.tempo(1000);
    b.repo.concluirAfazer(x.id); // de novo: mantém a primeira data
    expect(afazeres(b).find((t) => t.id === x.id)!.doneAt).toEqual(feitoEm);
    await sincronizar(b, a);
    expect(afazeres(a).find((t) => t.id === x.id)!.doneAt).toEqual(feitoEm);

    a.tempo(5000);
    a.repo.concluirAfazer(x.id, false);
    await sincronizar(a, b);
    expect(afazeres(b).find((t) => t.id === x.id)!.doneAt).toBeNull();
  });

  it('excluir vai para a lixeira e restaurar volta nos dois aparelhos', async () => {
    const { a, b } = await doisAparelhos('Afazeres lixeira');
    const x = a.repo.criarAfazer('some e volta');
    await sincronizar(a, b);
    a.tempo(1000);
    a.repo.excluirAfazeres([x.id]);
    await sincronizar(a, b);
    expect(afazeres(b)).toEqual([]);
    expect(
      b.repo
        .consultaAfazeresExcluidos()
        .all()
        .map((t) => t.id),
    ).toEqual([x.id]);
    b.tempo(5000);
    b.repo.restaurarAfazeres([x.id]);
    await sincronizar(b, a);
    expect(afazeres(a).map((t) => t.id)).toEqual([x.id]);
  });

  it('título vazio é recusado no aparelho', async () => {
    const { a } = await doisAparelhos('Afazer vazio');
    expect(() => a.repo.criarAfazer('   ')).toThrow(/título vazio/);
  });

  it('não entra na agenda nem gera pontos', async () => {
    const { a, token } = await doisAparelhos('Afazer fora da agenda');
    const x = a.repo.criarAfazer('hoje', new Date('2026-12-03T15:00:00Z'));
    a.repo.concluirAfazer(x.id);
    await sincronizar(a);
    const r = await ctx.env.app.request(
      '/agenda?from=2026-12-03T03:00:00Z&to=2026-12-04T03:00:00Z',
      comToken(token),
    );
    expect(await r.json()).toEqual({ entradas: [], aulas: [] });
    expect(a.repo.saldo()).toBe(0);
  });
});

describe('rotina', () => {
  it('passo e marca sincronizam; desmarcar também; outro dia fica desmarcado', async () => {
    const { a, b } = await doisAparelhos('Rotina');
    const p = a.repo.criarPasso({ title: 'Água', time: '07:00', weekdays: TODOS, notify: true });
    a.repo.marcarPasso(p.id, HOJE);
    a.repo.marcarPasso(p.id, HOJE); // idempotente
    await sincronizar(a, b);
    expect(doDia(b)).toMatchObject([{ id: p.id, time: '07:00', notify: true, feito: true }]);
    expect(doDia(b, '2026-12-04')).toMatchObject([{ feito: false }]);
    expect(b.sqlite.prepare('select count(*) n from routine_checks').get()).toEqual({ n: 1 });

    b.tempo(5000);
    b.repo.marcarPasso(p.id, HOJE, false);
    await sincronizar(b, a);
    expect(doDia(a)).toMatchObject([{ feito: false }]);
  });

  it('os dois marcam offline: converge em feito, e um desmarcar depois vale nos dois', async () => {
    const { a, b } = await doisAparelhos('Rotina dupla');
    const p = a.repo.criarPasso({ title: 'Ler', time: null, weekdays: TODOS, notify: false });
    await sincronizar(a, b);
    a.repo.marcarPasso(p.id, HOJE);
    b.repo.marcarPasso(p.id, HOJE);
    await sincronizar(a, b, a);
    expect([doDia(a)[0]!.feito, doDia(b)[0]!.feito]).toEqual([true, true]);
    a.tempo(5000);
    a.repo.marcarPasso(p.id, HOJE, false);
    await sincronizar(a, b);
    expect([doDia(a)[0]!.feito, doDia(b)[0]!.feito]).toEqual([false, false]);
  });

  it('excluir o passo leva as marcas; aviso sem horário e passo inexistente são recusados', async () => {
    const { a, b } = await doisAparelhos('Rotina excluir');
    const p = a.repo.criarPasso({ title: 'Treino', time: null, weekdays: 2, notify: false });
    a.repo.marcarPasso(p.id, '2026-11-30');
    await sincronizar(a, b);
    a.tempo(1000);
    a.repo.excluirPasso(p.id);
    await sincronizar(a, b);
    const q = b.repo.consultasDaRotina('2026-01-01', '2026-12-31');
    expect([q.passos.all(), q.marcas.all()]).toEqual([[], []]);
    expect(() =>
      a.repo.criarPasso({ title: 'x', time: null, weekdays: TODOS, notify: true }),
    ).toThrow(/aviso exige horário/);
    expect(() => a.repo.marcarPasso(p.id, HOJE)).toThrow(/passo não encontrado/);
  });

  it('marca de passo de outra conta é ignorada, e nada vaza no pull', async () => {
    const um = await doisAparelhos('Rotina conta 1');
    const outro = await doisAparelhos('Rotina conta 2');
    const p = um.a.repo.criarPasso({ title: 'Meu', time: null, weekdays: TODOS, notify: false });
    um.a.repo.marcarPasso(p.id, HOJE);
    um.a.repo.criarAfazer('meu afazer');
    const marca = um.a.repo.sujos().marcas[0]!;
    await sincronizar(um.a, outro.a);
    expect(doDia(outro.a)).toEqual([]);
    expect(afazeres(outro.a)).toEqual([]);
    const id = marca.id.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
    const r = await ctx.env.app.request(
      '/sync/push',
      comToken(outro.token, {
        method: 'POST',
        body: JSON.stringify({ marcas: [{ ...marca, id }] }),
      }),
    );
    expect(((await r.json()) as RespostaPush).marcas).toEqual({ aplicados: [], ignorados: [id] });
  });
});

describe('purga, migração e compatibilidade', () => {
  it('purga do servidor leva afazer, passo e marca excluídos há mais de 30 dias', async () => {
    const { userId, token } = await ctx.env.admin.criarConta('Rotina purga');
    const c = criarCliente(token, Date.now() - 31 * DIA);
    const x = c.repo.criarAfazer('velho');
    const p = c.repo.criarPasso({ title: 'velho', time: null, weekdays: TODOS, notify: false });
    c.repo.marcarPasso(p.id, HOJE);
    c.repo.excluirAfazeres([x.id]);
    c.repo.excluirPasso(p.id);
    await sincronizar(c);
    await ctx.env.admin.purgarTombstones(30);
    for (const t of ['todos', 'routine_steps', 'routine_checks']) {
      const r = await ctx.dono.query(`select id from ${t} where user_id = $1`, [userId]);
      expect(r.rows, t).toEqual([]);
    }
  });

  it('aparelho que atualiza depois recebe o que já existia nas tabelas novas', async () => {
    const { a, b } = await doisAparelhos('Rotina migração');
    a.repo.criarAfazer('criado antes de B atualizar');
    await sincronizar(a, b);
    // B como estava antes da migração: cursor já depois da criação e nenhuma linha nova.
    b.sqlite.prepare('delete from todos').run();
    const cursor = { chave: 'cursor', valor: new Date(Date.now() + DIA).toISOString() };
    b.sqlite.prepare('update metadados set valor = @valor where chave = @chave').run(cursor);
    await sincronizar(b);
    expect(afazeres(b)).toEqual([]);
    b.sqlite.prepare('update metadados set valor = @valor where chave = @chave').run(cursor);

    const migracao = readFileSync(
      new URL('../../mobile/drizzle/0010_afazeres_e_rotina.sql', import.meta.url),
      'utf8',
    );
    b.sqlite.exec(migracao.split('--> statement-breakpoint').at(-1)!);
    await sincronizar(b);
    expect(afazeres(b)).toHaveLength(1);
  });

  it('cursor zerado pela migração ainda remove fantasmas de um aparelho parado', async () => {
    const { a, b, userId } = await doisAparelhos('Rotina fantasma');
    const x = a.repo.criar(novoEvento('some do servidor'));
    await sincronizar(a, b);
    await ctx.dono.query('delete from items where id = $1 and user_id = $2', [x.id, userId]);
    b.sqlite.prepare(`delete from metadados where chave = 'cursor'`).run();
    await sincronizar(b);
    expect(b.repo.obter(x.id)).toBeFalsy();
  });

  it('servidor anterior às tabelas novas: sync não falha e a linha continua suja', async () => {
    const { a } = await doisAparelhos('Servidor antigo');
    a.repo.criarAfazer('espera o servidor');
    const semNovas = <T extends object>(r: T) => {
      const c = { ...r } as Partial<LinhasSync>;
      delete c.afazeres;
      delete c.passos;
      delete c.marcas;
      return c as T;
    };
    const chamar = async (caminho: string, init?: RequestInit) =>
      (await ctx.env.app.request(caminho, comToken(a.token, init))).json();
    const motor = new MotorDeSync(a.repo, {
      push: async () =>
        semNovas((await chamar('/sync/push', { method: 'POST', body: '{}' })) as RespostaPush),
      pull: async () => semNovas((await chamar('/sync/pull')) as RespostaPull),
    });
    await motor.sincronizar();
    expect(afazeres(a)).toMatchObject([{ dirty: true }]);
    await sincronizar(a);
    expect(afazeres(a)).toMatchObject([{ dirty: false }]);
  });
});
