import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { hashDoToken } from '../auth';
import type { Config } from '../config';
import type { Banco } from '../db/banco';
import { LimiteDeTentativas } from '../limite';
import { conferirSenha, esquemaEmail, hashDeSenhaFicticio, SENHA_MAX } from '../senha';
import { escaparHtml, FAVICON } from '../site';

/**
 * Servidor de autorização OAuth 2.1 do conector do Claude (ADR-0020). Só o necessário para o
 * Claude se conectar sozinho a partir da URL do servidor MCP:
 *
 * - descoberta: metadados do recurso protegido (RFC 9728) e do servidor de autorização
 *   (RFC 8414);
 * - registro dinâmico de cliente (RFC 7591), sem tabela: o `client_id` carrega os endereços de
 *   retorno, que são conferidos contra a lista permitida a cada uso;
 * - código de autorização com PKCE S256 obrigatório, numa página de entrada com o e-mail e a senha
 *   do Compasso;
 * - access token de 1 hora e refresh token de 90 dias, rotacionado a cada renovação.
 *
 * Os tokens são linhas de `api_tokens` do tipo `service`, como o da Luna (ADR-0012): aparecem no
 * app (Configurações → Luna), são revogados pelo mesmo botão e caem quando a senha muda.
 */

export const ESCOPOS_OAUTH = ['agenda:read', 'agenda:write'] as const;
export const ACCESS_TTL_S = 60 * 60;
export const REFRESH_TTL_MS = 90 * 86_400_000;
const CODIGO_TTL_MS = 5 * 60_000;
const MAX_CODIGOS = 200;
const PREFIXO_CLIENTE = 'compasso.';

/** Origem pública (sem barra no fim): `URL_PUBLICA` em produção, a do pedido em desenvolvimento. */
export function origemPublica(c: Context, config: Config): string {
  return config.urlPublica ?? new URL(c.req.url).origin;
}

/** O identificador do recurso protegido: a URL do servidor MCP como a pessoa cola no Claude. */
export const recursoMcp = (origem: string) => `${origem}/mcp`;

export function metadadosDoRecurso(origem: string) {
  return {
    resource: recursoMcp(origem),
    authorization_servers: [origem],
    scopes_supported: [...ESCOPOS_OAUTH],
    bearer_methods_supported: ['header'],
    resource_name: 'Compasso',
  };
}

function metadadosDoServidor(origem: string) {
  return {
    issuer: origem,
    authorization_endpoint: `${origem}/oauth/authorize`,
    token_endpoint: `${origem}/oauth/token`,
    registration_endpoint: `${origem}/oauth/register`,
    scopes_supported: [...ESCOPOS_OAUTH],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
  };
}

// ---- clientes ----------------------------------------------------------------------------------

interface Cliente {
  redirectUris: string[];
  nome: string | null;
}

/** Loopback (RFC 8252 §7.3): o Claude Code recebe o código numa porta efêmera da máquina. */
function ehLoopback(uri: URL): boolean {
  return (
    uri.protocol === 'http:' &&
    (uri.hostname === 'localhost' || uri.hostname === '127.0.0.1' || uri.hostname === '[::1]')
  );
}

export function redirectPermitido(uri: string, config: Config): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  return ehLoopback(u) || config.mcpRedirectUris.includes(uri);
}

function codificarCliente(cliente: Cliente): string {
  const json = JSON.stringify({ r: cliente.redirectUris, n: cliente.nome });
  return PREFIXO_CLIENTE + Buffer.from(json, 'utf8').toString('base64url');
}

/** `client_id` → cliente, ou `null` se malformado ou com retorno fora da lista permitida. */
export function lerCliente(clientId: string | undefined, config: Config): Cliente | null {
  if (!clientId?.startsWith(PREFIXO_CLIENTE) || clientId.length > 4000) return null;
  try {
    const bruto: unknown = JSON.parse(
      Buffer.from(clientId.slice(PREFIXO_CLIENTE.length), 'base64url').toString('utf8'),
    );
    const r = z
      .object({ r: z.array(z.string()).min(1).max(5), n: z.string().max(100).nullable() })
      .safeParse(bruto);
    if (!r.success || !r.data.r.every((u) => redirectPermitido(u, config))) return null;
    return { redirectUris: r.data.r, nome: r.data.n };
  } catch {
    return null;
  }
}

