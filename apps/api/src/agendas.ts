/**
 * Agendas externas pelo link iCal secreto (ADR-0020): só leitura, da agenda para o Compasso. O
 * servidor baixa o .ics de cada assinatura a cada `AGENDAS_INTERVALO_MINUTOS` e aplica com o mesmo
 * conversor da importação única (§6.5), com uma diferença: a agenda de origem manda. O que some
 * dela vai para a lixeira, o que foi excluído no Compasso volta. Os aparelhos recebem os eventos
 * como itens comuns, pelo sync de sempre, então os lembretes continuam funcionando sem rede.
 */
import { novoId, prefixoDaAgenda, TAMANHO_MAXIMO_SOURCE_UID } from '@compasso/core';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { VariaveisAutenticadas } from './auth';
import type { Banco } from './db/banco';
import { planejarImportacao, type PlanoDeImportacao } from './ics';
import { LIMITE_ICS_BYTES } from './importacao';

/** Teto por conta: cada assinatura é um download a cada 15 min no servidor de casa. */
export const MAXIMO_DE_AGENDAS = 10;
const TEMPO_LIMITE_MS = 30_000;
/** Só o Google, por enquanto: a API baixa o que a pessoa cola, e isso não pode virar SSRF. */
const HOSTS_ACEITOS = new Set(['calendar.google.com']);

export class ErroDeAgenda extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 502,
    mensagem: string,
  ) {
    super(mensagem);
  }
}

/** Baixa o texto de um .ics. Trocável nos testes. */
export type Baixar = (url: string) => Promise<string>;

/**
 * Aceita o "Endereço secreto no formato iCal" do Google (https ou webcal) e devolve a URL https
 * normalizada, ou lança `ErroDeAgenda(400)` com o motivo para a tela.
 */
export function normalizarUrlDaAgenda(bruta: string): string {
  const texto = bruta.trim().replace(/^webcals?:\/\//i, 'https://');
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    throw new ErroDeAgenda(400, 'isso não parece um link: cole o endereço iCal completo');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new ErroDeAgenda(400, 'o link precisa começar com https://');
  }
  if (!HOSTS_ACEITOS.has(url.hostname.toLowerCase())) {
    throw new ErroDeAgenda(400, 'por enquanto só links do Google Agenda (calendar.google.com)');
  }
  if (!/\/ical\/.+\.ics$/i.test(url.pathname)) {
    throw new ErroDeAgenda(
      400,
      'use o "Endereço secreto no formato iCal", que termina em .ics, nas configurações da agenda',
    );
  }
  url.hash = '';
  return url.href;
}

/**
 * O que dá para mostrar de uma URL sem entregar o segredo: o id da agenda, que no Google é o
 * e-mail da conta ou um endereço `…@group.calendar.google.com`.
 */
export function identificacaoDaAgenda(url: string): string {
  try {
    const partes = new URL(url).pathname.split('/');
    const i = partes.indexOf('ical');
    const id = i >= 0 ? partes[i + 1] : undefined;
    return id ? decodeURIComponent(id) : 'calendar.google.com';
  } catch {
    return 'calendar.google.com';
  }
}

async function lerComLimite(r: Response, limite: number): Promise<string> {
  if (!r.body) return '';
  const leitor = r.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > limite) {
      await leitor.cancel();
      throw new ErroDeAgenda(502, `a agenda passa de ${limite / 1024 / 1024} MB`);
    }
    partes.push(value);
  }
  return Buffer.concat(partes).toString('utf8');
}

