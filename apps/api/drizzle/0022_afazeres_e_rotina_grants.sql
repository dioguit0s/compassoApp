CREATE TRIGGER todos_carimbar_servidor BEFORE INSERT OR UPDATE ON "todos"
  FOR EACH ROW EXECUTE FUNCTION carimbar_servidor();
--> statement-breakpoint
CREATE TRIGGER routine_steps_carimbar_servidor BEFORE INSERT OR UPDATE ON "routine_steps"
  FOR EACH ROW EXECUTE FUNCTION carimbar_servidor();
--> statement-breakpoint
CREATE TRIGGER routine_checks_carimbar_servidor BEFORE INSERT OR UPDATE ON "routine_checks"
  FOR EACH ROW EXECUTE FUNCTION carimbar_servidor();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "todos", "routine_steps", "routine_checks" TO compasso_app;
