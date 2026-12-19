import { randomUUID } from "node:crypto";
import { call } from "@orpc/server";
import { and, eq, inArray, isNull, like, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Session } from "~/server/auth/auth";
import { db } from "~/server/db/client";
import { auditLogTable } from "~/server/db/schema/audit";
import { users } from "~/server/db/schema/auth";
import { contractsTable } from "~/server/db/schema/contracts";
import { familienMitgliederTable, familienTable } from "~/server/db/schema/familien";
import { sollStellungenTable } from "~/server/db/schema/fee-runs";
import { feeTypesTable } from "~/server/db/schema/fee-types";
import { membersTable } from "~/server/db/schema/members";
import {
  membershipApplicationFilesTable,
  membershipApplicationsTable,
} from "~/server/db/schema/membership-applications";
import { organizationSettingsTable as org } from "~/server/db/schema/organization-settings";
import { relationshipsTable } from "~/server/db/schema/relationships";
import { sepaMandatesTable } from "~/server/db/schema/sepa";
import type { AppContext } from "~/server/orpc/context";
import { appRouter } from "~/server/orpc/router";
import { buildFeeRunPreview } from "~/server/sepa/build-fee-run";
import { selectMandate } from "~/server/sepa/select-mandate";

// Only external file storage is mocked. Approval, audit, snapshots, contracts,
// mandates and all person/family relationships use the disposable real database.
vi.mock("~/server/s3/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/server/s3/client")>()),
  getObject: vi.fn(async () => Buffer.from("test document")),
  putObject: vi.fn(async () => undefined),
}));

const onTestDb = process.env.DATABASE_URL?.includes("svuwv_test") ?? false;
const marker = `PersonLink-${Date.now()}`;
const actorId = `${marker}-actor`;
const applications: string[] = [];
const families: string[] = [];
const iban = "DE89370400440532013000";
let counter = 0;
const context = () =>
  ({
    db: db(),
    headers: new Headers(),
    tenant: { key: "svu", databaseUrl: "" },
    session: {
      session: { id: "test", userId: actorId },
      user: { id: actorId, email: "person-link@test.local", role: "vorstand" },
    } as unknown as Session,
    requestId: "person-link-test",
  }) as AppContext;

async function member(vorname: string, suffix: string, kontakt = false) {
  const [max] = await db()
    .select({ n: sql<number>`coalesce(max(${membersTable.adrNr}), 0)::int` })
    .from(membersTable);
  const [row] = await db()
    .insert(membersTable)
    .values({
      adrNr: (max?.n ?? 0) + 1,
      vorname,
      nachname: `${marker}-${suffix}`,
      plz: "97508",
      geburtsdatum: new Date("1990-04-12"),
      status: "aktiv",
      strasse: "Bestehende Straße",
      memberNo: kontakt ? null : `M-${randomUUID()}`,
      kontaktNo: kontakt ? `K-${randomUUID()}` : null,
    })
    .returning();
  return row!;
}
async function application(suffix: string, kind: "familie" | "kind" = "familie") {
  const [app] = await db()
    .insert(membershipApplicationsTable)
    .values({
      antragsnummer: `${marker}-${++counter}`,
      source: "online",
      status: "dokument_hochgeladen",
      antragstyp: kind,
      mitgliedschaftTyp: kind,
      vorname: kind === "kind" ? "Klara" : "Paula",
      nachname: `${marker}-${suffix}`,
      geburtsdatum: new Date("1990-04-12"),
      plz: "97508",
      strasse: "Neue Straße",
      hausnummer: "7",
      ort: "Untereuerheim",
      ...(kind === "familie"
        ? {
            partnerVorname: "Peter",
            partnerNachname: `${marker}-${suffix}`,
            partnerGeburtsdatum: new Date("1990-04-12"),
            kinder: [
              {
                vorname: "Klara",
                nachname: `${marker}-${suffix}`,
                geburtsdatum: "2018-05-06",
                abteilungen: [],
              },
            ],
          }
        : {
            erziehungsberechtigterVorname: "Paula",
            erziehungsberechtigterNachname: `${marker}-${suffix}`,
          }),
      iban,
      ibanLast4: "3000",
      consentAt: new Date(),
      mandatsreferenz: `${marker}-mandate-${counter}`,
    })
    .returning();
  applications.push(app!.id);
  await db()
    .insert(membershipApplicationFilesTable)
    .values({
      applicationId: app!.id,
      kind: "signed_scan",
      s3Key: `test/${app!.id}.pdf`,
      filename: "signed.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1,
    });
  return app!;
}
async function approve(id: string, personLinks: { personKey: string; memberId: string }[]) {
  return call(appRouter.applications.approve, { id, personLinks }, { context: context() });
}
async function family(payerId: string, partnerId?: string) {
  const [row] = await db()
    .insert(familienTable)
    .values({ name: marker, zahlerMemberId: payerId })
    .returning();
  families.push(row!.id);
  await db()
    .insert(familienMitgliederTable)
    .values([
      { familieId: row!.id, memberId: payerId, rolle: "zahler" as const },
      ...(partnerId
        ? [{ familieId: row!.id, memberId: partnerId, rolle: "partner" as const }]
        : []),
    ]);
  return row!;
}