/** Download de verdade, com tempo-limite e teto de tamanho (o mesmo da importação única). */
export const baixarPorHttp: Baixar = async (url) => {
  let r: Response;
  let atual = url;
  const sinal = AbortSignal.timeout(TEMPO_LIMITE_MS);
  // Redirecionamento seguido à mão: o destino também precisa ser um host aceito.
  for (let saltos = 0; ; saltos++) {
    try {
      r = await fetch(atual, {
        signal: sinal,
        redirect: 'manual',
        headers: { accept: 'text/calendar' },
      });
    } catch {
      throw new ErroDeAgenda(502, 'sem resposta do Google: tente de novo daqui a pouco');
    }
    const destino = r.headers.get('location');
    if (r.status < 300 || r.status >= 400 || !destino) break;
    const proximo = new URL(destino, atual);
    if (saltos >= 3 || proximo.protocol !== 'https:' || !HOSTS_ACEITOS.has(proximo.hostname)) {
      throw new ErroDeAgenda(502, 'o Google redirecionou o link para fora do Google Agenda');
    }
    atual = proximo.href;
  }
  if (r.status === 404) {
    throw new ErroDeAgenda(
      502,
      'o Google não achou a agenda: o link foi redefinido ou está errado',
    );
  }
  if (r.status === 401 || r.status === 403) {
    throw new ErroDeAgenda(502, 'o Google recusou o link: ele foi redefinido ou a conta bloqueia');
  }
  if (!r.ok) throw new ErroDeAgenda(502, `o Google respondeu HTTP ${r.status}`);
  const tamanho = Number(r.headers.get('content-length'));
  if (tamanho > LIMITE_ICS_BYTES) {
    throw new ErroDeAgenda(502, `a agenda passa de ${LIMITE_ICS_BYTES / 1024 / 1024} MB`);
  }
  return lerComLimite(r, LIMITE_ICS_BYTES);
};

/**
 * Converte o .ics e põe o prefixo da assinatura em cada `sourceUid` (ADR-0020). Evento cujo UID
 * prefixado passaria do teto do transporte fica de fora, com aviso: o app recusaria o item.
 */
export function planoDaAgenda(texto: string, assinaturaId: string): PlanoDeImportacao {
  if (!/BEGIN:VCALENDAR/i.test(texto.slice(0, 2000))) {
    throw new ErroDeAgenda(502, 'o link não devolveu uma agenda (.ics)');
  }
  let plano: PlanoDeImportacao;
  try {
    plano = planejarImportacao(texto);
  } catch (e) {
    throw new ErroDeAgenda(502, `não deu para ler a agenda: ${(e as Error).message}`);
  }
  const prefixo = prefixoDaAgenda(assinaturaId);
  const ignorados = [...plano.ignorados];
  const itens = plano.itens.flatMap((i) => {
    const sourceUid = prefixo + i.sourceUid;
    if (sourceUid.length <= TAMANHO_MAXIMO_SOURCE_UID) return [{ ...i, sourceUid }];
    ignorados.push({ uid: i.sourceUid, titulo: i.title, motivo: 'identificador longo demais' });
    return [];
  });
  const desvios = plano.desvios.map((d) => ({
    ...d,
    sourceUidDaSerie: prefixo + d.sourceUidDaSerie,
  }));
  return { ...plano, itens, desvios, ignorados };
}

type Resumo = Awaited<
  ReturnType<Parameters<Parameters<Banco['comUsuario']>[1]>[0]['importacao']['aplicar']>
>;
type Assinatura = Awaited<
  ReturnType<Parameters<Parameters<Banco['comUsuario']>[1]>[0]['agendas']['listar']>
>[number];

export function agendaParaJson(a: Assinatura) {
  return {
    id: a.id,
    name: a.name,
    calendar: identificacaoDaAgenda(a.url),
    events: a.eventos,
    lastSyncedAt: a.lastSyncedAt?.toISOString() ?? null,
    lastAttemptAt: a.lastAttemptAt?.toISOString() ?? null,
    lastError: a.lastError,
    createdAt: a.createdAt.toISOString(),
  };
}

const mensagem = (e: unknown) =>
  e instanceof ErroDeAgenda ? e.message : 'erro ao gravar a agenda no servidor';

