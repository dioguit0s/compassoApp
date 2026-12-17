import { diaDe, somarDias } from '@compasso/core';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { semearExemplo } from '../src/v1/exemplo';
import { ambiente, comToken } from './ajuda';

const BASE = 'http://compasso.teste';
const RETORNO = 'https://claude.ai/api/mcp/auth_callback';

let env: Awaited<ReturnType<typeof ambiente>>;
let dono: pg.Client;
let userId: string;
let sessao: string;
let senha: string;
const email = 'claude-mcp@exemplo.com';
let ids: Awaited<ReturnType<typeof semearExemplo>>;
const hoje = diaDe(new Date());
const amanha = somarDias(hoje, 1);

const pedir = (caminho: string, init: RequestInit = {}) =>
  env.app.request(`${BASE}${caminho}`, init);

function pkce() {
  const verificador = randomBytes(32).toString('base64url');
  const desafio = createHash('sha256').update(verificador).digest('base64url');
  return { verificador, desafio };
}

async function registrar(redirectUris = [RETORNO]) {
  const r = await pedir('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      redirect_uris: redirectUris,
      client_name: 'Claude',
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
    }),
  });
  return { status: r.status, corpo: (await r.json()) as Record<string, unknown> };
}

function formAutorizacao(clientId: string, desafio: string, extra: Record<string, string> = {}) {
  return new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: RETORNO,
    code_challenge: desafio,
    code_challenge_method: 'S256',
    state: 'estado-123',
    scope: 'agenda:read agenda:write',
    resource: `${BASE}/mcp`,
    ...extra,
  });
}

async function autorizar(clientId: string, desafio: string, extra: Record<string, string> = {}) {
  return pedir('/oauth/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: formAutorizacao(clientId, desafio, {
      email,
      senha,
      acao: 'permitir',
      escrita: 'sim',
      ...extra,
    }).toString(),
  });
}

async function token(corpo: Record<string, string>) {
  const r = await pedir('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(corpo).toString(),
  });
  return { status: r.status, corpo: (await r.json()) as Record<string, string | number> };
}

/** O fluxo inteiro, como o Claude faz: registro, autorização com senha, troca do código. */
async function conectar(extra: Record<string, string> = {}) {
  const { corpo: cliente } = await registrar();
  const { verificador, desafio } = pkce();
  const r = await autorizar(cliente.client_id as string, desafio, extra);
  expect(r.status).toBe(302);
  const destino = new URL(r.headers.get('location')!);
  const t = await token({
    grant_type: 'authorization_code',
    code: destino.searchParams.get('code')!,
    code_verifier: verificador,
    client_id: cliente.client_id as string,
    redirect_uri: RETORNO,
    resource: `${BASE}/mcp`,
  });
  expect(t.status).toBe(200);
  return t.corpo as { access_token: string; refresh_token: string; scope: string };
}

async function clienteMcp(accessToken: string) {
  const cliente = new Client({ name: 'teste', version: '1.0.0' });
  const transporte = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    fetch: async (url, init) => env.app.request(url.toString(), init as RequestInit),
    requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
  });
  await cliente.connect(transporte);
  return cliente;
}

type Resposta = { isError?: boolean; content: { type: string; text: string }[] };
async function chamar(cliente: Client, nome: string, args: Record<string, unknown>) {
  const r = (await cliente.callTool({ name: nome, arguments: args })) as Resposta;
  const texto = r.content[0]!.text;
  return { erro: r.isError === true, texto, json: r.isError ? null : JSON.parse(texto) };
}

beforeAll(async () => {
  env = await ambiente();
  dono = new pg.Client({ connectionString: inject('urlAdmin') });
  await dono.connect();
  const conta = await env.admin.criarConta('Pessoa do Claude');
  userId = conta.userId;
  sessao = conta.token;
  senha = await env.admin.definirAcesso(userId, email);
  ids = await env.banco.comUsuario(userId, (r) => semearExemplo(r, hoje));
});

afterAll(async () => {
  await dono.end();
  await env.fechar();
});

