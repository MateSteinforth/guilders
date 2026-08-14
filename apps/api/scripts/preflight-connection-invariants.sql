-- Read-only SEC-017 production preflight. Run with psql ON_ERROR_STOP before rollout.
WITH violations AS (
  SELECT
    'institution_provider_mismatch'::text AS violation,
    ic."id" AS institution_connection_id,
    NULL::integer AS account_id,
    ic."institution_id",
    ic."provider_connection_id"
  FROM "institution_connection" AS ic
  LEFT JOIN "institution" AS i ON i."id" = ic."institution_id"
  LEFT JOIN "provider_connection" AS pc ON pc."id" = ic."provider_connection_id"
  WHERE i."id" IS NULL
     OR pc."id" IS NULL
     OR i."provider_id" IS DISTINCT FROM pc."provider_id"

  UNION ALL

  SELECT
    'account_owner_mismatch'::text AS violation,
    ic."id" AS institution_connection_id,
    a."id" AS account_id,
    ic."institution_id",
    ic."provider_connection_id"
  FROM "account" AS a
  LEFT JOIN "institution_connection" AS ic ON ic."id" = a."institution_connection_id"
  LEFT JOIN "institution" AS i ON i."id" = ic."institution_id"
  LEFT JOIN "provider_connection" AS pc ON pc."id" = ic."provider_connection_id"
  WHERE a."institution_connection_id" IS NOT NULL
    AND (
      ic."id" IS NULL
      OR pc."id" IS NULL
      OR a."user_id" IS DISTINCT FROM pc."user_id"
    )
)
SELECT *
FROM violations
ORDER BY violation, institution_connection_id, account_id;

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
    RAISE EXCEPTION 'SEC-017 preflight failed: review every reported violation before rollout';
  END IF;
END
$$;
