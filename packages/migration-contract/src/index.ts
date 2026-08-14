import stableStringify from "fast-json-stable-stringify";
import { z } from "zod";

export const MONEYMONEY_BUNDLE_FORMAT = "guilders.moneymoney-migration" as const;
export const MONEYMONEY_BUNDLE_VERSION = 1 as const;

const sectionNames = ["accounts", "categories", "transactions", "portfolio"] as const;
export type MoneyMoneySectionName = (typeof sectionNames)[number];

const sourceIdSchema = z.string().min(1).max(255);
const decimalSchema = z
  .string()
  .max(64)
  .regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/, "Expected a base-10 decimal string");
const currencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, "Expected uppercase three-letter currency syntax");
const dateTimeSchema = z.iso.datetime({ offset: true });
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/, "Expected a lowercase SHA-256 digest");
const sourceIdOriginSchema = z.enum(["moneymoney", "derived_sha256"]);
const accountSubtypeType = {
  depository: "asset",
  brokerage: "asset",
  crypto: "asset",
  property: "asset",
  vehicle: "asset",
  creditcard: "liability",
  loan: "liability",
  stock: "asset",
} as const;

function isJsonValue(value: unknown, seen = new Set<object>()): boolean {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return true;
  }
  if (typeof value !== "object" || seen.has(value)) return false;
  if (
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  ) {
    return false;
  }

  seen.add(value);
  const valid = Array.isArray(value)
    ? value.every((entry) => isJsonValue(entry, seen))
    : Object.values(value).every((entry) => isJsonValue(entry, seen));
  seen.delete(value);
  return valid;
}

const sourceFieldsSchema = z
  .record(z.string(), z.unknown())
  .refine(isJsonValue, "Source fields must contain only finite JSON values");

const sourceIdentitySchema = z.strictObject({
  source_id: sourceIdSchema,
  source_id_origin: sourceIdOriginSchema,
});

function validateSourceIdentity(
  record: { source_id: string; source_id_origin: "moneymoney" | "derived_sha256" },
  context: z.RefinementCtx,
): void {
  if (record.source_id_origin === "derived_sha256" && !/^[a-f0-9]{64}$/.test(record.source_id)) {
    context.addIssue({
      code: "custom",
      message: "A derived_sha256 source ID must be a lowercase SHA-256 digest",
    });
  }
}

export const moneyMoneyAccountSchema = sourceIdentitySchema
  .extend({
    name: z.string().min(1).max(1000),
    currency: currencySchema,
    balance: decimalSchema,
    balance_at: dateTimeSchema.nullable(),
    source_type: z.string().max(255).nullable(),
    archived: z.boolean().nullable(),
    notes: z.string().max(100_000).nullable(),
    proposed_mapping: z.strictObject({
      type: z.enum(["asset", "liability"]).nullable(),
      subtype: z
        .enum([
          "depository",
          "brokerage",
          "crypto",
          "property",
          "vehicle",
          "creditcard",
          "loan",
          "stock",
        ])
        .nullable(),
      review_required: z.boolean(),
    }),
    source_fields: sourceFieldsSchema,
  })
  .superRefine((account, context) => {
    validateSourceIdentity(account, context);
    const { type, subtype, review_required: reviewRequired } = account.proposed_mapping;
    if ((type === null) !== (subtype === null)) {
      context.addIssue({
        code: "custom",
        message: "Account mapping type and subtype must both be set or both be null",
      });
    }
    if (type !== null && subtype !== null && accountSubtypeType[subtype] !== type) {
      context.addIssue({
        code: "custom",
        message: "Account mapping subtype does not belong to its type",
      });
    }
    if (type === null && !reviewRequired) {
      context.addIssue({
        code: "custom",
        message: "An unmapped account must require review",
      });
    }
  });

export const moneyMoneyCategorySchema = sourceIdentitySchema
  .extend({
    name: z.string().min(1).max(1000),
    parent_source_id: sourceIdSchema.nullable(),
    source_fields: sourceFieldsSchema,
  })
  .superRefine(validateSourceIdentity);