describe('descoberta', () => {
  it('serve os metadados do recurso e do servidor de autorização', async () => {
    const recurso = await (await pedir('/.well-known/oauth-protected-resource/mcp')).json();
    expect(recurso).toMatchObject({
      resource: `${BASE}/mcp`,
      authorization_servers: [BASE],
      scopes_supported: ['agenda:read', 'agenda:write'],
    });
    const as = await (await pedir('/.well-known/oauth-authorization-server')).json();
    expect(as).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
  });

  it('/mcp sem token responde 401 apontando os metadados', async () => {
    const r = await pedir('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it('/mcp recusa o token de aparelho e token inventado', async () => {
    for (const t of [sessao, randomBytes(32).toString('base64url')]) {
      const r = await pedir('/mcp', comToken(t, { method: 'POST', body: '{}' }));
      expect(r.status).toBe(401);
      expect(r.headers.get('www-authenticate')).toContain('error="invalid_token"');
    }
  });
});

describe('registro e autorização', () => {
  it('registra o Claude e recusa retorno fora da lista', async () => {
    const ok = await registrar();
    expect(ok.status).toBe(201);
    expect(ok.corpo).toMatchObject({
      redirect_uris: [RETORNO],
      token_endpoint_auth_method: 'none',
    });
    const loopback = await registrar(['http://localhost:3118/callback']);
    expect(loopback.status).toBe(201);
    const mau = await registrar(['https://atacante.exemplo/callback']);
    expect(mau.status).toBe(400);
    expect(mau.corpo.error).toBe('invalid_redirect_uri');
  });

  it('mostra a página de entrada e não redireciona para cliente desconhecido', async () => {
    const { corpo } = await registrar();
    const { desafio } = pkce();
    const pagina = await pedir(
      `/oauth/authorize?${formAutorizacao(corpo.client_id as string, desafio)}`,
    );
    expect(pagina.status).toBe(200);
    expect(pagina.headers.get('x-frame-options')).toBe('DENY');
    expect(await pagina.text()).toContain('Senha do Compasso');

    const falso = await pedir(`/oauth/authorize?${formAutorizacao('compasso.inventado', desafio)}`);
    expect(falso.status).toBe(400);
    expect(falso.headers.get('location')).toBeNull();
  });

  it('sem PKCE volta ao Claude com erro', async () => {
    const { corpo } = await registrar();
    const q = formAutorizacao(corpo.client_id as string, 'x');
    q.delete('code_challenge');
    const r = await pedir(`/oauth/authorize?${q}`);
    expect(r.status).toBe(302);
    const destino = new URL(r.headers.get('location')!);
    expect(destino.searchParams.get('error')).toBe('invalid_request');
    expect(destino.searchParams.get('state')).toBe('estado-123');
  });

  it('senha errada reapresenta a página; cancelar devolve access_denied', async () => {
    const { corpo } = await registrar();
    const { desafio } = pkce();
    const errada = await autorizar(corpo.client_id as string, desafio, { senha: 'senha-errada-x' });
    expect(errada.status).toBe(401);
    expect(await errada.text()).toContain('E-mail ou senha incorretos');
    const cancelar = await autorizar(corpo.client_id as string, desafio, { acao: 'negar' });
    expect(new URL(cancelar.headers.get('location')!).searchParams.get('error')).toBe(
      'access_denied',
    );
  });

  it('código vale uma vez e só com o verificador certo', async () => {
    const { corpo: cliente } = await registrar();
    const { verificador, desafio } = pkce();
    const r = await autorizar(cliente.client_id as string, desafio);
    const destino = new URL(r.headers.get('location')!);
    expect(destino.searchParams.get('state')).toBe('estado-123');
    expect(destino.searchParams.get('iss')).toBe(BASE);
    const code = destino.searchParams.get('code')!;
    const base = { grant_type: 'authorization_code', code, client_id: cliente.client_id as string };
    const errado = await token({ ...base, code_verifier: pkce().verificador });
    expect(errado.status).toBe(400);
    expect(errado.corpo.error).toBe('invalid_grant');
    // O código foi consumido pela tentativa errada: nem o verificador certo o salva.
    const depois = await token({ ...base, code_verifier: verificador });
    expect(depois.corpo.error).toBe('invalid_grant');
  });

  it('troca o código por access e refresh; o refresh rotaciona', async () => {
    const t = await conectar();
    expect(t.scope).toBe('agenda:read agenda:write');
    const lista = await env.app.request('/service-tokens', comToken(sessao));
    const rotulos = ((await lista.json()) as { label: string }[]).map((x) => x.label);
    expect(rotulos).toContain('Conector MCP (Claude)');

    const r1 = await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
    expect(r1.status).toBe(200);
    expect(r1.corpo.expires_in).toBe(3600);
    expect(r1.corpo.refresh_token).not.toBe(t.refresh_token);
    // O refresh antigo e o access antigo morrem na rotação.
    const r2 = await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
    expect(r2.status).toBe(400);
    expect(r2.corpo.error).toBe('invalid_grant');
    const velho = await pedir('/mcp', comToken(t.access_token, { method: 'POST', body: '{}' }));
    expect(velho.status).toBe(401);
  });

  it('access token vencido não entra; revogar no app derruba a conexão', async () => {
    const t = await conectar();
    const cliente = await clienteMcp(t.access_token);
    await cliente.close();
    await dono.query(
      `update api_tokens set expires_at = now() - interval '1 second' where token_hash = $1`,
      [createHash('sha256').update(t.access_token).digest('hex')],
    );
    const vencido = await pedir('/mcp', comToken(t.access_token, { method: 'POST', body: '{}' }));
    expect(vencido.status).toBe(401);
    // O refresh continua valendo...
    const r = await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
    expect(r.status).toBe(200);
    // ...até a pessoa revogar a conexão no app.
    const lista = (await (await env.app.request('/service-tokens', comToken(sessao))).json()) as {
      id: string;
    }[];
    for (const x of lista) {
      await env.app.request(`/service-tokens/${x.id}`, comToken(sessao, { method: 'DELETE' }));
    }
    const morto = await token({
      grant_type: 'refresh_token',
      refresh_token: r.corpo.refresh_token as string,
    });
    expect(morto.corpo.error).toBe('invalid_grant');
  });

  it('desmarcar a escrita dá um token só de leitura, sem as ferramentas de escrita', async () => {
    const t = await conectar({ escrita: '' });
    expect(t.scope).toBe('agenda:read');
    const cliente = await clienteMcp(t.access_token);
    const { tools } = await cliente.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual([
      'compasso_buscar',
      'compasso_listar_agenda',
      'compasso_listar_tarefas',
      'compasso_ver_item',
    ]);
    await cliente.close();
  });
});

describe('protocolo 2025 (o que o Claude fala hoje)', () => {
  it('initialize e tools/call em JSON-RPC cru, sem sessão', async () => {
    const t = await conectar();
    const rpc = async (corpo: unknown) => {
      const r = await pedir(
        '/mcp',
        comToken(t.access_token, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-protocol-version': '2025-06-18',
          },
          body: JSON.stringify(corpo),
        }),
      );
      const texto = await r.text();
      // Resposta em JSON ou num evento SSE (data: {...}).
      const json = texto.startsWith('{') ? texto : /^data: (.*)$/m.exec(texto)![1]!;
      return { status: r.status, corpo: JSON.parse(json) };
    };
    const init = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'claude-ai', version: '1.0' },
      },
    });
    expect(init.status).toBe(200);
    expect(init.corpo.result.serverInfo.name).toBe('compasso');
    const chamada = await rpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'compasso_buscar', arguments: { query: 'dentista' } },
    });
    expect(chamada.status).toBe(200);
    expect(chamada.corpo.result.content[0].text).toContain('Dentista');
  });
});