const esquemaRegistro = z.object({
  redirect_uris: z.array(z.string().max(500)).min(1).max(5),
  client_name: z.string().trim().max(100).optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  token_endpoint_auth_method: z.string().optional(),
});

// ---- códigos -----------------------------------------------------------------------------------

interface Codigo {
  userId: string;
  clientId: string;
  redirectUri: string;
  desafio: string;
  escopos: string[];
  rotulo: string;
  expira: number;
}

/**
 * Códigos de autorização em memória: vivem 5 minutos e valem uma vez. Com uma instância só da API
 * (como o limite de tentativas, ADR-0008), não vale uma tabela; reiniciar a API no meio de uma
 * conexão só obriga a repeti-la.
 */
class Codigos {
  private readonly mapa = new Map<string, Codigo>();

  emitir(c: Omit<Codigo, 'expira'>, agora = Date.now()): string {
    for (const [k, v] of this.mapa) if (v.expira <= agora) this.mapa.delete(k);
    if (this.mapa.size >= MAX_CODIGOS) this.mapa.delete(this.mapa.keys().next().value!);
    const codigo = randomBytes(32).toString('base64url');
    this.mapa.set(hashDoToken(codigo), { ...c, expira: agora + CODIGO_TTL_MS });
    return codigo;
  }

  consumir(codigo: string, agora = Date.now()): Codigo | null {
    const chave = hashDoToken(codigo);
    const c = this.mapa.get(chave);
    this.mapa.delete(chave);
    return c && c.expira > agora ? c : null;
  }
}

function desafioDe(verificador: string): string {
  return createHash('sha256').update(verificador, 'ascii').digest('base64url');
}