export const moneyMoneyTransactionSchema = sourceIdentitySchema
  .extend({
    account_source_id: sourceIdSchema,
    amount: decimalSchema,
    currency: currencySchema,
    booking_at: dateTimeSchema,
    value_at: dateTimeSchema.nullable(),
    booked: z.boolean().nullable(),
    name: z.string().max(100_000),
    purpose: z.string().max(100_000),
    category_source_id: sourceIdSchema.nullable(),
    comment: z.string().max(100_000).nullable(),
    checkmark: z.boolean().nullable(),
    source_fields: sourceFieldsSchema,
  })
  .superRefine(validateSourceIdentity);

export const moneyMoneyPortfolioPositionSchema = sourceIdentitySchema
  .extend({
    account_source_id: sourceIdSchema,
    name: z.string().min(1).max(1000),
    quantity: decimalSchema,
    currency: currencySchema.nullable(),
    market_value: decimalSchema.nullable(),
    value_at: dateTimeSchema.nullable(),
    identifiers: z.strictObject({
      isin: z.string().max(32).nullable(),
      wkn: z.string().max(32).nullable(),
      ticker: z.string().max(64).nullable(),
    }),
    source_fields: sourceFieldsSchema,
  })
  .superRefine(validateSourceIdentity);

export const moneyMoneyBundleDataSchema = z.strictObject({
  accounts: z.array(moneyMoneyAccountSchema),
  categories: z.array(moneyMoneyCategorySchema),
  transactions: z.array(moneyMoneyTransactionSchema),
  portfolio: z.array(moneyMoneyPortfolioPositionSchema),
});

const manifestSectionSchema = z.strictObject({
  name: z.enum(sectionNames),
  record_count: z.number().int().nonnegative(),
  sha256: sha256Schema,
});

export const moneyMoneyBundleSchema = z.strictObject({
  manifest: z.strictObject({
    format: z.literal(MONEYMONEY_BUNDLE_FORMAT),
    version: z.literal(MONEYMONEY_BUNDLE_VERSION),
    bundle_id: z.uuid(),
    created_at: dateTimeSchema,
    source: z.strictObject({
      application: z.literal("MoneyMoney"),
      application_version: z.string().min(1).max(100),
      source_instance_id: z.uuid(),
      source_instance_id_origin: z.enum(["moneymoney", "helper_generated"]),
      locale: z.string().min(2).max(35),
      timezone: z.string().min(1).max(100),
    }),
    sections: z.array(manifestSectionSchema).length(sectionNames.length),
    content_sha256: sha256Schema,
  }),
  data: moneyMoneyBundleDataSchema,
});

export type MoneyMoneyBundleData = z.infer<typeof moneyMoneyBundleDataSchema>;
export type MoneyMoneyBundle = z.infer<typeof moneyMoneyBundleSchema>;

export class MoneyMoneyBundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyMoneyBundleError";
  }
}

