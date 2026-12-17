-- Conexões OAuth do conector do Claude (ADR-0020). Mesmo desenho de 0016 e 0018: a API continua
-- sem enxergar api_tokens (ADR-0002) e tudo passa por funções SECURITY DEFINER.
--
-- Token com prazo (expires_at) deixa de valer quando vence. Os tokens antigos (aparelho, Luna)
-- têm expires_at nulo e continuam como estavam.
CREATE OR REPLACE FUNCTION resolver_sessao(p_token_hash text)
  RETURNS TABLE (user_id uuid, kind text, scopes text[])
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t.user_id, t.kind, t.scopes FROM api_tokens t
    WHERE t.token_hash = p_token_hash AND t.revoked_at IS NULL
      AND (t.expires_at IS NULL OR t.expires_at > now())
  $$;
--> statement-breakpoint
-- A anterior a 0018, mantida para o rollback (ADR-0011), também respeita o prazo.
CREATE OR REPLACE FUNCTION resolver_token(p_token_hash text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT user_id FROM api_tokens
    WHERE token_hash = p_token_hash AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
  $$;
--> statement-breakpoint
-- Lista do app (Configurações → Luna): a conexão do Claude aparece como um token de serviço e é
-- revogada pelo mesmo botão. A que passou do prazo do refresh já não vale e sai da lista.
CREATE OR REPLACE FUNCTION listar_tokens_de_servico()
  RETURNS TABLE (id uuid, label text, scopes text[], created_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t.id, t.label, t.scopes, t.created_at FROM api_tokens t
    WHERE t.user_id = app_user_id() AND t.kind = 'service' AND t.revoked_at IS NULL
      AND (t.refresh_expires_at IS NULL OR t.refresh_expires_at > now())
    ORDER BY t.created_at DESC
  $$;
--> statement-breakpoint
-- O teto de 10 tokens de serviço ativos por conta passa a contar as conexões OAuth vivas.
CREATE OR REPLACE FUNCTION emitir_token_de_servico(p_token_hash text, p_rotulo text, p_scopes text[])
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    IF app_user_id() IS NULL THEN
      RAISE EXCEPTION 'emitir_token_de_servico sem app.user_id';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('tokens_de_servico:' || app_user_id()::text));
    IF (SELECT count(*) FROM api_tokens
        WHERE user_id = app_user_id() AND kind = 'service' AND revoked_at IS NULL
          AND (refresh_expires_at IS NULL OR refresh_expires_at > now())) >= 10 THEN
      RETURN NULL;
    END IF;
    INSERT INTO api_tokens (token_hash, user_id, label, kind, scopes)
      VALUES (p_token_hash, app_user_id(), p_rotulo, 'service', p_scopes)
      RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;
--> statement-breakpoint
-- Cria a conexão OAuth na conta de app.user_id: access token com prazo e refresh token. NULL
-- quando a conta já tem 10 tokens de serviço ativos.
CREATE OR REPLACE FUNCTION emitir_token_oauth(
  p_token_hash text,
  p_refresh_hash text,
  p_rotulo text,
  p_scopes text[],
  p_expira timestamptz,
  p_refresh_expira timestamptz
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    IF app_user_id() IS NULL THEN
      RAISE EXCEPTION 'emitir_token_oauth sem app.user_id';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('tokens_de_servico:' || app_user_id()::text));
    IF (SELECT count(*) FROM api_tokens
        WHERE user_id = app_user_id() AND kind = 'service' AND revoked_at IS NULL
          AND (refresh_expires_at IS NULL OR refresh_expires_at > now())) >= 10 THEN
      RETURN NULL;
    END IF;
    INSERT INTO api_tokens
      (token_hash, user_id, label, kind, scopes, expires_at, refresh_hash, refresh_expires_at)
      VALUES (p_token_hash, app_user_id(), p_rotulo, 'service', p_scopes, p_expira,
        p_refresh_hash, p_refresh_expira)
      RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;
--> statement-breakpoint
-- Renovação (grant refresh_token): troca o access token e o refresh token numa instrução só,
-- sem app.user_id (quem renova só tem o refresh token). O refresh antigo deixa de valer na hora:
-- dois pedidos com o mesmo refresh, só um renova.
CREATE OR REPLACE FUNCTION renovar_token_oauth(
  p_refresh_hash text,
  p_token_hash text,
  p_novo_refresh_hash text,
  p_expira timestamptz,
  p_refresh_expira timestamptz
) RETURNS TABLE (user_id uuid, scopes text[])
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    UPDATE api_tokens t
      SET token_hash = p_token_hash, refresh_hash = p_novo_refresh_hash,
        expires_at = p_expira, refresh_expires_at = p_refresh_expira
      WHERE t.refresh_hash = p_refresh_hash AND t.revoked_at IS NULL
        AND t.refresh_expires_at > now()
      RETURNING t.user_id, t.scopes
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION emitir_token_oauth(text, text, text, text[], timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION renovar_token_oauth(text, text, text, timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION emitir_token_oauth(text, text, text, text[], timestamptz, timestamptz) TO compasso_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION renovar_token_oauth(text, text, text, timestamptz, timestamptz) TO compasso_app;