function iguais(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// ---- página de autorização --------------------------------------------------------------------

const CSP = [
  "default-src 'none'",
  'img-src data:',
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

const CABECALHOS_HTML = {
  'content-security-policy': CSP,
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

const ESTILO = `
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
  background: #EFE3CC; color: #241C12;
  font: 400 16px/1.5 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; }
main { width: 100%; max-width: 420px; background: #F7EEDC; border: 1px solid #CDBB98;
  border-radius: 14px; padding: 28px; }
h1 { font: 600 22px/1.25 Georgia, serif; margin: 12px 0 6px; letter-spacing: .02em; }
p { margin: 0 0 14px; color: #4A3B28; }
label { display: block; font-size: 14px; color: #7A6647; margin: 14px 0 4px; }
input[type=email], input[type=password] { width: 100%; padding: 10px 12px; font: inherit;
  background: #FBF4E4; border: 1px solid #CDBB98; border-radius: 8px; color: #241C12; }
.opcao { display: flex; gap: 10px; align-items: flex-start; margin: 16px 0 4px; color: #4A3B28; }
.opcao input { margin-top: 4px; }
.botoes { display: flex; gap: 10px; margin-top: 22px; }
button { flex: 1; padding: 11px; font-family: inherit; font-size: 15px; font-weight: 600; line-height: 1; border-radius: 8px; cursor: pointer;
  border: 1px solid #96742A; }
.permitir { background: #96742A; color: #F5EBD3; }
.negar { background: transparent; color: #7A5E20; }
.erro { background: #F6E0D6; border: 1px solid #C98A6E; color: #6E2A12; padding: 10px 12px;
  border-radius: 8px; margin-bottom: 14px; }
small { display: block; color: #6B5B45; margin-top: 18px; font-size: 13px; }
`;

function pagina(titulo: string, corpo: string): string {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escaparHtml(titulo)} · Compasso</title><link rel="icon" href="${FAVICON}">
<style>${ESTILO}</style></head><body><main>
<img src="${FAVICON}" width="44" height="44" alt="">
${corpo}</main></body></html>`;
}

function paginaDeErro(mensagem: string): string {
  return pagina(
    'Não foi possível conectar',
    `<h1>Não foi possível conectar</h1><p>${escaparHtml(mensagem)}</p>
<small>Volte ao Claude e tente adicionar o conector de novo.</small>`,
  );
}

interface PedidoDeAutorizacao {
  clientId: string;
  redirectUri: string;
  state: string | undefined;
  desafio: string;
  escopos: string[];
  cliente: Cliente;
}

function formulario(
  p: PedidoDeAutorizacao,
  opcoes: { erro?: string; email?: string } = {},
): string {
  const ocultos = {
    response_type: 'code',
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    code_challenge: p.desafio,
    code_challenge_method: 'S256',
    scope: p.escopos.join(' '),
    ...(p.state !== undefined ? { state: p.state } : {}),
  };
  const campos = Object.entries(ocultos)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${escaparHtml(v)}">`)
    .join('');
  const destino = new URL(p.redirectUri);
  const quem = ehLoopback(destino) ? 'Claude Code (neste computador)' : destino.host;
  const escrita = p.escopos.includes('agenda:write')
    ? `<label class="opcao"><input type="checkbox" name="escrita" value="sim" checked>
<span>Permitir também criar, editar e concluir eventos e tarefas</span></label>`
    : '';
  return pagina(
    'Conectar ao Claude',
    `<h1>Conectar o Claude ao Compasso</h1>
<p>O Claude (${escaparHtml(quem)}) pede acesso ao seu calendário: eventos, aulas e tarefas.</p>
${opcoes.erro ? `<div class="erro">${escaparHtml(opcoes.erro)}</div>` : ''}
<form method="post" action="/oauth/authorize">${campos}
<label for="email">E-mail</label>
<input id="email" type="email" name="email" autocomplete="username" required
  value="${escaparHtml(opcoes.email ?? '')}">
<label for="senha">Senha do Compasso</label>
<input id="senha" type="password" name="senha" autocomplete="current-password" required>
${escrita}
<div class="botoes">
<button class="negar" type="submit" name="acao" value="negar" formnovalidate>Cancelar</button>
<button class="permitir" type="submit" name="acao" value="permitir">Permitir</button>
</div></form>
<small>A conexão aparece no app em Configurações → Luna, onde também pode ser revogada.</small>`,
  );
}

// ---- rotas -------------------------------------------------------------------------------------

function ipDe(c: Context): string {
  const cabecalho = c.req.header('cf-connecting-ip');
  if (cabecalho) return cabecalho;
  try {
    return getConnInfo(c).remote.address ?? 'desconhecido';
  } catch {
    return 'desconhecido';
  }
}

function erroOauth(c: Context, status: 400 | 401 | 429, error: string, descricao: string) {
  return c.json({ error, error_description: descricao }, status, {
    'cache-control': 'no-store',
  });
}

function redirecionar(uri: string, parametros: Record<string, string | undefined>) {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(parametros)) if (v !== undefined) u.searchParams.set(k, v);
  return new Response(null, {
    status: 302,
    headers: { location: u.toString(), 'cache-control': 'no-store' },
  });
}

export interface OpcoesOauth {
  /** Limite de senha por conta (o mesmo de /auth/entrar). */
  limite: LimiteDeTentativas;
  /** Limite de senha por IP (o mesmo de /auth/entrar). */
  limitePorIp: LimiteDeTentativas;
  agora?: () => number;
}