describe.skipIf(!onTestDb)("application links each person (integration)", () => {
  beforeAll(async () => {
    await db().insert(users).values({
      id: actorId,
      name: "Person linking",
      email: "person-link@test.local",
      emailVerified: true,
      role: "vorstand",
    });
  });
  afterAll(async () => {
    const rows = await db()
      .select({ id: membersTable.id })
      .from(membersTable)
      .where(like(membersTable.nachname, `${marker}%`));
    const ids = rows.map((row) => row.id);
    if (applications.length)
      await db()
        .delete(membershipApplicationsTable)
        .where(inArray(membershipApplicationsTable.id, applications));
    const related = ids.length
      ? await db()
          .select({ id: familienTable.id })
          .from(familienTable)
          .where(inArray(familienTable.zahlerMemberId, ids))
      : [];
    const familyIds = [...new Set([...families, ...related.map((row) => row.id)])];
    if (familyIds.length)
      await db().delete(familienTable).where(inArray(familienTable.id, familyIds));
    if (ids.length) await db().delete(membersTable).where(inArray(membersTable.id, ids));
    await db().delete(users).where(eq(users.id, actorId));
  });

  it("discovers payer, partner and children independently, links all without duplicates", async () => {
    const payer = await member("Paula", "all");
    const partner = await member("Peter", "all");
    const child = await member("Klara", "all");
    await db()
      .update(membersTable)
      .set({ geburtsdatum: new Date("2018-05-06") })
      .where(eq(membersTable.id, child.id));
    const app = await application("all");
    const groups = await call(
      appRouter.applications.duplicateCandidates,
      { applicationId: app.id },
      { context: context() },
    );
    expect(groups.people.map((p) => p.key)).toEqual(["primary", "partner", "child:0"]);
    for (const [key, id] of [
      ["primary", payer.id],
      ["partner", partner.id],
      ["child:0", child.id],
    ]) {
      expect(groups.people.find((p) => p.key === key)?.candidates.some((c) => c.id === id)).toBe(
        true,
      );
    }
    await approve(app.id, [
      { personKey: "primary", memberId: payer.id },
      { personKey: "partner", memberId: partner.id },
      { personKey: "child:0", memberId: child.id },
    ]);
    const rows = await db()
      .select()
      .from(membersTable)
      .where(eq(membersTable.nachname, app.nachname));
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.id === payer.id)).toMatchObject({
      strasse: "Bestehende Straße",
      hausnummer: "7",
      iban1Last4: "3000",
    });
    expect(rows.find((row) => row.id === partner.id)?.iban1).toBeNull();
    expect(rows.find((row) => row.id === child.id)?.iban1).toBeNull();
    const mandates = await db()
      .select()
      .from(sepaMandatesTable)
      .where(
        inArray(
          sepaMandatesTable.memberId,
          rows.map((row) => row.id),
        ),
      );
    expect(mandates.map((row) => row.memberId)).toEqual([payer.id]);
    const [approved] = await db()
      .select()
      .from(membershipApplicationsTable)
      .where(eq(membershipApplicationsTable.id, app.id));
    expect(approved?.mitgliedsnummer).toBe(
      [payer.memberNo, partner.memberNo, child.memberNo].join(", "),
    );
  });

  it("reuses exact family matches and replaces only unbilled successors on approval", async () => {
    const partner = await member("Peter", "transition");
    const child = await member("Klara", "transition");
    await db()
      .update(membersTable)
      .set({ geburtsdatum: new Date("2018-05-06") })
      .where(eq(membersTable.id, child.id));
    const app = await application("transition");
    await db()
      .update(membershipApplicationsTable)
      .set({ jahresbeitrag: "96", vorgeschlageneArt: 990101 })
      .where(eq(membershipApplicationsTable.id, app.id));
    const [previous] = await db().select().from(org).where(eq(org.id, 1));
    const year = new Date().getUTCFullYear();
    const effectiveFrom = `${year + 1}-01-01`;
    const schedule = {
      effectiveFrom,
      feeTypes: { familie: 990201, erwachsener: 990200, kind_eltern_mitglied: 990207 },
      staffel: {
        familie: "100",
        erwachsener: "60",
        kind: "30",
        kindElternMitglied: "15",
        jugendlich: "45",
        jugendlichElternMitglied: "30",
        jungerErwachsener: "45",
      },
      altersgrenzen: { kindMax: 14, jugendlichMax: 18, jungerErwachsenerMax: 27 },
    };
    try {
      await db()
        .insert(org)
        .values({
          id: 1,
          vereinsname: "Test",
          glaeubigerId: "TEST",
          vereinsIban: iban,
          vereinsIbanLast4: "3000",
          vereinsBic: "COBADEFFXXX",
          applicationFeeSchedule: schedule,
        })
        .onConflictDoUpdate({ target: org.id, set: { applicationFeeSchedule: schedule } });
      await db()
        .insert(feeTypesTable)
        .values([
          { art: 990101, bezeichnung: "Familie bisher", betrag1: "96" },
          { art: 990201, bezeichnung: "Familie", betrag1: "100" },
        ]);
      for (const row of [partner, child]) {
        const seriesId = randomUUID();
        const [old] = await db()
          .insert(contractsTable)
          .values({
            memberId: row.id,
            adrNr: row.adrNr,
            vertragNr: "1",
            art: 1,
            seriesId,
            vertragBegin: new Date(`${year}-01-01`),
            vertragEnde: new Date(effectiveFrom),
          })
          .returning();
        await db()
          .insert(contractsTable)
          .values({
            memberId: row.id,
            adrNr: row.adrNr,
            vertragNr: "2",
            art: row === partner ? 990200 : 990207,
            seriesId,
            vertragBegin: new Date(effectiveFrom),
          });
        await db()
          .insert(sollStellungenTable)
          .values({
            memberId: row.id,
            contractId: old!.id,
            billingYear: year,
            falligkeitsdatum: `${year}-01-01`,
            amount: "12",
            openAmount: "0",
            status: "eingezogen",
          });
      }
      const preview = await call(
        appRouter.applications.duplicateCandidates,
        { applicationId: app.id },
        { context: context() },
      );
      expect(preview.links.map((l) => l.memberId)).toEqual([partner.id, child.id]);
      expect(preview.transition?.count).toBe(2);
      await expect(approve(app.id, [])).rejects.toThrow("Beitragswechsel");
      const result = await call(
        appRouter.applications.approve,
        { id: app.id, transitionRevision: preview.transition!.revision },
        { context: context() },
      );
      const rows = await db()
        .select()
        .from(contractsTable)
        .where(inArray(contractsTable.memberId, [result.memberId, partner.id, child.id]));
      const memberIds = [result.memberId, partner.id, child.id];
      const current = await buildFeeRunPreview(db(), {
        billingYear: year,
        falligkeitsdatum: new Date(Date.UTC(year, 11, 30)),
        memberIds,
      });
      expect(current.candidates).toHaveLength(0);
      expect(current.invoices).toHaveLength(0);
      const next = await buildFeeRunPreview(db(), {
        billingYear: year + 1,
        falligkeitsdatum: new Date(Date.UTC(year + 1, 1, 1)),
        memberIds,
      });
      expect(next.invoices).toHaveLength(0);
      expect(next.candidates).toMatchObject([
        { memberId: result.memberId, art: 990201, zahlerMemberId: result.memberId },
      ]);
      expect(Number(next.candidates[0]?.amount)).toBe(100);
      expect(rows).toHaveLength(6);
      expect(rows.find((row) => row.art === 990101)).toMatchObject({
        firstBillingYear: year + 1,
        vertragEnde: new Date(effectiveFrom),
        betrag: "96.00000000",
      });
      expect(rows.filter((r) => !r.vertragEnde)).toMatchObject([
        { memberId: result.memberId, art: 990201, vertragBegin: new Date(effectiveFrom) },
      ]);
      expect(
        await db().select().from(membersTable).where(eq(membersTable.nachname, app.nachname)),
      ).toHaveLength(3);
    } finally {
      if (previous)
        await db()
          .update(org)
          .set({ applicationFeeSchedule: previous.applicationFeeSchedule })
          .where(eq(org.id, 1));
      else await db().delete(org).where(eq(org.id, 1));
      await db()
        .delete(feeTypesTable)
        .where(inArray(feeTypesTable.art, [990101, 990201]));
    }
  });

  it("resolves an untagged unique annual fee on a single application without manual input", async () => {
    const app = await application("single");
    await db()
      .update(membershipApplicationsTable)
      .set({
        antragstyp: "einzel",
        mitgliedschaftTyp: "erwachsener",
        jahresbeitrag: "54.17",
        partnerVorname: null,
        partnerNachname: null,
        kinder: [],
      })
      .where(eq(membershipApplicationsTable.id, app.id));
    await db()
      .insert(feeTypesTable)
      .values({ art: 990100, bezeichnung: "Erwachsene", betrag1: "54.17" });
    try {
      const result = await approve(app.id, []);
      const rows = await db()
        .select()
        .from(contractsTable)
        .where(eq(contractsTable.memberId, result.memberId));
      expect(rows).toMatchObject([{ art: 990100, betrag: "54.17000000" }]);
      await expect(approve(app.id, [])).rejects.toThrow("bereits genehmigt");
    } finally {
      await db().delete(feeTypesTable).where(eq(feeTypesTable.art, 990100));
    }
  });

  it("blocks ambiguous identities before creating any family records", async () => {
    await member("Peter", "ambiguous");
    await member("Peter", "ambiguous");
    const app = await application("ambiguous");
    await expect(approve(app.id, [])).rejects.toThrow("nicht eindeutig");
    expect(
      await db().select().from(membersTable).where(eq(membersTable.nachname, app.nachname)),
    ).toHaveLength(2);
  });

  it("links a partner even when the applicant and child are new", async () => {
    const partner = await member("Peter", "mixed");
    const app = await application("mixed");
    await approve(app.id, [{ personKey: "partner", memberId: partner.id }]);
    const rows = await db()
      .select()
      .from(membersTable)
      .where(eq(membersTable.nachname, app.nachname));
    expect(rows).toHaveLength(3);
    expect(rows.filter((row) => row.vorname === "Peter").map((row) => row.id)).toEqual([
      partner.id,
    ]);
  });

  it("reuses an existing family, mandate and contract and only adds missing children", async () => {
    const payer = await member("Paula", "reuse");
    const partner = await member("Peter", "reuse");
    const existingFamily = await family(payer.id, partner.id);
    const app = await application("reuse");
    await db()
      .insert(sepaMandatesTable)
      .values({ memberId: payer.id, adrNr: payer.adrNr, mandatsNr: "existing" });
    await db().insert(contractsTable).values({
      memberId: payer.id,
      adrNr: payer.adrNr,
      vertragNr: "1",
      art: 999,
      vertragBegin: new Date(),
      betrag: "96",
    });
    await approve(app.id, [
      { personKey: "primary", memberId: payer.id },
      { personKey: "partner", memberId: partner.id },
    ]);
    expect(
      await db().select().from(familienTable).where(eq(familienTable.zahlerMemberId, payer.id)),
    ).toHaveLength(1);
    expect(
      await db()
        .select()
        .from(familienMitgliederTable)
        .where(eq(familienMitgliederTable.familieId, existingFamily.id)),
    ).toHaveLength(3);
    expect(
      await db().select().from(sepaMandatesTable).where(eq(sepaMandatesTable.memberId, payer.id)),
    ).toHaveLength(1);
    expect(
      await db().select().from(contractsTable).where(eq(contractsTable.memberId, payer.id)),
    ).toHaveLength(1);
  });

  it("links an existing contact payer and child and reuses the representative relation", async () => {
    const payer = await member("Paula", "guardian", true);
    const child = await member("Klara", "guardian");
    await db().insert(relationshipsTable).values({
      fromMemberId: child.id,
      toMemberId: payer.id,
      fromAdrNr: child.adrNr,
      toAdrNr: payer.adrNr,
      istVertreter: true,
    });
    const app = await application("guardian", "kind");
    const groups = await call(
      appRouter.applications.duplicateCandidates,
      { applicationId: app.id },
      { context: context() },
    );
    expect(
      groups.people.find((p) => p.key === "guardian")?.candidates.some((c) => c.id === payer.id),
    ).toBe(true);
    await approve(app.id, [
      { personKey: "primary", memberId: child.id },
      { personKey: "guardian", memberId: payer.id },
    ]);
    expect(
      await db().select().from(membersTable).where(eq(membersTable.nachname, app.nachname)),
    ).toHaveLength(2);
    const [updatedPayer] = await db()
      .select()
      .from(membersTable)
      .where(eq(membersTable.id, payer.id));
    expect(updatedPayer).toMatchObject({
      kontaktNo: payer.kontaktNo,
      memberNo: null,
      iban1Last4: "3000",
    });
    const [updatedChild] = await db()
      .select()
      .from(membersTable)
      .where(eq(membersTable.id, child.id));
    expect(updatedChild?.iban1).toBeNull();
    expect(
      await db()
        .select()
        .from(relationshipsTable)
        .where(eq(relationshipsTable.fromMemberId, child.id)),
    ).toHaveLength(1);
    expect(
      await db().select().from(sepaMandatesTable).where(eq(sepaMandatesTable.memberId, payer.id)),
    ).toHaveLength(1);
  });

  it("promotes an existing partner contact without creating a second person", async () => {
    const partner = await member("Peter", "contact", true);
    const app = await application("contact");
    await approve(app.id, [{ personKey: "partner", memberId: partner.id }]);
    const [updated] = await db().select().from(membersTable).where(eq(membersTable.id, partner.id));
    expect(updated?.memberNo).toMatch(/^M-/);
    expect(updated?.kontaktNo).toBeNull();
    expect(
      await db().select().from(membersTable).where(eq(membersTable.nachname, app.nachname)),
    ).toHaveLength(3);
  });

  it.each(["familie", "kind"] as const)(
    "adopts a signed new bank account for a linked %s payer",
    async (kind) => {
      const payer = await member("Paula", `bank-change-${kind}`, kind === "kind");
      const oldIban = "DE12500105170648489890";
      await db()
        .update(membersTable)
        .set({ iban1: oldIban, iban1Last4: "9890", bic1: "OLDTEST", abwKontoInh: "Old holder" })
        .where(eq(membersTable.id, payer.id));
      await db()
        .insert(sepaMandatesTable)
        .values({
          memberId: payer.id,
          adrNr: payer.adrNr,
          mandatsNr: "previous",
          status: "Aktiv",
          ersteVerwendung: new Date("2025-01-01"),
        });
      if (kind === "familie")
        await db().insert(contractsTable).values({
          memberId: payer.id,
          adrNr: payer.adrNr,
          vertragNr: "1",
          art: 999,
          betrag: "96",
          isDirectDebit: true,
          abwKontoInh: "Old holder",
        });
      const app = await application(`bank-change-${kind}`, kind);
      await db()
        .update(membershipApplicationsTable)
        .set({ bic: "COBADEFFXXX", kontoinhaber: `Paula ${payer.nachname}` })
        .where(eq(membershipApplicationsTable.id, app.id));
      await approve(app.id, [
        { personKey: kind === "kind" ? "guardian" : "primary", memberId: payer.id },
      ]);
      const [updated] = await db().select().from(membersTable).where(eq(membersTable.id, payer.id));
      expect(updated).toMatchObject({
        iban1: iban,
        iban1Last4: "3000",
        bic1: "COBADEFFXXX",
        abwKontoInh: null,
        strasse: "Bestehende Straße",
      });
      const mandates = await db()
        .select()
        .from(sepaMandatesTable)
        .where(eq(sepaMandatesTable.memberId, payer.id));
      expect(mandates).toHaveLength(2);
      expect(mandates.find((mandate) => mandate.mandatsNr === "previous")).toMatchObject({
        status: "Ersetzt",
        ersteVerwendung: new Date("2025-01-01"),
        isDeleted: false,
      });
      expect(selectMandate(mandates)).toMatchObject({
        conflict: false,
        chosen: { mandatsNr: app.mandatsreferenz, unterschriftDatum: app.consentAt },
      });
      const audit = await db()
        .select()
        .from(auditLogTable)
        .where(eq(auditLogTable.entityId, payer.id));
      expect(JSON.stringify(audit)).not.toContain(oldIban);
      expect(JSON.stringify(audit)).not.toContain(iban);
      expect(audit.map((entry) => entry.changes)).toContainEqual(
        expect.objectContaining({ iban1: { before: "9890", after: "3000" } }),
      );
      if (kind === "familie") {
        const contracts = await db()
          .select()
          .from(contractsTable)
          .where(eq(contractsTable.memberId, payer.id));
        expect(contracts).toHaveLength(1);
        expect(contracts[0]).toMatchObject({ abwKontoInh: null, isDirectDebit: true });
        expect(Number(contracts[0]?.betrag)).toBe(96);
      } else {
        const [child] = await db()
          .select()
          .from(membersTable)
          .where(and(eq(membersTable.nachname, app.nachname), eq(membersTable.vorname, "Klara")));
        expect(child?.iban1).toBeNull();
      }
      await expect(approve(app.id, [])).rejects.toThrow("bereits genehmigt");
      expect(
        await db().select().from(sepaMandatesTable).where(eq(sepaMandatesTable.memberId, payer.id)),
      ).toHaveLength(2);
    },
  );

  it("updates submitted BIC and holder on the same account without duplicating its mandate", async () => {
    const payer = await member("Paula", "same-bank");
    await db()
      .update(membersTable)
      .set({ iban1: iban, iban1Last4: "3000", bic1: "OLDTEST", abwKontoInh: "Old holder" })
      .where(eq(membersTable.id, payer.id));
    await db()
      .insert(sepaMandatesTable)
      .values({ memberId: payer.id, adrNr: payer.adrNr, mandatsNr: "existing", status: "Aktiv" });
    const app = await application("same-bank");
    await db()
      .update(membershipApplicationsTable)
      .set({ bic: "COBADEFFXXX", kontoinhaber: "New holder" })
      .where(eq(membershipApplicationsTable.id, app.id));
    await approve(app.id, [{ personKey: "primary", memberId: payer.id }]);
    const [updated] = await db().select().from(membersTable).where(eq(membersTable.id, payer.id));
    expect(updated).toMatchObject({ bic1: "COBADEFFXXX", abwKontoInh: "New holder" });
    const mandates = await db()
      .select()
      .from(sepaMandatesTable)
      .where(eq(sepaMandatesTable.memberId, payer.id));
    expect(mandates).toHaveLength(1);
    expect(selectMandate(mandates).chosen?.mandatsNr).toBe("existing");
  });

  it("rejects assigning one member twice, nonexistent person keys and deleted records", async () => {
    const payer = await member("Paula", "invalid");
    const app = await application("invalid");
    await expect(
      approve(app.id, [
        { personKey: "primary", memberId: payer.id },
        { personKey: "partner", memberId: payer.id },
      ]),
    ).rejects.toThrow("nur einmal");
    await expect(approve(app.id, [{ personKey: "child:99", memberId: payer.id }])).rejects.toThrow(
      "nur einmal",
    );
    await db()
      .update(membersTable)
      .set({ deletedAt: new Date() })
      .where(eq(membersTable.id, payer.id));
    await expect(approve(app.id, [{ personKey: "partner", memberId: payer.id }])).rejects.toThrow(
      "nicht gefunden",
    );
    expect(
      await db().select().from(membersTable).where(eq(membersTable.nachname, app.nachname)),
    ).toHaveLength(1);
    const [unchanged] = await db()
      .select()
      .from(membershipApplicationsTable)
      .where(eq(membershipApplicationsTable.id, app.id));
    expect(unchanged?.status).toBe("dokument_hochgeladen");
  });

  it("rolls back approval when existing people belong to different families", async () => {
    const payer = await member("Paula", "conflict");
    const partner = await member("Peter", "conflict");
    const other = await member("Other", "conflict-other");
    await family(payer.id);
    await family(other.id, partner.id);
    const app = await application("conflict");
    await expect(
      approve(app.id, [
        { personKey: "primary", memberId: payer.id },
        { personKey: "partner", memberId: partner.id },
      ]),
    ).rejects.toThrow("unterschiedlichen Familien");
    expect(
      await db().select().from(membersTable).where(eq(membersTable.nachname, app.nachname)),
    ).toHaveLength(2);
    expect(
      await db().select().from(sepaMandatesTable).where(eq(sepaMandatesTable.memberId, payer.id)),
    ).toHaveLength(0);
    expect(
      await db()
        .select()
        .from(familienMitgliederTable)
        .where(
          and(
            eq(familienMitgliederTable.memberId, partner.id),
            isNull(familienMitgliederTable.bis),
          ),
        ),
    ).toHaveLength(1);
  });
});