/**
 * Baixa e aplica as agendas: sob pedido (criar, "atualizar agora") e no agendador. Uma
 * atualização por assinatura de cada vez — o pedido que chega no meio de outra espera a mesma.
 * O download acontece fora da transação; a aplicação é uma transação só, na conta dona.
 */
export class AtualizadorDeAgendas {
  private readonly emAndamento = new Map<string, Promise<Resumo>>();
  private varredura: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly banco: Banco,
    private readonly baixar: Baixar = baixarPorHttp,
  ) {}

  private async lembretesPadrao(userId: string): Promise<number[]> {
    const u = await this.banco.comUsuario(userId, (r) => r.usuarios.atual());
    return u?.defaultReminderMinutes != null ? [u.defaultReminderMinutes] : [];
  }

  /** Assina uma agenda: só cria se o link funcionar, já com os eventos dentro. */
  async criar(userId: string, nome: string, urlBruta: string) {
    const url = normalizarUrlDaAgenda(urlBruta);
    if ((await this.banco.comUsuario(userId, (r) => r.agendas.contar())) >= MAXIMO_DE_AGENDAS) {
      throw new ErroDeAgenda(409, `limite de ${MAXIMO_DE_AGENDAS} agendas por conta`);
    }
    const id = novoId();
    const plano = planoDaAgenda(await this.baixar(url), id);
    const lembretes = await this.lembretesPadrao(userId);
    return this.banco.comUsuario(userId, async (r) => {
      await r.agendas.criar({ id, name: nome, url });
      const resumo = await r.importacao.aplicar(plano, {
        agenda: { prefixo: prefixoDaAgenda(id), lembretes },
      });
      await r.agendas.registrarTentativa(id, null);
      const agenda = (await r.agendas.listar()).find((a) => a.id === id)!;
      return { agenda: agendaParaJson(agenda), resumo };
    });
  }

  atualizar(userId: string, id: string): Promise<Resumo> {
    const andamento = this.emAndamento.get(id);
    if (andamento) return andamento;
    const p = this.atualizarSemFila(userId, id).finally(() => this.emAndamento.delete(id));
    this.emAndamento.set(id, p);
    return p;
  }

  private async atualizarSemFila(userId: string, id: string): Promise<Resumo> {
    const assinatura = await this.banco.comUsuario(userId, (r) => r.agendas.obter(id));
    if (!assinatura) throw new ErroDeAgenda(404, 'agenda não encontrada');
    try {
      const plano = planoDaAgenda(await this.baixar(assinatura.url), id);
      const lembretes = await this.lembretesPadrao(userId);
      return await this.banco.comUsuario(userId, async (r) => {
        // Excluída enquanto baixava: não ressuscita os eventos dela.
        if (!(await r.agendas.obter(id))) throw new ErroDeAgenda(404, 'agenda não encontrada');
        const resumo = await r.importacao.aplicar(plano, {
          agenda: { prefixo: prefixoDaAgenda(id), lembretes },
        });
        await r.agendas.registrarTentativa(id, null);
        return resumo;
      });
    } catch (e) {
      if (e instanceof ErroDeAgenda && e.status === 404) throw e;
      if (!(e instanceof ErroDeAgenda)) console.error(`agenda ${id}:`, e);
      await this.banco
        .comUsuario(userId, (r) => r.agendas.registrarTentativa(id, mensagem(e)))
        .catch(() => undefined);
      throw e instanceof ErroDeAgenda ? e : new ErroDeAgenda(502, mensagem(e));
    }
  }

  /** Atualiza, uma de cada vez, as assinaturas cuja última tentativa passou do intervalo. */
  varrer(intervaloMinutos: number): Promise<void> {
    if (this.varredura) return this.varredura;
    this.varredura = (async () => {
      try {
        for (const a of await this.banco.agendasVencidas(intervaloMinutos)) {
          await this.atualizar(a.userId, a.id).catch(() => undefined); // o erro fica na linha
        }
      } catch (e) {
        console.error('varredura das agendas:', e);
      }
    })().finally(() => {
      this.varredura = null;
    });
    return this.varredura;
  }

  /** Confere a cada minuto quem venceu; `intervaloMinutos` 0 desliga. */
  iniciar(intervaloMinutos: number): void {
    if (intervaloMinutos <= 0 || this.timer) return;
    void this.varrer(intervaloMinutos);
    this.timer = setInterval(() => void this.varrer(intervaloMinutos), 60_000);
    this.timer.unref();
  }

  parar(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

const esquemaNova = z
  .object({
    name: z.string().trim().min(1, { error: 'dê um nome à agenda' }).max(100),
    url: z.string().trim().min(1, { error: 'cole o link da agenda' }).max(2000),
  })
  .strict();
const esquemaRenomear = z
  .object({ name: z.string().trim().min(1, { error: 'dê um nome à agenda' }).max(100) })
  .strict();

/**
 * `/agendas` (ADR-0020), com a sessão do aparelho. A URL entra no POST e nunca volta: as
 * respostas mostram só o id da agenda.
 */
export function rotasDeAgendas(atualizador: AtualizadorDeAgendas) {
  const rotas = new Hono<{ Variables: VariaveisAutenticadas }>();
  const corpoPequeno = bodyLimit({
    maxSize: 8192,
    onError: (c) => c.json({ erro: 'corpo grande demais' }, 413),
  });
  const idValido = (id: string) => z.uuid().safeParse(id).success;

  rotas.onError((e, c) => {
    if (e instanceof ErroDeAgenda) return c.json({ erro: e.message }, e.status);
    throw e;
  });

  rotas.get('/agendas', async (c) =>
    c.json((await c.var.transacao((r) => r.agendas.listar())).map(agendaParaJson)),
  );

  rotas.post('/agendas', corpoPequeno, async (c) => {
    const corpo = esquemaNova.safeParse(await c.req.json().catch(() => null));
    if (!corpo.success) {
      return c.json({ erro: corpo.error.issues[0]?.message ?? 'payload inválido' }, 400);
    }
    const r = await atualizador.criar(c.var.userId, corpo.data.name, corpo.data.url);
    return c.json(r, 201);
  });

  rotas.post('/agendas/:id/atualizar', async (c) => {
    const id = c.req.param('id');
    if (!idValido(id)) return c.json({ erro: 'agenda não encontrada' }, 404);
    const resumo = await atualizador.atualizar(c.var.userId, id);
    const agenda = (await c.var.transacao((r) => r.agendas.listar())).find((a) => a.id === id);
    return c.json({ agenda: agenda ? agendaParaJson(agenda) : null, resumo });
  });

  rotas.patch('/agendas/:id', corpoPequeno, async (c) => {
    const id = c.req.param('id');
    const corpo = esquemaRenomear.safeParse(await c.req.json().catch(() => null));
    if (!corpo.success) {
      return c.json({ erro: corpo.error.issues[0]?.message ?? 'payload inválido' }, 400);
    }
    const ok = idValido(id)
      ? await c.var.transacao((r) => r.agendas.renomear(id, corpo.data.name))
      : null;
    if (!ok) return c.json({ erro: 'agenda não encontrada' }, 404);
    const agenda = (await c.var.transacao((r) => r.agendas.listar())).find((a) => a.id === id)!;
    return c.json(agendaParaJson(agenda));
  });

  rotas.delete('/agendas/:id', async (c) => {
    const id = c.req.param('id');
    const removidos = idValido(id)
      ? await c.var.transacao((r) => r.agendas.excluir(id, prefixoDaAgenda(id)))
      : null;
    if (removidos === null) return c.json({ erro: 'agenda não encontrada' }, 404);
    return c.json({ removidos });
  });

  return rotas;
}
