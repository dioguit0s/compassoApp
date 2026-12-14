/** Agendas externas pelo link iCal (ADR-0020): validação, assinatura, atualização e exclusão. */
import { agendaDoItem, prefixoDaAgenda } from '@compasso/core';
import { describe, expect, it } from 'vitest';
import {
  AtualizadorDeAgendas,
  ErroDeAgenda,
  identificacaoDaAgenda,
  normalizarUrlDaAgenda,
  type Baixar,
} from '../src/agendas';
import { criarApp } from '../src/app';
import { comToken, config } from './ajuda';
import { usarClientes, type Cliente } from './clientes';

const { ctx, doisAparelhos } = usarClientes();

const URL_TRABALHO =
  'https://calendar.google.com/calendar/ical/diogo%40empresa.com/private-abc123/basic.ics';
const URL_PESSOAL =
  'https://calendar.google.com/calendar/ical/diogo%40gmail.com/private-def456/basic.ics';

interface Evento {
  uid: string;
  titulo: string;
  inicio: string; // AAAAMMDDTHHMMSS, hora de São Paulo
  fim: string;
  rrule?: string;
  exdate?: string;
}

function ics(eventos: Evento[]): string {
  const linhas = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Google Inc//Google Calendar//EN'];
  for (const e of eventos) {
    linhas.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `SUMMARY:${e.titulo}`,
      `DTSTART;TZID=America/Sao_Paulo:${e.inicio}`,
      `DTEND;TZID=America/Sao_Paulo:${e.fim}`,
      ...(e.rrule ? [`RRULE:${e.rrule}`] : []),
      ...(e.exdate ? [`EXDATE;TZID=America/Sao_Paulo:${e.exdate}`] : []),
      'END:VEVENT',
    );
  }
  linhas.push('END:VCALENDAR');
  return linhas.join('\r\n');
}

const REUNIAO: Evento = {
  uid: 'reuniao@google.com',
  titulo: 'Reunião de equipe',
  inicio: '20261215T100000',
  fim: '20261215T110000',
};
const DAILY: Evento = {
  uid: 'daily@google.com',
  titulo: 'Daily',
  inicio: '20261214T090000',
  fim: '20261214T091500',
  rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR',
  exdate: '20261216T090000',
};

