-- Agendas externas (ADR-0020). Tabela só do servidor: sem trigger de carimbo nem tombstone, então
-- a API também pode apagar a linha.
GRANT SELECT, INSERT, UPDATE, DELETE ON "calendar_subscriptions" TO compasso_app;
--> statement-breakpoint
-- O agendador da API atualiza as agendas de todas as contas, mas o RLS só deixa ver as da conta
-- de app.user_id. Esta função devolve só o par (id, user_id) das vencidas — nunca a URL —, e a
-- atualização de cada uma roda depois numa transação escopada à conta dona, como qualquer pedido.
CREATE OR REPLACE FUNCTION agendas_vencidas(p_intervalo interval)
  RETURNS TABLE (id uuid, user_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.id, s.user_id FROM calendar_subscriptions s
    WHERE s.last_attempt_at IS NULL OR s.last_attempt_at <= now() - p_intervalo
    ORDER BY s.last_attempt_at NULLS FIRST
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agendas_vencidas(interval) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION agendas_vencidas(interval) TO compasso_app;
