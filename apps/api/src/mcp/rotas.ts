import { createMcpHandler } from '@modelcontextprotocol/server';
import { Hono, type Context } from 'hono';
import { hashDoToken, tokenDoCabecalho } from '../auth';
import type { Config } from '../config';
import type { Banco } from '../db/banco';
import { LimiteDeTentativas } from '../limite';
import { ESCOPOS_OAUTH, origemPublica, recursoMcp, rotasOauth, type OpcoesOauth } from './oauth';
import { criarServidorMcp } from './servidor';

/** Chamadas por minuto por token: uma conversa faz algumas dezenas; isto só segura um laço. */
export const LIMITE_MCP_POR_MINUTO = 120;

/**
 * O conector do Claude (ADR-0020): o servidor de autorização OAuth e o servidor MCP em `/mcp`
 * (Streamable HTTP, sem sessão: cada requisição cria a instância, presa à conta do token).
 */
export function rotasMcp(
  banco: Banco,
  config: Config,
  opcoes: OpcoesOauth & { limiteMcp?: LimiteDeTentativas },
) {
  const rotas = new Hono();
  const limite = opcoes.limiteMcp ?? new LimiteDeTentativas(LIMITE_MCP_POR_MINUTO, 60_000);

  const handler = createMcpHandler(
    ({ authInfo }) => {
      const userId = authInfo?.extra?.userId;
      if (typeof userId !== 'string') throw new Error('MCP sem conta autenticada');
      return criarServidorMcp(banco, { userId, escopos: authInfo!.scopes }, config.versao);
    },
    { maxRequestBodySize: 64 * 1024, onerror: (e) => console.error('mcp:', e.message) },
  );

  rotas.route('/', rotasOauth(banco, config, opcoes));

  /** 401 com o ponteiro para os metadados: é por ele que o Claude descobre o OAuth (RFC 9728). */
  const naoAutorizado = (c: Context, tokenInvalido: boolean) => {
    const origem = origemPublica(c, config);
    const partes = [
      `resource_metadata="${origem}/.well-known/oauth-protected-resource/mcp"`,
      `scope="${ESCOPOS_OAUTH.join(' ')}"`,
      ...(tokenInvalido ? ['error="invalid_token"'] : []),
    ];
    return c.json(
      {
        jsonrpc: '2.0',
        error: { code: -32001, message: 'não autorizado: conecte o Compasso de novo' },
        id: null,
      },
      401,
      { 'www-authenticate': `Bearer ${partes.join(', ')}` },
    );
  };

  rotas.all('/mcp', async (c) => {
    // Navegador de outro site não fala com o MCP (proteção contra DNS rebinding da especificação).
    const origin = c.req.header('origin');
    if (origin && origin !== origemPublica(c, config)) {
      return c.json(
        { jsonrpc: '2.0', error: { code: -32000, message: 'origem recusada' }, id: null },
        403,
      );
    }
    const cabecalho = c.req.header('authorization');
    const token = tokenDoCabecalho(cabecalho);
    if (!token) return naoAutorizado(c, cabecalho !== undefined);
    const tokenHash = hashDoToken(token);
    const sessao = await banco.resolverToken(tokenHash);
    // Só token de serviço (OAuth do Claude ou o da Luna); o de aparelho tem acesso total e não
    // sai do app.
    if (!sessao || sessao.tipo !== 'service' || !sessao.escopos) return naoAutorizado(c, true);
    const espera = limite.bloqueadoPor(tokenHash);
    if (espera) {
      return c.json(
        {
          jsonrpc: '2.0',
          error: { code: -32000, message: `muitas chamadas; tente de novo em ${espera} s` },
          id: null,
        },
        429,
        { 'retry-after': String(espera) },
      );
    }
    limite.registrarFalha(tokenHash); // aqui conta toda requisição, não só falha
    return handler.fetch(c.req.raw, {
      authInfo: {
        token,
        clientId: 'compasso',
        scopes: sessao.escopos,
        resource: new URL(recursoMcp(origemPublica(c, config))),
        extra: { userId: sessao.userId },
      },
    });
  });

  return rotas;
}