/** App com o download trocado por um mapa URL → .ics que o teste altera à vontade. */
function montar() {
  const feeds = new Map<string, string | Error>();
  let downloads = 0;
  const baixar: Baixar = async (url) => {
    downloads++;
    const f = feeds.get(url);
    if (f === undefined) throw new ErroDeAgenda(502, 'o Google não achou a agenda');
    if (f instanceof Error) throw f;
    return f;
  };
  const atualizador = new AtualizadorDeAgendas(ctx.env.banco, baixar);
  const app = criarApp(ctx.env.banco, config, atualizador);
  const pedir = async (token: string, caminho: string, init: RequestInit = {}) => {
    const r = await app.request(
      caminho,
      comToken(token, {
        ...init,
        headers: { 'content-type': 'application/json', ...init.headers },
      }),
    );
    return { status: r.status, corpo: (await r.json().catch(() => null)) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  return { feeds, atualizador, pedir, downloads: () => downloads };
}

async function sincronizar(c: Cliente) {
  c.online = true;
  await c.motor.sincronizar();
}

async function itensDaAgenda(userId: string, id: string) {
  const r = await ctx.dono.query(
    `select title, source_uid, deleted_at, reminders_minutes_before from items
     where user_id = $1 and source_uid like $2 order by source_uid`,
    [userId, `${prefixoDaAgenda(id)}%`],
  );
  return r.rows as {
    title: string;
    source_uid: string;
    deleted_at: Date | null;
    reminders_minutes_before: number[];
  }[];
}

describe('normalizarUrlDaAgenda', () => {
  it('aceita o endereço secreto do Google, também como webcal://', () => {
    expect(normalizarUrlDaAgenda(`  ${URL_TRABALHO} `)).toBe(URL_TRABALHO);
    expect(normalizarUrlDaAgenda(URL_TRABALHO.replace('https://', 'webcal://'))).toBe(URL_TRABALHO);
    expect(identificacaoDaAgenda(URL_TRABALHO)).toBe('diogo@empresa.com');
  });

  it('recusa http, outro host, porta e link que não é o iCal', () => {
    for (const ruim of [
      URL_TRABALHO.replace('https://', 'http://'),
      'https://exemplo.com/calendar/ical/x/basic.ics',
      'https://calendar.google.com:8443/calendar/ical/x/private-y/basic.ics',
      'https://calendar.google.com/calendar/embed?src=diogo%40gmail.com',
      'não é link',
    ]) {
      expect(() => normalizarUrlDaAgenda(ruim), ruim).toThrow(ErroDeAgenda);
    }
  });
});

describe('/agendas', () => {
  it('assina, lista sem a URL e entrega os eventos ao aparelho como itens só de leitura', async () => {
    const { token, userId, a } = await doisAparelhos('Agendas');
    await ctx.dono.query('update users set default_reminder_minutes = 10 where id = $1', [userId]);
    const { feeds, pedir } = montar();
    feeds.set(URL_TRABALHO, ics([REUNIAO, DAILY]));

    const r = await pedir(token, '/agendas', {
      method: 'POST',
      body: JSON.stringify({ name: 'Trabalho', url: URL_TRABALHO }),
    });
    expect(r.status).toBe(201);
    expect(r.corpo.resumo).toMatchObject({ criados: 2, desvios: 1, removidos: 0 });
    expect(r.corpo.agenda).toMatchObject({
      name: 'Trabalho',
      calendar: 'diogo@empresa.com',
      events: 2,
      lastError: null,
    });
    expect(JSON.stringify(r.corpo)).not.toContain('private-abc123');
    const id = r.corpo.agenda.id as string;

    const lista = await pedir(token, '/agendas');
    expect(lista.corpo).toHaveLength(1);
    expect(JSON.stringify(lista.corpo)).not.toContain('private-abc123');

    // Lembrete padrão da conta na criação; sem esforço, como na importação.
    const linhas = await itensDaAgenda(userId, id);
    expect(linhas.map((l) => l.reminders_minutes_before)).toEqual([[10], [10]]);

    await sincronizar(a);
    const noAparelho = a.repo.listar().filter((i) => agendaDoItem(i.sourceUid) === id);
    expect(noAparelho.map((i) => i.title).sort()).toEqual(['Daily', 'Reunião de equipe']);
    expect(noAparelho.every((i) => i.kind === 'event' && i.effort === null)).toBe(true);
  });

  it('a agenda manda: muda, some, cancela e volta; o lembrete do Compasso fica', async () => {
    const { token, userId, a } = await doisAparelhos('Agenda manda');
    const { feeds, pedir } = montar();
    feeds.set(URL_TRABALHO, ics([REUNIAO, DAILY]));
    const id = (
      await pedir(token, '/agendas', {
        method: 'POST',
        body: JSON.stringify({ name: 'Trabalho', url: URL_TRABALHO }),
      })
    ).corpo.agenda.id as string;
    await sincronizar(a);

    // No aparelho: lembrete novo na reunião e a daily excluída por engano.
    const reuniao = a.repo.listar().find((i) => i.title === 'Reunião de equipe')!;
    const daily = a.repo.listar().find((i) => i.title === 'Daily')!;
    a.tempo(1000);
    a.repo.editar(reuniao.id, { remindersMinutesBefore: [30] });
    a.repo.excluir(daily.id);
    await sincronizar(a);

    // No Google: a reunião muda de título, a exceção da daily sai, e entra um evento novo.
    feeds.set(
      URL_TRABALHO,
      ics([
        { ...REUNIAO, titulo: 'Reunião de equipe (sala 2)' },
        { ...DAILY, exdate: undefined },
        {
          uid: 'novo@google.com',
          titulo: 'Almoço',
          inicio: '20261217T120000',
          fim: '20261217T130000',
        },
      ]),
    );
    const r = await pedir(token, `/agendas/${id}/atualizar`, { method: 'POST' });
    expect(r.status).toBe(200);
    expect(r.corpo.resumo).toMatchObject({ criados: 1, atualizados: 2, removidos: 0 });

    let linhas = await itensDaAgenda(userId, id);
    expect(linhas.every((l) => l.deleted_at === null)).toBe(true); // a daily voltou
    const r2 = await ctx.dono.query(
      `select o.deleted_at from item_occurrences o join items i on i.id = o.item_id
       where i.user_id = $1 and i.source_uid like $2`,
      [userId, `${prefixoDaAgenda(id)}%`],
    );
    expect(r2.rows.every((l) => l.deleted_at !== null)).toBe(true); // o EXDATE sumiu

    await sincronizar(a);
    const reuniaoDepois = a.repo.obter(reuniao.id)!;
    expect(reuniaoDepois.title).toBe('Reunião de equipe (sala 2)');
    expect(reuniaoDepois.remindersMinutesBefore).toEqual([30]);
    expect(a.repo.obter(daily.id)?.deletedAt).toBeNull();

    // O almoço some do Google: vai para a lixeira no servidor e no aparelho.
    feeds.set(URL_TRABALHO, ics([REUNIAO, DAILY]));
    const r3 = await pedir(token, `/agendas/${id}/atualizar`, { method: 'POST' });
    expect(r3.corpo.resumo.removidos).toBe(1);
    linhas = await itensDaAgenda(userId, id);
    expect(linhas.filter((l) => l.deleted_at !== null).map((l) => l.title)).toEqual(['Almoço']);
    await sincronizar(a);
    expect(a.repo.listar().some((i) => i.title === 'Almoço')).toBe(false);
  });

  it('link que falha não cria nada; falha depois guarda o erro e mantém os eventos', async () => {
    const { token, userId } = await doisAparelhos('Agenda com erro');
    const { feeds, pedir } = montar();
    const falhou = await pedir(token, '/agendas', {
      method: 'POST',
      body: JSON.stringify({ name: 'Trabalho', url: URL_TRABALHO }),
    });
    expect(falhou.status).toBe(502);
    expect(falhou.corpo.erro).toContain('não achou');
    expect((await pedir(token, '/agendas')).corpo).toEqual([]);

    feeds.set(URL_TRABALHO, '<html>faça login</html>');
    const html = await pedir(token, '/agendas', {
      method: 'POST',
      body: JSON.stringify({ name: 'Trabalho', url: URL_TRABALHO }),
    });
    expect(html.status).toBe(502);

    const invalida = await pedir(token, '/agendas', {
      method: 'POST',
      body: JSON.stringify({ name: 'Trabalho', url: 'https://exemplo.com/a.ics' }),
    });
    expect(invalida.status).toBe(400);

    feeds.set(URL_TRABALHO, ics([REUNIAO]));
    const id = (
      await pedir(token, '/agendas', {
        method: 'POST',
        body: JSON.stringify({ name: 'Trabalho', url: URL_TRABALHO }),
      })
    ).corpo.agenda.id as string;
    feeds.set(URL_TRABALHO, new ErroDeAgenda(502, 'o Google recusou o link'));
    const r = await pedir(token, `/agendas/${id}/atualizar`, { method: 'POST' });
    expect(r.status).toBe(502);
    const [agenda] = (await pedir(token, '/agendas')).corpo;
    expect(agenda.lastError).toBe('o Google recusou o link');
    expect(agenda.events).toBe(1);
    expect((await itensDaAgenda(userId, id))[0]!.deleted_at).toBeNull();
  });

  it('duas agendas com o mesmo evento não colidem; excluir leva só os eventos dela', async () => {
    const { token, userId } = await doisAparelhos('Duas agendas');
    const { feeds, pedir } = montar();
    feeds.set(URL_TRABALHO, ics([REUNIAO]));
    feeds.set(URL_PESSOAL, ics([REUNIAO, DAILY]));
    const criar = async (name: string, url: string) =>
      (await pedir(token, '/agendas', { method: 'POST', body: JSON.stringify({ name, url }) }))
        .corpo.agenda.id as string;
    const trabalho = await criar('Trabalho', URL_TRABALHO);
    const pessoal = await criar('Pessoal', URL_PESSOAL);
    expect(await itensDaAgenda(userId, trabalho)).toHaveLength(1);
    expect(await itensDaAgenda(userId, pessoal)).toHaveLength(2);

    const renomeada = await pedir(token, `/agendas/${pessoal}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Casa' }),
    });
    expect(renomeada.corpo.name).toBe('Casa');

    const r = await pedir(token, `/agendas/${trabalho}`, { method: 'DELETE' });
    expect(r.corpo).toEqual({ removidos: 1 });
    expect((await itensDaAgenda(userId, trabalho))[0]!.deleted_at).not.toBeNull();
    expect((await itensDaAgenda(userId, pessoal)).every((l) => l.deleted_at === null)).toBe(true);
    expect((await pedir(token, '/agendas')).corpo.map((a: { name: string }) => a.name)).toEqual([
      'Casa',
    ]);
    expect((await pedir(token, `/agendas/${trabalho}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('cada conta só vê e atualiza as próprias agendas', async () => {
    const dono = await doisAparelhos('Dono da agenda');
    const outro = await doisAparelhos('Outra conta');
    const { feeds, pedir } = montar();
    feeds.set(URL_TRABALHO, ics([REUNIAO]));
    const id = (
      await pedir(dono.token, '/agendas', {
        method: 'POST',
        body: JSON.stringify({ name: 'Trabalho', url: URL_TRABALHO }),
      })
    ).corpo.agenda.id as string;
    expect((await pedir(outro.token, '/agendas')).corpo).toEqual([]);
    expect((await pedir(outro.token, `/agendas/${id}/atualizar`, { method: 'POST' })).status).toBe(
      404,
    );
    expect((await pedir(outro.token, `/agendas/${id}`, { method: 'DELETE' })).status).toBe(404);
    expect(await itensDaAgenda(outro.userId, id)).toEqual([]);
  });

  it('a varredura baixa só as vencidas, de todas as contas', async () => {
    const { token, userId } = await doisAparelhos('Varredura');
    const { feeds, pedir, atualizador, downloads } = montar();
    feeds.set(URL_TRABALHO, ics([REUNIAO]));
    const id = (
      await pedir(token, '/agendas', {
        method: 'POST',
        body: JSON.stringify({ name: 'Trabalho', url: URL_TRABALHO }),
      })
    ).corpo.agenda.id as string;
    const antes = downloads();
    feeds.set(URL_TRABALHO, ics([{ ...REUNIAO, titulo: 'Reunião mudou' }]));

    await atualizador.varrer(15); // acabou de ser baixada: não vence
    expect(downloads()).toBe(antes);
    expect((await itensDaAgenda(userId, id))[0]!.title).toBe('Reunião de equipe');

    await ctx.dono.query(
      `update calendar_subscriptions set last_attempt_at = now() - interval '16 minutes' where id = $1`,
      [id],
    );
    await atualizador.varrer(15);
    expect((await itensDaAgenda(userId, id))[0]!.title).toBe('Reunião mudou');
  });
});