export function rotasOauth(banco: Banco, config: Config, opcoes: OpcoesOauth) {
  const rotas = new Hono();
  const codigos = new Codigos();
  const agora = opcoes.agora ?? Date.now;
  // Registro e token: anônimos e baratos, mas sem teto viram um jeito de gastar a API.
  const limiteDeRegistro = new LimiteDeTentativas(30, 15 * 60_000);
  const limiteDeToken = new LimiteDeTentativas(60, 60_000);

  rotas.get('/.well-known/oauth-protected-resource', (c) =>
    c.json(metadadosDoRecurso(origemPublica(c, config))),
  );
  rotas.get('/.well-known/oauth-protected-resource/mcp', (c) =>
    c.json(metadadosDoRecurso(origemPublica(c, config))),
  );
  rotas.get('/.well-known/oauth-authorization-server', (c) =>
    c.json(metadadosDoServidor(origemPublica(c, config))),
  );

  rotas.post(
    '/oauth/register',
    bodyLimit({
      maxSize: 16 * 1024,
      onError: (c) => erroOauth(c, 400, 'invalid_client_metadata', 'corpo grande demais'),
    }),
    async (c) => {
      const ip = `registro:${ipDe(c)}`;
      if (limiteDeRegistro.bloqueadoPor(ip)) {
        return erroOauth(c, 429, 'too_many_requests', 'muitos registros; tente mais tarde');
      }
      limiteDeRegistro.registrarFalha(ip);
      const r = esquemaRegistro.safeParse(await c.req.json().catch(() => null));
      if (!r.success) {
        return erroOauth(c, 400, 'invalid_client_metadata', 'redirect_uris é obrigatório');
      }
      const d = r.data;
      const fora = d.redirect_uris.find((u) => !redirectPermitido(u, config));
      if (fora) {
        return erroOauth(
          c,
          400,
          'invalid_redirect_uri',
          `endereço de retorno não permitido: ${fora}`,
        );
      }
      if (d.grant_types && !d.grant_types.includes('authorization_code')) {
        return erroOauth(c, 400, 'invalid_client_metadata', 'só o fluxo authorization_code');
      }
      if (d.response_types && !d.response_types.includes('code')) {
        return erroOauth(c, 400, 'invalid_client_metadata', 'só response_type code');
      }
      const cliente: Cliente = { redirectUris: d.redirect_uris, nome: d.client_name || null };
      // O cliente é público (PKCE): sempre `none`, mesmo que o pedido sugira outro método.
      return c.json(
        {
          client_id: codificarCliente(cliente),
          client_id_issued_at: Math.floor(agora() / 1000),
          redirect_uris: cliente.redirectUris,
          ...(cliente.nome ? { client_name: cliente.nome } : {}),
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        },
        201,
        { 'cache-control': 'no-store' },
      );
    },
  );

  /**
   * Confere o pedido de autorização. Cliente ou retorno inválido viram página de erro (nunca se
   * redireciona para um endereço não conferido); o resto volta ao cliente como erro OAuth.
   */
  function lerPedido(
    c: Context,
    q: Record<string, string | undefined>,
  ): PedidoDeAutorizacao | Response {
    const cliente = lerCliente(q.client_id, config);
    if (!cliente) {
      return c.html(
        paginaDeErro('O Claude não se registrou direito neste servidor.'),
        400,
        CABECALHOS_HTML,
      );
    }
    const redirectUri =
      q.redirect_uri ?? (cliente.redirectUris.length === 1 ? cliente.redirectUris[0] : undefined);
    if (!redirectUri || !cliente.redirectUris.includes(redirectUri)) {
      return c.html(paginaDeErro('Endereço de retorno desconhecido.'), 400, CABECALHOS_HTML);
    }
    const falha = (error: string, descricao: string) =>
      redirecionar(redirectUri, {
        error,
        error_description: descricao,
        state: q.state,
        iss: origemPublica(c, config),
      });
    if (q.response_type !== 'code') {
      return falha('unsupported_response_type', 'só response_type=code');
    }
    if (!q.code_challenge || q.code_challenge_method !== 'S256') {
      return falha('invalid_request', 'PKCE com S256 é obrigatório');
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge)) {
      return falha('invalid_request', 'code_challenge inválido');
    }
    if (
      q.resource !== undefined &&
      q.resource.replace(/\/$/, '') !== recursoMcp(origemPublica(c, config))
    ) {
      return falha('invalid_target', 'recurso desconhecido');
    }
    const pedidos = (q.scope ?? '').split(' ').filter(Boolean);
    const escopos = pedidos.length
      ? ESCOPOS_OAUTH.filter((e) => pedidos.includes(e))
      : [...ESCOPOS_OAUTH];
    // Pedir escrita implica leitura: sem ler, nenhuma ferramenta é útil.
    if (escopos.length && !escopos.includes('agenda:read')) escopos.unshift('agenda:read');
    if (!escopos.length) return falha('invalid_scope', 'escopos aceitos: agenda:read agenda:write');
    return {
      clientId: q.client_id!,
      redirectUri,
      state: q.state,
      desafio: q.code_challenge,
      escopos,
      cliente,
    };
  }

  rotas.get('/oauth/authorize', (c) => {
    const p = lerPedido(c, c.req.query());
    if (p instanceof Response) return p;
    return c.html(formulario(p), 200, CABECALHOS_HTML);
  });

  rotas.post(
    '/oauth/authorize',
    bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.text('corpo grande demais', 413) }),
    async (c) => {
      const corpo = await c.req.parseBody();
      const q = Object.fromEntries(
        Object.entries(corpo).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : [])),
      ) as Record<string, string | undefined>;
      const p = lerPedido(c, q);
      if (p instanceof Response) return p;
      const iss = origemPublica(c, config);
      if (q.acao !== 'permitir') {
        return redirecionar(p.redirectUri, {
          error: 'access_denied',
          error_description: 'a pessoa cancelou',
          state: p.state,
          iss,
        });
      }

      const email = esquemaEmail.safeParse(q.email ?? '');
      const senha = (q.senha ?? '').slice(0, SENHA_MAX);
      const de = { email: q.email ?? '' };
      if (!email.success || !senha) {
        return c.html(
          formulario(p, { ...de, erro: 'Informe o e-mail e a senha.' }),
          400,
          CABECALHOS_HTML,
        );
      }
      const ip = `ip:${ipDe(c)}`;
      const espera = Math.max(
        opcoes.limite.bloqueadoPor(email.data),
        opcoes.limitePorIp.bloqueadoPor(ip),
      );
      if (espera) {
        const erro = `Muitas tentativas. Tente de novo em ${Math.ceil(espera / 60)} min.`;
        return c.html(formulario(p, { ...de, erro }), 429, {
          ...CABECALHOS_HTML,
          'retry-after': String(espera),
        });
      }
      const credencial = await banco.credencialPorEmail(email.data);
      // E-mail desconhecido confere contra um hash fictício: mesmo tempo, mesma resposta.
      const ok = await conferirSenha(
        senha,
        credencial?.passwordHash ?? (await hashDeSenhaFicticio()),
      );
      if (!credencial || !ok) {
        opcoes.limite.registrarFalha(email.data);
        opcoes.limitePorIp.registrarFalha(ip);
        return c.html(
          formulario(p, { ...de, erro: 'E-mail ou senha incorretos.' }),
          401,
          CABECALHOS_HTML,
        );
      }
      opcoes.limite.limpar(email.data);

      // O teto de 10 tokens de serviço vale também aqui: melhor avisar agora, com a pessoa na
      // página, do que falhar depois no Claude sem explicação.
      const ativos = await banco.comUsuario(credencial.userId, (r) => r.acesso.tokensDeServico());
      if (ativos.length >= 10) {
        return c.html(
          formulario(p, {
            ...de,
            erro: 'Sua conta já tem 10 tokens de integração ativos. Revogue um no app (Configurações → Luna) e tente de novo.',
          }),
          409,
          CABECALHOS_HTML,
        );
      }

      const escopos =
        q.escrita === 'sim' ? p.escopos : p.escopos.filter((e) => e !== 'agenda:write');
      const nome = p.cliente.nome
        ? p.cliente.nome.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40)
        : '';
      const codigo = codigos.emitir(
        {
          userId: credencial.userId,
          clientId: p.clientId,
          redirectUri: p.redirectUri,
          desafio: p.desafio,
          escopos,
          rotulo: `Conector MCP${nome ? ` (${nome})` : ''}`,
        },
        agora(),
      );
      return redirecionar(p.redirectUri, { code: codigo, state: p.state, iss });
    },
  );

  rotas.post(
    '/oauth/token',
    bodyLimit({
      maxSize: 16 * 1024,
      onError: (c) => erroOauth(c, 400, 'invalid_request', 'corpo grande demais'),
    }),
    async (c) => {
      const ip = `token:${ipDe(c)}`;
      if (limiteDeToken.bloqueadoPor(ip)) {
        return erroOauth(c, 429, 'too_many_requests', 'muitos pedidos; tente mais tarde');
      }
      limiteDeToken.registrarFalha(ip);
      const tipo = c.req.header('content-type') ?? '';
      if (!tipo.startsWith('application/x-www-form-urlencoded')) {
        return erroOauth(c, 400, 'invalid_request', 'use application/x-www-form-urlencoded');
      }
      const corpo = Object.fromEntries(new URLSearchParams(await c.req.text()));
      // Cliente público: o client_id pode vir no corpo ou no Basic (com segredo vazio, ignorado).
      let clientId = corpo.client_id;
      const basic = /^Basic (.+)$/.exec(c.req.header('authorization') ?? '');
      if (basic && !clientId) {
        const [id] = Buffer.from(basic[1]!, 'base64').toString('utf8').split(':');
        clientId = id ? decodeURIComponent(id) : undefined;
      }

      const emitirResposta = (access: string, refresh: string, escopos: string[]) =>
        c.json(
          {
            access_token: access,
            token_type: 'Bearer',
            expires_in: ACCESS_TTL_S,
            refresh_token: refresh,
            scope: escopos.join(' '),
          },
          200,
          { 'cache-control': 'no-store', pragma: 'no-cache' },
        );

      const access = randomBytes(32).toString('base64url');
      const refresh = randomBytes(32).toString('base64url');
      const expira = new Date(agora() + ACCESS_TTL_S * 1000);
      const refreshExpira = new Date(agora() + REFRESH_TTL_MS);

      if (corpo.grant_type === 'authorization_code') {
        if (!lerCliente(clientId, config)) {
          return erroOauth(c, 401, 'invalid_client', 'client_id desconhecido');
        }
        if (!corpo.code || !corpo.code_verifier) {
          return erroOauth(c, 400, 'invalid_request', 'code e code_verifier são obrigatórios');
        }
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(corpo.code_verifier)) {
          return erroOauth(c, 400, 'invalid_request', 'code_verifier inválido');
        }
        const codigo = codigos.consumir(corpo.code, agora());
        if (
          !codigo ||
          codigo.clientId !== clientId ||
          (corpo.redirect_uri !== undefined && corpo.redirect_uri !== codigo.redirectUri) ||
          !iguais(desafioDe(corpo.code_verifier), codigo.desafio)
        ) {
          return erroOauth(c, 400, 'invalid_grant', 'código inválido, vencido ou já usado');
        }
        if (
          corpo.resource !== undefined &&
          corpo.resource.replace(/\/$/, '') !== recursoMcp(origemPublica(c, config))
        ) {
          return erroOauth(c, 400, 'invalid_target', 'recurso desconhecido');
        }
        const id = await banco.comUsuario(codigo.userId, (r) =>
          r.acesso.emitirTokenOauth({
            tokenHash: hashDoToken(access),
            refreshHash: hashDoToken(refresh),
            rotulo: codigo.rotulo,
            escopos: codigo.escopos,
            expira,
            refreshExpira,
          }),
        );
        if (!id) {
          return erroOauth(
            c,
            400,
            'invalid_grant',
            'a conta já tem 10 tokens de integração ativos',
          );
        }
        return emitirResposta(access, refresh, codigo.escopos);
      }

      if (corpo.grant_type === 'refresh_token') {
        if (!corpo.refresh_token || corpo.refresh_token.length > 256) {
          return erroOauth(c, 400, 'invalid_request', 'refresh_token é obrigatório');
        }
        const renovado = await banco.renovarTokenOauth({
          refreshHash: hashDoToken(corpo.refresh_token),
          tokenHash: hashDoToken(access),
          novoRefreshHash: hashDoToken(refresh),
          expira,
          refreshExpira,
        });
        if (!renovado) {
          return erroOauth(c, 400, 'invalid_grant', 'refresh token inválido, vencido ou revogado');
        }
        return emitirResposta(access, refresh, renovado.escopos);
      }

      return erroOauth(c, 400, 'unsupported_grant_type', 'use authorization_code ou refresh_token');
    },
  );

  return rotas;
}
