import { t } from "elysia";

import { insertAccountSchema } from "../../db/schema/accounts";
import type { Account as DbAccount, InsertAccount } from "../../db/schema/accounts";
import { AccountSubtypeEnum, AccountTypeEnum } from "../../db/schema/enums";
import type { InstitutionConnection } from "../../db/schema/institution-connections";
import type { Institution } from "../../db/schema/institutions";
import type { Provider } from "../../db/schema/providers";

// Subtype to type mapping
export const subtypeToType: Record<string, string> = {
  [AccountSubtypeEnum.depository]: AccountTypeEnum.asset,
  [AccountSubtypeEnum.brokerage]: AccountTypeEnum.asset,
  [AccountSubtypeEnum.crypto]: AccountTypeEnum.asset,
  [AccountSubtypeEnum.property]: AccountTypeEnum.asset,
  [AccountSubtypeEnum.vehicle]: AccountTypeEnum.asset,
  [AccountSubtypeEnum.creditcard]: AccountTypeEnum.liability,
  [AccountSubtypeEnum.loan]: AccountTypeEnum.liability,
  [AccountSubtypeEnum.stock]: AccountTypeEnum.asset,
};

export const idParamSchema = t.Object({
  id: t.Number(),
});

const accountInputFields = [
  "cost",
  "currency",
  "documents",
  "image",
  "investable",
  "name",
  "notes",
  "parent",
  "subtype",
  "tax_rate",
  "taxability",
  "ticker",
  "units",
  "value",
] as const;

const accountInputFieldSet = new Set<string>(accountInputFields);

export function getUnexpectedAccountInputFields(body: unknown): string[] {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return [];
  }

  return Object.keys(body).filter((field) => !accountInputFieldSet.has(field));
}

export const createAccountSchema = t.Pick(insertAccountSchema, [...accountInputFields], {
  additionalProperties: false,
});
export const updateAccountSchema = t.Partial(createAccountSchema);

export type Account = DbAccount & {
  institutionConnection?:
    | (InstitutionConnection & {
        institution?: Institution & { provider?: Provider | null };
        provider?: Provider | null;
      })
    | null;
  children?: Account[];
};

export type CreateAccount = Pick<InsertAccount, (typeof accountInputFields)[number]>;

export type UpdateAccount = Partial<CreateAccount>;
