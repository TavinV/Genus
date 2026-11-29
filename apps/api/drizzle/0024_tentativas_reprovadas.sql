CREATE TABLE "rh"."tentativas_reprovadas" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rh"."tentativas_reprovadas_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"conta_id" bigint NOT NULL,
	"estabelecimento_id" bigint NOT NULL,
	"aparelho_id" bigint NOT NULL,
	"sequencia_aparelho" bigint NOT NULL,
	"capturada_em" timestamp with time zone NOT NULL,
	"recebida_em" timestamp with time zone NOT NULL,
	"nota_vivacidade" real,
	"limiar_vivacidade" real,
	"foto_chave" text NOT NULL,
	"foto_sha256" "bytea" NOT NULL,
	"foto_mime" text NOT NULL,
	"foto_tamanho_bytes" bigint NOT NULL,
	"foto_apagada_em" timestamp with time zone,
	"status" text DEFAULT 'pendente' NOT NULL,
	"decidida_por_id" bigint,
	"decidida_em" timestamp with time zone,
	"nota_decisao" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_tentativas_reprovadas_foto" UNIQUE("conta_id","foto_chave"),
	CONSTRAINT "ck_tentativas_reprovadas_status" CHECK (status IN ('pendente','fraude_confirmada','alarme_falso')),
	CONSTRAINT "ck_tentativas_reprovadas_decisao" CHECK ((status = 'pendente') = (decidida_em IS NULL) AND (decidida_em IS NULL) = (decidida_por_id IS NULL) AND (status <> 'pendente' OR nota_decisao IS NULL)),
	CONSTRAINT "ck_tentativas_reprovadas_foto" CHECK (octet_length(foto_sha256) = 32 AND foto_tamanho_bytes > 0)
);
--> statement-breakpoint
ALTER TABLE "rh"."tentativas_reprovadas" ADD CONSTRAINT "fk_tentativas_reprovadas_estabelecimento" FOREIGN KEY ("conta_id","estabelecimento_id") REFERENCES "rh"."estabelecimentos"("conta_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rh"."tentativas_reprovadas" ADD CONSTRAINT "fk_tentativas_reprovadas_aparelho" FOREIGN KEY ("conta_id","aparelho_id") REFERENCES "rh"."aparelhos"("conta_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rh"."tentativas_reprovadas" ADD CONSTRAINT "fk_tentativas_reprovadas_decidida_por" FOREIGN KEY ("conta_id","decidida_por_id") REFERENCES "rh"."usuarios"("conta_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_tentativas_reprovadas_lista" ON "rh"."tentativas_reprovadas" USING btree ("conta_id","estabelecimento_id","status","capturada_em" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_tentativas_reprovadas_aparelho" ON "rh"."tentativas_reprovadas" USING btree ("conta_id","aparelho_id","recebida_em");