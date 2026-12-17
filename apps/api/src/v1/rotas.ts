import { FUSO_PADRAO } from '@compasso/core';
import { readFileSync } from 'node:fs';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { definirSessao, hashDoToken, tokenDoCabecalho, type VariaveisAutenticadas } from '../auth';
import type { Banco } from '../db/banco';
import { ErroDeOcorrencia } from '../db/repositorios';
import { LimiteDeTentativas } from '../limite';
import { ErroV1, invalido } from './erros';
import {
  concluirTarefa,
  consultarAgenda,
  criarEvento,
  criarTarefa,
  esquemaAgenda,
  esquemaConclusao,
  esquemaEvento,
  esquemaTarefa,
  esquemaTarefas,
  intervalo,
  listarTarefas,
  paginar,
  validar,
} from './operacoes';

type C = Context<{ Variables: VariaveisAutenticadas }>;

/** Requisições por minuto por token. Uma conversa de voz faz poucas; isto só segura um laço. */
export const LIMITE_POR_MINUTO = 120;

const OPENAPI = readFileSync(new URL('./openapi.yaml', import.meta.url), 'utf8');

async function corpoJson(c: C): Promise<unknown> {
  const texto = await c.req.text();
  if (!texto.trim()) return {};
  try {
    return JSON.parse(texto);
  } catch {
    throw invalido('o corpo precisa ser JSON');
  }
}

function exigirEscopo(c: C, escopo: 'agenda:read' | 'agenda:write') {
  const { escopos } = c.var.sessao;
  if (escopos !== null && !escopos.includes(escopo)) {
    throw new ErroV1(
      403,
      'forbidden',
      escopo === 'agenda:write'
        ? 'este token só pode consultar a agenda'
        : 'este token não pode consultar a agenda',
    );
  }
}

function chaveDeIdempotencia(c: C): string | null {
  const chave = c.req.header('idempotency-key');
  if (chave === undefined) return null;
  if (!/^[\x21-\x7e]{1,200}$/.test(chave)) {
    throw invalido('Idempotency-Key precisa ter de 1 a 200 caracteres visíveis', 'Idempotency-Key');
  }
  return chave;
}

// ---- rotas -----------------------------------------------------------------------------------

/**
 * `/api/v1`: a porta da Luna, assistente de voz, servidor a servidor (ADR-0012). Contrato em
 * `openapi.yaml`, servido em `/api/v1/openapi.yaml`. Não substitui o sync: o app continua
 * escrevendo pelo `/sync/push`, e o que a Luna cria chega ao aparelho no próximo pull.
 */
export function rotasV1(banco: Banco, opcoes: { versao: string; limite?: LimiteDeTentativas }) {
  const v1 = new Hono<{ Variables: VariaveisAutenticadas }>();
  const limite = opcoes.limite ?? new LimiteDeTentativas(LIMITE_POR_MINUTO, 60_000);

  v1.onError((erro, c) => {
    let e: ErroV1;
    if (erro instanceof ErroV1) e = erro;
    else if (erro instanceof ErroDeOcorrencia) {
      e =
        erro.status === 404
          ? new ErroV1(404, 'not_found', 'não encontrei esse item')
          : erro.status === 409
            ? new ErroV1(409, 'conflict', erro.message)
            : invalido(erro.message);
    } else {
      console.error(erro);
      e = new ErroV1(500, 'internal', 'erro interno no Compasso');
    }
    return c.json(e.corpo(), e.status, e.cabecalhos);
  });

  // Público: o contrato não tem segredo (o repositório é público).
  v1.get('/openapi.yaml', (c) =>
    c.body(OPENAPI, 200, { 'content-type': 'application/yaml; charset=utf-8' }),
  );

  v1.use('*', async (c, next) => {
    const token = tokenDoCabecalho(c.req.header('authorization'));
    if (!token) throw new ErroV1(401, 'unauthorized', 'token ausente ou inválido');
    const tokenHash = hashDoToken(token);
    const sessao = await banco.resolverToken(tokenHash);
    if (!sessao) throw new ErroV1(401, 'unauthorized', 'token ausente ou inválido');
    const espera = limite.bloqueadoPor(tokenHash);
    if (espera) {
      throw new ErroV1(
        429,
        'rate_limited',
        `muitas requisições; tente de novo em ${espera} s`,
        undefined,
        { 'retry-after': String(espera) },
      );
    }
    limite.registrarFalha(tokenHash); // aqui conta toda requisição, não só falha
    definirSessao(c, banco, tokenHash, sessao);
    await next();
  });

  v1.use(
    '*',
    bodyLimit({
      maxSize: 16 * 1024,
      onError: () => {
        throw new ErroV1(413, 'validation_error', 'corpo grande demais');
      },
    }),
  );

  // Não toca o banco além da resolução do token, que o middleware já fez.
  v1.get('/health', (c) => c.json({ ok: true, version: opcoes.versao }));

  v1.get('/agenda', async (c) => {
    exigirEscopo(c, 'agenda:read');
    const p = validar(esquemaAgenda, c.req.query());
    const { de, ate } = intervalo(p.from, p.to);
    const lista = await c.var.transacao((r) => consultarAgenda(r, de, ate, p.types, p.q));
    const { pagina, next_cursor } = paginar(lista, p.limit, p.cursor);
    return c.json({ timezone: FUSO_PADRAO, items: pagina, next_cursor });
  });

  v1.get('/tasks', async (c) => {
    exigirEscopo(c, 'agenda:read');
    const p = validar(esquemaTarefas, c.req.query());
    const done = p.done === undefined ? undefined : p.done === 'true';
    const lista = await c.var.transacao((r) => listarTarefas(r, done, p.q));
    const { pagina, next_cursor } = paginar(lista, p.limit, p.cursor);
    return c.json({ timezone: FUSO_PADRAO, items: pagina, next_cursor });
  });

  v1.post('/tasks', async (c) => {
    exigirEscopo(c, 'agenda:write');
    const chave = chaveDeIdempotencia(c);
    const p = validar(esquemaTarefa, await corpoJson(c));
    const { tarefa, criado } = await c.var.transacao((r) => criarTarefa(r, c.var.userId, p, chave));
    return c.json(tarefa, criado ? 201 : 200, criado ? {} : { 'idempotent-replayed': 'true' });
  });

  v1.post('/tasks/:id/complete', async (c) => {
    exigirEscopo(c, 'agenda:write');
    const id = c.req.param('id');
    const chave = chaveDeIdempotencia(c);
    const p = validar(esquemaConclusao, await corpoJson(c));
    const tarefa = await c.var.transacao((r) =>
      concluirTarefa(r, c.var.userId, id, p.occurrence_date ?? null, chave),
    );
    return c.json(tarefa);
  });

  v1.post('/events', async (c) => {
    exigirEscopo(c, 'agenda:write');
    const chave = chaveDeIdempotencia(c);
    const p = validar(esquemaEvento, await corpoJson(c));
    const { evento, criado, conflitos } = await c.var.transacao((r) =>
      criarEvento(r, c.var.userId, p, chave),
    );
    return c.json(
      { ...evento, conflicts: conflitos },
      criado ? 201 : 200,
      criado ? {} : { 'idempotent-replayed': 'true' },
    );
  });

  v1.all('*', () => {
    throw new ErroV1(404, 'not_found', 'rota inexistente na API da Luna');
  });

  return v1;
}