describe('servidor HTTP de verdade', () => {
  it('o cliente MCP conecta pela rede, como o túnel entrega', async () => {
    const t = await conectar();
    const servidor = serve({ fetch: env.app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise((ok) => servidor.once('listening', ok));
    const { port } = servidor.address() as AddressInfo;
    try {
      const cliente = new Client({ name: 'teste-rede', version: '1.0.0' });
      await cliente.connect(
        new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
          requestInit: { headers: { authorization: `Bearer ${t.access_token}` } },
        }),
      );
      const r = (await cliente.callTool({
        name: 'compasso_buscar',
        arguments: { query: 'aniversário' },
      })) as Resposta;
      expect(r.content[0]!.text).toContain('Aniversário da Ana');
      await cliente.close();
    } finally {
      await new Promise((ok) => servidor.close(ok));
    }
  });
});

describe('ferramentas', () => {
  let cliente: Client;
  beforeAll(async () => {
    cliente = await clienteMcp((await conectar()).access_token);
  });
  afterAll(async () => {
    await cliente.close();
  });

  it('lista as oito ferramentas com as anotações', async () => {
    const { tools } = await cliente.listTools();
    expect(tools).toHaveLength(8);
    const agenda = tools.find((t) => t.name === 'compasso_listar_agenda')!;
    expect(agenda.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === 'compasso_editar_item')!.annotations?.readOnlyHint).toBe(
      false,
    );
  });

  it('lista a agenda de amanhã, com aula e recorrência expandida', async () => {
    const r = await chamar(cliente, 'compasso_listar_agenda', {
      from: `${amanha}T00:00:00-03:00`,
      to: `${somarDias(amanha, 1)}T00:00:00-03:00`,
    });
    expect(r.erro).toBe(false);
    const titulos = r.json.items.map((i: { title: string }) => i.title);
    expect(titulos).toEqual(
      expect.arrayContaining([
        'Treino na academia',
        'Cálculo II',
        'Dentista',
        'Aniversário da Ana',
      ]),
    );
    expect(r.json.now).toMatch(/-03:00$/);
  });

  it('erro de formato volta legível para o modelo', async () => {
    const r = await chamar(cliente, 'compasso_listar_agenda', {
      from: '2026-09-26T00:00:00',
      to: '2026-09-27T00:00:00-03:00',
    });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain('from precisa ser data e hora com fuso');
  });

  it('busca por observações e por título, em qualquer data', async () => {
    const r = await chamar(cliente, 'compasso_buscar', { query: 'ração' });
    expect(r.json.items.map((i: { id: string }) => i.id)).toEqual([ids.racao]);
  });

  it('detalha a série com a regra em português e as próximas ocorrências', async () => {
    const r = await chamar(cliente, 'compasso_ver_item', { id: ids.treino });
    expect(r.erro).toBe(false);
    expect(r.json.recurrence).toMatch(/dia/i);
    expect(r.json.next_occurrences.length).toBe(10);
    const nao = await chamar(cliente, 'compasso_ver_item', {
      id: '00000000-0000-4000-8000-000000000000',
    });
    expect(nao.erro).toBe(true);
    expect(nao.texto).toContain('not_found');
  });

  it('cria evento, move e avisa conflito', async () => {
    const criado = await chamar(cliente, 'compasso_criar_evento', {
      title: 'Reunião do grupo',
      start: `${amanha}T14:30:00-03:00`,
      notes: 'Levar o notebook',
    });
    expect(criado.erro).toBe(false);
    expect(criado.json.end).toBe(`${amanha}T15:30:00-03:00`);
    expect(criado.json.conflicts.map((c: { title: string }) => c.title)).toContain('Dentista');

    const movido = await chamar(cliente, 'compasso_editar_item', {
      id: criado.json.id,
      start: `${amanha}T16:00:00-03:00`,
    });
    expect(movido.erro).toBe(false);
    // Mover só o início mantém a duração.
    expect(movido.json).toMatchObject({
      start: `${amanha}T16:00:00-03:00`,
      end: `${amanha}T17:00:00-03:00`,
      notes: 'Levar o notebook',
    });
    const diaInteiro = await chamar(cliente, 'compasso_editar_item', {
      id: ids.aniversario,
      all_day: false,
      start: `${amanha}T19:00:00-03:00`,
    });
    expect(diaInteiro.json).toMatchObject({ all_day: false, end: `${amanha}T20:00:00-03:00` });
    const semNota = await chamar(cliente, 'compasso_editar_item', {
      id: criado.json.id,
      notes: null,
      title: 'Reunião do grupo de física',
    });
    expect(semNota.json).toMatchObject({ notes: null, title: 'Reunião do grupo de física' });
  });

  it('numa série, edita uma ocorrência e recusa mover a série inteira', async () => {
    const serie = await chamar(cliente, 'compasso_editar_item', {
      id: ids.treino,
      start: `${amanha}T08:00:00-03:00`,
    });
    expect(serie.erro).toBe(true);
    expect(serie.texto).toContain('occurrence_date');

    const oc = await chamar(cliente, 'compasso_editar_item', {
      id: ids.treino,
      occurrence_date: amanha,
      start: `${amanha}T18:00:00-03:00`,
      title: 'Treino à noite',
    });
    expect(oc.erro).toBe(false);
    expect(oc.json).toMatchObject({
      title: 'Treino à noite',
      start: `${amanha}T18:00:00-03:00`,
      occurrence_date: amanha,
    });
    // Só aquele dia mudou.
    const depois = await chamar(cliente, 'compasso_ver_item', {
      id: ids.treino,
      occurrence_date: somarDias(amanha, 1),
    });
    expect(depois.json.item.title).toBe('Treino na academia');

    // Título da série inteira, sem occurrence_date, pode.
    const titulo = await chamar(cliente, 'compasso_editar_item', {
      id: ids.treino,
      title: 'Academia',
    });
    expect(titulo.json.title).toBe('Academia');
  });

  it('cria, edita e conclui tarefa; esforço congelado não muda', async () => {
    const t = await chamar(cliente, 'compasso_criar_tarefa', {
      title: 'Estudar para a prova',
      effort: 3,
      attribute: 'mente',
      due: amanha,
    });
    expect(t.erro).toBe(false);
    const prazo = await chamar(cliente, 'compasso_editar_item', {
      id: t.json.id,
      due: `${amanha}T20:00:00-03:00`,
      effort: 5,
    });
    expect(prazo.json).toMatchObject({ due: `${amanha}T20:00:00-03:00`, all_day: false });
    const evento = await chamar(cliente, 'compasso_editar_item', {
      id: t.json.id,
      start: `${amanha}T20:00:00-03:00`,
    });
    expect(evento.erro).toBe(true);
    expect(evento.texto).toContain('use due');

    const feita = await chamar(cliente, 'compasso_concluir_tarefa', { id: t.json.id });
    expect(feita.json.done).toBe(true);
    // Tarefa do dia entra congelada (ADR-0006): esforço e atributos não mudam mais.
    const deHoje = await chamar(cliente, 'compasso_criar_tarefa', {
      title: 'Lavar a louça',
      effort: 1,
      attribute: 'casa',
      due: hoje,
    });
    const congelada = await chamar(cliente, 'compasso_editar_item', {
      id: deHoje.json.id,
      effort: 8,
    });
    expect(congelada.erro).toBe(true);
    expect(congelada.texto).toContain('congelad');

    const sem = await chamar(cliente, 'compasso_criar_tarefa', { title: 'Sem esforço' });
    expect(sem.erro).toBe(true);
  });

  it('lista tarefas pendentes, inclusive sem prazo', async () => {
    const r = await chamar(cliente, 'compasso_listar_tarefas', { done: false });
    expect(r.json.items.map((i: { title: string }) => i.title)).toContain('Comprar ração do gato');
  });
});

describe('carimbo da edição pela API', () => {
  it('fica depois da versão anterior mesmo com o relógio do aparelho adiantado', async () => {
    const futuro = new Date(Date.now() + 3_600_000);
    await dono.query(`update items set updated_at = $1 where id = $2`, [futuro, ids.dentista]);
    const editado = await env.banco.comUsuario(userId, (r) =>
      r.itens.editar(ids.dentista, { title: 'Dentista (retorno)' }),
    );
    expect(Date.parse(editado.updatedAt)).toBe(futuro.getTime() + 1);
  });
});
