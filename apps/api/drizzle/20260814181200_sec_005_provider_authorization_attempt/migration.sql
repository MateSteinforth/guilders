CREATE TABLE "provider_authorization_attempt" (
	"jti" text PRIMARY KEY,
	"issued_at" timestamp NOT NULL,
	"expires_at" timestamp NOT NULL,
	"provider_id" integer NOT NULL,
	"operation" varchar(16) NOT NULL,
	"user_id" text NOT NULL,
	"institution_id" integer NOT NULL,
	"session_id" text NOT NULL,
	"institution_connection_id" integer,
	CONSTRAINT "provider_authorization_attempt_operation_check" CHECK ("operation" in ('connect', 'reconnect', 'refresh')),
	CONSTRAINT "provider_authorization_attempt_target_check" CHECK (("operation" = 'connect' and "institution_connection_id" is null)
        or
        ("operation" in ('reconnect', 'refresh') and "institution_connection_id" is not null)),
	CONSTRAINT "provider_authorization_attempt_expiry_check" CHECK ("expires_at" > "issued_at")
);
--> statement-breakpoint
CREATE INDEX "provider_authorization_attempt_expiry_idx" ON "provider_authorization_attempt" ("expires_at");--> statement-breakpoint
CREATE INDEX "provider_authorization_attempt_session_idx" ON "provider_authorization_attempt" ("session_id");--> statement-breakpoint
CREATE INDEX "provider_authorization_attempt_user_idx" ON "provider_authorization_attempt" ("user_id");--> statement-breakpoint
ALTER TABLE "provider_authorization_attempt" ADD CONSTRAINT "provider_authorization_attempt_provider_id_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "provider_authorization_attempt" ADD CONSTRAINT "provider_authorization_attempt_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "provider_authorization_attempt" ADD CONSTRAINT "provider_authorization_attempt_lw3pdUsf4dQF_fkey" FOREIGN KEY ("institution_id") REFERENCES "institution"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "provider_authorization_attempt" ADD CONSTRAINT "provider_authorization_attempt_session_id_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "provider_authorization_attempt" ADD CONSTRAINT "provider_authorization_attempt_RYskin39jteL_fkey" FOREIGN KEY ("institution_connection_id") REFERENCES "institution_connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;