export async function sha256CanonicalJson(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(stableStringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function createMoneyMoneyBundle(input: {
  bundleId: string;
  createdAt: string;
  applicationVersion: string;
  sourceInstanceId: string;
  sourceInstanceIdOrigin: "moneymoney" | "helper_generated";
  locale: string;
  timezone: string;
  data: MoneyMoneyBundleData;
}): Promise<MoneyMoneyBundle> {
  const data = moneyMoneyBundleDataSchema.parse(input.data);
  const sections = await Promise.all(
    sectionNames.map(async (name) => ({
      name,
      record_count: data[name].length,
      sha256: await sha256CanonicalJson(data[name]),
    })),
  );

  const manifestWithoutContentDigest = {
    format: MONEYMONEY_BUNDLE_FORMAT,
    version: MONEYMONEY_BUNDLE_VERSION,
    bundle_id: input.bundleId,
    created_at: input.createdAt,
    source: {
      application: "MoneyMoney" as const,
      application_version: input.applicationVersion,
      source_instance_id: input.sourceInstanceId,
      source_instance_id_origin: input.sourceInstanceIdOrigin,
      locale: input.locale,
      timezone: input.timezone,
    },
    sections,
  };

  return verifyMoneyMoneyBundle({
    manifest: {
      ...manifestWithoutContentDigest,
      content_sha256: await sha256CanonicalJson({
        manifest: manifestWithoutContentDigest,
        data,
      }),
    },
    data,
  });
}

function assertUniqueIds(
  records: ReadonlyArray<{ source_id: string }>,
  section: MoneyMoneySectionName,
): void {
  const ids = new Set<string>();
  for (const record of records) {
    if (ids.has(record.source_id)) {
      throw new MoneyMoneyBundleError(`Duplicate ${section} source_id`);
    }
    ids.add(record.source_id);
  }
}

function assertAcyclicCategories(
  categories: ReadonlyArray<{ source_id: string; parent_source_id: string | null }>,
): void {
  const parentById = new Map(
    categories.map((category) => [category.source_id, category.parent_source_id]),
  );
  for (const category of categories) {
    const visited = new Set<string>();
    let current: string | null | undefined = category.source_id;
    while (current !== null && current !== undefined) {
      if (visited.has(current)) {
        throw new MoneyMoneyBundleError("Category hierarchy contains a cycle");
      }
      visited.add(current);
      current = parentById.get(current);
    }
  }
}

export async function verifyMoneyMoneyBundle(input: unknown): Promise<MoneyMoneyBundle> {
  const parsed = moneyMoneyBundleSchema.safeParse(input);
  if (!parsed.success) throw new MoneyMoneyBundleError("Bundle does not match contract version 1");

  const bundle = parsed.data;
  const manifestSections = new Map(
    bundle.manifest.sections.map((section) => [section.name, section]),
  );
  if (manifestSections.size !== sectionNames.length) {
    throw new MoneyMoneyBundleError("Manifest must list each section exactly once");
  }

  for (const name of sectionNames) {
    const manifestSection = manifestSections.get(name);
    if (!manifestSection) throw new MoneyMoneyBundleError(`Manifest is missing ${name}`);
    if (manifestSection.record_count !== bundle.data[name].length) {
      throw new MoneyMoneyBundleError(`Record count mismatch for ${name}`);
    }
    if ((await sha256CanonicalJson(bundle.data[name])) !== manifestSection.sha256) {
      throw new MoneyMoneyBundleError(`Checksum mismatch for ${name}`);
    }
    assertUniqueIds(bundle.data[name], name);
  }

  const { content_sha256: contentDigest, ...manifestWithoutContentDigest } = bundle.manifest;
  const expectedContentDigest = await sha256CanonicalJson({
    manifest: manifestWithoutContentDigest,
    data: bundle.data,
  });
  if (contentDigest !== expectedContentDigest) {
    throw new MoneyMoneyBundleError("Content checksum mismatch");
  }

  const accountIds = new Set(bundle.data.accounts.map((record) => record.source_id));
  const categoryIds = new Set(bundle.data.categories.map((record) => record.source_id));
  for (const category of bundle.data.categories) {
    if (category.parent_source_id !== null && !categoryIds.has(category.parent_source_id)) {
      throw new MoneyMoneyBundleError("Category references an unknown parent_source_id");
    }
  }
  assertAcyclicCategories(bundle.data.categories);

  for (const transaction of bundle.data.transactions) {
    if (!accountIds.has(transaction.account_source_id)) {
      throw new MoneyMoneyBundleError("Transaction references an unknown account_source_id");
    }
    if (
      transaction.category_source_id !== null &&
      !categoryIds.has(transaction.category_source_id)
    ) {
      throw new MoneyMoneyBundleError("Transaction references an unknown category_source_id");
    }
  }
  for (const position of bundle.data.portfolio) {
    if (!accountIds.has(position.account_source_id)) {
      throw new MoneyMoneyBundleError("Portfolio position references an unknown account_source_id");
    }
  }

  return bundle;
}
