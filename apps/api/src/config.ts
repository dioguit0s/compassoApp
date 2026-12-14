/** Variáveis de ambiente da API (especificação §9). */
export interface Config {
  databaseUrl: string;
  port: number;
  tzDefault: string;
  trashRetentionDays: number;
  syncCursorWindowSeconds: number;
  /** Volume das fotos de perfil, servido em /avatares/ (especificação §7, §9). */
  avatarDir: string;
  avatarMaxBytes: number;
  /** Versão no ar (commit da imagem, ADR-0011), devolvida por GET /api/v1/health. */
  versao: string;
  /** APKs e bundles OTA publicados, servidos em /app/android e /updates (ADR-0013). */
  releasesDir: string;
  /**
   * URL pública da API, para as URLs absolutas do APK e dos assets do OTA. Em produção o túnel
   * entrega HTTP à API, então a origem do pedido não serve; sem ela (desenvolvimento), usa-se a
   * origem do pedido.
   */
  urlPublica: string | null;
  /** De quantos em quantos minutos as agendas por link são baixadas (ADR-0020); 0 desliga. */
  agendasIntervaloMinutos: number;
}

function inteiro(nome: string, padrao: number): number {
  const bruto = process.env[nome];
  if (bruto === undefined || bruto === '') return padrao;
  const n = Number(bruto);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${nome} precisa ser um inteiro >= 0`);
  return n;
}

export function lerConfig(): Config {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL não definida');
  return {
    databaseUrl,
    port: inteiro('PORT', 3000),
    tzDefault: process.env.TZ_DEFAULT || 'America/Sao_Paulo',
    trashRetentionDays: inteiro('TRASH_RETENTION_DAYS', 30),
    syncCursorWindowSeconds: inteiro('SYNC_CURSOR_WINDOW_SECONDS', 60),
    avatarDir: process.env.AVATAR_DIR || './avatares',
    avatarMaxBytes: inteiro('AVATAR_MAX_BYTES', 5 * 1024 * 1024),
    versao: process.env.COMPASSO_VERSION || 'dev',
    releasesDir: process.env.RELEASES_DIR || './releases',
    urlPublica: process.env.URL_PUBLICA?.replace(/\/+$/, '') || null,
    agendasIntervaloMinutos: inteiro('AGENDAS_INTERVALO_MINUTOS', 15),
  };
}
