-- Tentativas reprovadas (docs/SPEC-tentativas-reprovadas.md §5): regras que o Drizzle não declara.
-- Reverter: DROP TRIGGER trg_tentativas_reprovadas_atualizado ON rh.tentativas_reprovadas;
-- DROP FUNCTION rh.fn_tentativas_reprovadas_atualizado().

CREATE OR REPLACE FUNCTION rh.fn_tentativas_reprovadas_atualizado() RETURNS trigger
LANGUAGE plpgsql
SET search_path = rh, public
AS $$
BEGIN
    NEW.atualizado_em := now();
    RETURN NEW;
END;
$$;
--> statement-breakpoint

CREATE TRIGGER trg_tentativas_reprovadas_atualizado
    BEFORE UPDATE ON rh.tentativas_reprovadas
    FOR EACH ROW EXECUTE FUNCTION rh.fn_tentativas_reprovadas_atualizado();
--> statement-breakpoint

COMMENT ON TABLE rh.tentativas_reprovadas IS
  'Batida reprovada na verificação de vivacidade. Não é marcação: nada aqui cria nem altera batida (Portaria 671). A foto é biometria, fica cifrada fora do banco e é apagada pela retenção do coletor.';
--> statement-breakpoint

COMMENT ON COLUMN rh.tentativas_reprovadas.limiar_vivacidade IS
  'Limiar de vivacidade em vigor na reprovação. NULL só em fotos gravadas antes de o coletor anotar o valor.';
