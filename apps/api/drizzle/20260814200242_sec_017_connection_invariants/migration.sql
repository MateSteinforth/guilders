ALTER TABLE "institution_connection" ADD COLUMN "provider_id" integer;--> statement-breakpoint
ALTER TABLE "institution_connection" ADD COLUMN "user_id" varchar(255);--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "institution_connection" AS ic
    LEFT JOIN "institution" AS i ON i."id" = ic."institution_id"
    LEFT JOIN "provider_connection" AS pc ON pc."id" = ic."provider_connection_id"
    WHERE i."id" IS NULL
       OR pc."id" IS NULL
       OR i."provider_id" IS DISTINCT FROM pc."provider_id"
  ) OR EXISTS (
    SELECT 1
    FROM "account" AS a
    LEFT JOIN "institution_connection" AS ic ON ic."id" = a."institution_connection_id"
    LEFT JOIN "provider_connection" AS pc ON pc."id" = ic."provider_connection_id"
    WHERE a."institution_connection_id" IS NOT NULL
      AND (
        ic."id" IS NULL
        OR pc."id" IS NULL
        OR a."user_id" IS DISTINCT FROM pc."user_id"
      )
  ) THEN
    RAISE EXCEPTION 'SEC-017 preflight failed: inconsistent connection ownership or provider data';
  END IF;
END
$$;--> statement-breakpoint
UPDATE "institution_connection" AS ic
SET
  "provider_id" = pc."provider_id",
  "user_id" = pc."user_id"
FROM "provider_connection" AS pc
WHERE pc."id" = ic."provider_connection_id";--> statement-breakpoint
CREATE FUNCTION "set_institution_connection_identity"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  connection_provider_id integer;
  connection_user_id varchar(255);
  institution_provider_id integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."institution_id" IS DISTINCT FROM OLD."institution_id"
      OR NEW."provider_connection_id" IS DISTINCT FROM OLD."provider_connection_id"
      OR NEW."provider_id" IS DISTINCT FROM OLD."provider_id"
      OR NEW."user_id" IS DISTINCT FROM OLD."user_id"
    THEN
      RAISE EXCEPTION 'institution connection identity is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  SELECT pc."provider_id", pc."user_id"
  INTO connection_provider_id, connection_user_id
  FROM "public"."provider_connection" AS pc
  WHERE pc."id" = NEW."provider_connection_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'provider connection does not exist' USING ERRCODE = '23503';
  END IF;

  SELECT i."provider_id"
  INTO institution_provider_id
  FROM "public"."institution" AS i
  WHERE i."id" = NEW."institution_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'institution does not exist' USING ERRCODE = '23503';
  END IF;

  IF connection_provider_id IS DISTINCT FROM institution_provider_id THEN
    RAISE EXCEPTION 'institution and provider connection providers do not match'
      USING ERRCODE = '23503';
  END IF;

  IF NEW."provider_id" IS NOT NULL
    AND NEW."provider_id" IS DISTINCT FROM connection_provider_id
  THEN
    RAISE EXCEPTION 'institution connection provider does not match provider connection'
      USING ERRCODE = '23503';
  END IF;

  IF NEW."user_id" IS NOT NULL
    AND NEW."user_id" IS DISTINCT FROM connection_user_id
  THEN
    RAISE EXCEPTION 'institution connection user does not match provider connection'
      USING ERRCODE = '23503';
  END IF;

  NEW."provider_id" := connection_provider_id;
  NEW."user_id" := connection_user_id;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "institution_connection_identity_trigger"
BEFORE INSERT OR UPDATE OF "institution_id", "provider_connection_id", "provider_id", "user_id"
ON "institution_connection"
FOR EACH ROW
EXECUTE FUNCTION "set_institution_connection_identity"();--> statement-breakpoint
ALTER TABLE "institution_connection" ALTER COLUMN "provider_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "institution_connection" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "institution_connection_id_user_unique_idx" ON "institution_connection" ("id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "institution_id_provider_unique_idx" ON "institution" ("id","provider_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_connection_id_user_provider_unique_idx" ON "provider_connection" ("id","user_id","provider_id");--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_institution_connection_owner_fkey" FOREIGN KEY ("institution_connection_id","user_id") REFERENCES "institution_connection"("id","user_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "institution_connection" ADD CONSTRAINT "institution_connection_institution_provider_fkey" FOREIGN KEY ("institution_id","provider_id") REFERENCES "institution"("id","provider_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "institution_connection" ADD CONSTRAINT "institution_connection_provider_owner_fkey" FOREIGN KEY ("provider_connection_id","user_id","provider_id") REFERENCES "provider_connection"("id","user_id","provider_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "account" DROP CONSTRAINT "account_ok0j2ud8i0Kr_fkey";--> statement-breakpoint
ALTER TABLE "institution_connection" DROP CONSTRAINT "institution_connection_institution_id_institution_id_fkey";--> statement-breakpoint
ALTER TABLE "institution_connection" DROP CONSTRAINT "institution_connection_Jy4P5KZYFGDz_fkey";
