import fs from "node:fs";

import { describe, expect, it } from "vitest";

import {
  createMoneyMoneyBundle,
  MoneyMoneyBundleError,
  sha256CanonicalJson,
  verifyMoneyMoneyBundle,
  type MoneyMoneyBundle,
} from "../src";

function fixture(name: string): MoneyMoneyBundle {
  return JSON.parse(
    fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"),
  ) as MoneyMoneyBundle;
}

async function updateSectionChecksum(
  bundle: MoneyMoneyBundle,
  name: keyof MoneyMoneyBundle["data"],
) {
  const section = bundle.manifest.sections.find((candidate) => candidate.name === name);
  if (!section) throw new Error(`Missing fixture section ${name}`);
  section.record_count = bundle.data[name].length;
  section.sha256 = await sha256CanonicalJson(bundle.data[name]);
  const { content_sha256: _contentDigest, ...manifestWithoutContentDigest } = bundle.manifest;
  bundle.manifest.content_sha256 = await sha256CanonicalJson({
    manifest: manifestWithoutContentDigest,
    data: bundle.data,
  });
}

describe("MoneyMoney migration contract", () => {
  it.each(["synthetic-en-US", "synthetic-de-DE"])(
    "validates the %s locale fixture",
    async (name) => {
      const bundle = fixture(name);
      await expect(verifyMoneyMoneyBundle(bundle)).resolves.toEqual(bundle);
    },
  );

  it("creates deterministic section checksums independent of object key order", async () => {
    await expect(sha256CanonicalJson({ b: 2, a: 1 })).resolves.toBe(
      await sha256CanonicalJson({ a: 1, b: 2 }),
    );

    const source = fixture("synthetic-en-US");
    const built = await createMoneyMoneyBundle({
      bundleId: source.manifest.bundle_id,
      createdAt: source.manifest.created_at,
      applicationVersion: source.manifest.source.application_version,
      sourceInstanceId: source.manifest.source.source_instance_id,
      sourceInstanceIdOrigin: source.manifest.source.source_instance_id_origin,
      locale: source.manifest.source.locale,
      timezone: source.manifest.source.timezone,
      data: source.data,
    });
    expect(built.manifest.sections).toEqual(source.manifest.sections);
  });

  it("binds source identity and all manifest metadata into the content checksum", async () => {
    const bundle = structuredClone(fixture("synthetic-en-US"));
    bundle.manifest.source.source_instance_id = "20000000-0000-4000-8000-000000000001";
    await expect(verifyMoneyMoneyBundle(bundle)).rejects.toThrow("Content checksum mismatch");
  });

  it("rejects a one-byte data change when its checksum is unchanged", async () => {
    const bundle = structuredClone(fixture("synthetic-en-US"));
    bundle.data.transactions[0]!.purpose = "Synthetic salarx";
    await expect(verifyMoneyMoneyBundle(bundle)).rejects.toThrow(
      "Checksum mismatch for transactions",
    );
  });

  it("rejects duplicate/missing manifest sections and count mismatches", async () => {
    const duplicateSection = structuredClone(fixture("synthetic-en-US"));
    duplicateSection.manifest.sections[3] = structuredClone(duplicateSection.manifest.sections[0]!);
    await expect(verifyMoneyMoneyBundle(duplicateSection)).rejects.toThrow(
      "Manifest must list each section exactly once",
    );

    const missingSection = structuredClone(fixture("synthetic-en-US")) as unknown as {
      manifest: { sections: unknown[] };
    };
    missingSection.manifest.sections.pop();
    await expect(verifyMoneyMoneyBundle(missingSection)).rejects.toThrow(
      "Bundle does not match contract version 1",
    );

    const wrongCount = structuredClone(fixture("synthetic-en-US"));
    wrongCount.manifest.sections[0]!.record_count += 1;
    await expect(verifyMoneyMoneyBundle(wrongCount)).rejects.toThrow(
      "Record count mismatch for accounts",
    );
  });

  it("rejects duplicate source IDs even when the count and checksum match", async () => {
    const bundle = structuredClone(fixture("synthetic-en-US"));
    bundle.data.transactions.push(structuredClone(bundle.data.transactions[0]!));
    await updateSectionChecksum(bundle, "transactions");
    await expect(verifyMoneyMoneyBundle(bundle)).rejects.toThrow(
      "Duplicate transactions source_id",
    );
  });

  it("rejects dangling account/category references and category cycles", async () => {
    const missingAccount = structuredClone(fixture("synthetic-en-US"));
    missingAccount.data.transactions[0]!.account_source_id = "missing";
    await updateSectionChecksum(missingAccount, "transactions");
    await expect(verifyMoneyMoneyBundle(missingAccount)).rejects.toThrow(
      "unknown account_source_id",
    );

    const missingCategory = structuredClone(fixture("synthetic-en-US"));
    missingCategory.data.transactions[0]!.category_source_id = "missing";
    await updateSectionChecksum(missingCategory, "transactions");
    await expect(verifyMoneyMoneyBundle(missingCategory)).rejects.toThrow(
      "unknown category_source_id",
    );

    const cycle = structuredClone(fixture("synthetic-de-DE"));
    cycle.data.categories[0]!.parent_source_id = cycle.data.categories[1]!.source_id;
    await updateSectionChecksum(cycle, "categories");
    await expect(verifyMoneyMoneyBundle(cycle)).rejects.toThrow(
      "Category hierarchy contains a cycle",
    );
  });

  it("rejects malformed versions, decimal values, and provider-managed identifiers", async () => {
    const wrongVersion = structuredClone(fixture("synthetic-en-US")) as unknown as {
      manifest: { version: number };
    };
    wrongVersion.manifest.version = 2;
    await expect(verifyMoneyMoneyBundle(wrongVersion)).rejects.toBeInstanceOf(
      MoneyMoneyBundleError,
    );

    const numberAmount = structuredClone(fixture("synthetic-en-US")) as unknown as {
      data: { transactions: Array<{ amount: number }> };
    };
    numberAmount.data.transactions[0]!.amount = 1.2;
    await expect(verifyMoneyMoneyBundle(numberAmount)).rejects.toThrow(
      "Bundle does not match contract version 1",
    );

    const malformedDate = structuredClone(fixture("synthetic-en-US"));
    malformedDate.data.transactions[0]!.booking_at = "01/15/2026";
    await expect(verifyMoneyMoneyBundle(malformedDate)).rejects.toThrow(
      "Bundle does not match contract version 1",
    );

    const malformedCurrency = structuredClone(fixture("synthetic-en-US"));
    malformedCurrency.data.transactions[0]!.currency = "usd";
    await expect(verifyMoneyMoneyBundle(malformedCurrency)).rejects.toThrow(
      "Bundle does not match contract version 1",
    );

    const invalidDerivedId = structuredClone(fixture("synthetic-en-US"));
    invalidDerivedId.data.accounts[0]!.source_id = "not-a-sha256";
    invalidDerivedId.data.transactions[0]!.account_source_id = "not-a-sha256";
    await expect(verifyMoneyMoneyBundle(invalidDerivedId)).rejects.toThrow(
      "Bundle does not match contract version 1",
    );

    const inconsistentMapping = structuredClone(fixture("synthetic-en-US"));
    inconsistentMapping.data.accounts[0]!.proposed_mapping = {
      type: "asset",
      subtype: "loan",
      review_required: false,
    };
    await expect(verifyMoneyMoneyBundle(inconsistentMapping)).rejects.toThrow(
      "Bundle does not match contract version 1",
    );

    const providerId = structuredClone(fixture("synthetic-en-US")) as unknown as {
      data: {
        accounts: Array<Record<string, unknown>>;
        transactions: Array<Record<string, unknown>>;
      };
    };
    providerId.data.accounts[0]!.provider_account_id = "must-not-enter-contract";
    providerId.data.accounts[0]!.institution_connection_id = 123;
    providerId.data.transactions[0]!.provider_transaction_id = "must-not-enter-contract";
    await expect(verifyMoneyMoneyBundle(providerId)).rejects.toThrow(
      "Bundle does not match contract version 1",
    );
  });

  it("rejects a portfolio position whose account source ID is unknown", async () => {
    const bundle = structuredClone(fixture("synthetic-de-DE"));
    bundle.data.portfolio[0]!.account_source_id = "missing";
    await updateSectionChecksum(bundle, "portfolio");
    await expect(verifyMoneyMoneyBundle(bundle)).rejects.toThrow(
      "Portfolio position references an unknown account_source_id",
    );
  });

  it("preserves pending state and unknown account mappings for later review", async () => {
    const bundle = await verifyMoneyMoneyBundle(fixture("synthetic-de-DE"));
    expect(bundle.data.transactions[0]).toMatchObject({ booked: false, value_at: null });
    expect(bundle.data.accounts[0]?.proposed_mapping.review_required).toBe(true);
  });
});
