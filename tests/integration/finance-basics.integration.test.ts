import { call } from "@orpc/server";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Session } from "~/server/auth/auth";
import { db } from "~/server/db/client";
import { users } from "~/server/db/schema/auth";
import { contractsTable } from "~/server/db/schema/contracts";
import { familienMitgliederTable, familienTable } from "~/server/db/schema/familien";
import { feeRunsTable, sollStellungenTable } from "~/server/db/schema/fee-runs";
import { membersTable } from "~/server/db/schema/members";
import { organizationSettingsTable } from "~/server/db/schema/organization-settings";
import { relationshipsTable } from "~/server/db/schema/relationships";
import { feeOutlook } from "~/server/domain/fee-outlook";
import { revenueSnapshot } from "~/server/domain/rendant";
import type { AppContext } from "~/server/orpc/context";
import { appRouter } from "~/server/orpc/router";

const onTestDb = process.env.DATABASE_URL?.includes("svuwv_test") ?? false;
const MARKER = `FinanceBasics-${Date.now()}`;
const ACTOR_ID = `${MARKER}-actor`;
const YEAR = 2096;

function vorstandContext(): AppContext {
  const session = {
    session: { id: "test", userId: ACTOR_ID },
    user: { id: ACTOR_ID, email: "finance-basics@test.local", role: "vorstand" },
  } as unknown as Session;
  return {
    db: db(),
    session,
    headers: new Headers(),
    tenant: { key: "svu", databaseUrl: "" },
    requestId: "finance-basics-int-test",
  };
}

describe.skipIf(!onTestDb)("basic finance regressions (integration)", () => {
  let memberId = "";
  let invoiceContractId = "";
  let runId = "";

  beforeAll(async () => {
    await db()
      .insert(users)
      .values({
        id: ACTOR_ID,
        name: "Finance Basics Integration",
        email: "finance-basics@test.local",
        emailVerified: true,
        role: "vorstand",
      })
      .onConflictDoNothing();
    await db()
      .insert(organizationSettingsTable)
      .values({
        id: 1,
        vereinsname: "Testverein",
        glaeubigerId: "DE98ZZZ09999999999",
        vereinsIban: "DE89370400440532013000",
        vereinsIbanLast4: "3000",
        vereinsBic: "COBADEFFXXX",
      })
      .onConflictDoNothing();

    const [maxRow] = await db()
      .select({ max: sql<number>`coalesce(max(${membersTable.adrNr}), 0)::int` })
      .from(membersTable);
    const adrNr = (maxRow?.max ?? 0) + 1;
    const [member] = await db()
      .insert(membersTable)
      .values({
        adrNr,
        nachname: MARKER,
        vorname: "Rechnung",
        memberNo: `${MARKER}-M`,
        status: "aktiv",
        geburtsdatum: new Date(`${YEAR - 40}-05-10T00:00:00Z`),
        austritt: new Date(`${YEAR}-09-30T00:00:00Z`),
      })
      .returning({ id: membersTable.id });
    memberId = member?.id ?? "";
    const [contract] = await db()
      .insert(contractsTable)
      .values({
        memberId,
        adrNr,
        vertragNr: `${MARKER}-invoice`,
        art: 7001,
        artName: "Rechnung",
        betrag: "55",
        aufnahmegeb: "5",
        vertragBegin: new Date(`${YEAR}-01-01T00:00:00Z`),
        isDirectDebit: false,
      })
      .returning({ id: contractsTable.id });
    invoiceContractId = contract?.id ?? "";
  });

  afterAll(async () => {
    if (runId) await db().delete(feeRunsTable).where(eq(feeRunsTable.id, runId));
    if (memberId) await db().delete(membersTable).where(eq(membersTable.id, memberId));
    await db().delete(users).where(eq(users.id, ACTOR_ID));
  });

  it("defaults API-created contracts to Lastschrift", async () => {
    const created = await call(
      appRouter.contracts.create,
      {
        memberId,
        patch: { vertragNr: `${MARKER}-default`, art: 7002, betrag: "0" },
      },
      { context: vorstandContext() },
    );
    const [row] = await db()
      .select({ isDirectDebit: contractsTable.isDirectDebit })
      .from(contractsTable)
      .where(eq(contractsTable.id, created.id));
    expect(row?.isDirectDebit).toBe(true);
  });

  it("includes a member whose exit is after the requested birthday", async () => {
    const result = await call(
      appRouter.reports.geburtstage,
      { month: 5, year: YEAR },
      { context: vorstandContext() },
    );
    expect(result.rows.some((row) => row.id === memberId)).toBe(true);
  });

  it("restricts forecasts to the board", async () => {
    const context = vorstandContext();
    Object.assign(context.session!.user, { role: "readonly" });
    await expect(
      call(appRouter.dashboard.feeOutlook, undefined, { context }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("keeps potential catch-up invoices out of the annual baseline after collection", async () => {
    const [run] = await db()
      .insert(feeRunsTable)
      .values({
        billingYear: YEAR,
        kind: "regular",
        status: "submitted",
        itemCount: 1,
        falligkeitsdatum: "2020-01-01",
      })
      .returning();
    try {
      const result = await feeOutlook(db(), YEAR);
      expect(result.years.at(-2)).toMatchObject({
        settled: true,
        planned: 6000,
        total: 0,
        groups: [],
      });
      expect(result.years.at(-1)).toMatchObject({ settled: false, total: 6000, added: 6000 });
      const snapshot = revenueSnapshot(result);
      expect(snapshot.years.at(-2)).toEqual({
        year: YEAR,
        billed: 0,
        paid: 0,
        submitted: 0,
        open: 0,
        pending: 0,
        forecast: null,
        estimated: 0,
      });
      expect(snapshot.years.at(-1)?.forecast).toBe(6000);
    } finally {
      await db().delete(feeRunsTable).where(eq(feeRunsTable.id, run!.id));
    }
  });
  it("commits an invoice-only run, refuses a partial cancellation, then excludes the cancelled posting from finance reports", async () => {
    const preview = await call(
      appRouter.feeRuns.preview,
      { billingYear: YEAR, falligkeitsdatum: `${YEAR}-03-15` },
      { context: vorstandContext() },
    );
    expect(preview.candidates).toHaveLength(0);
    expect(preview.invoices.some((item) => item.contractId === invoiceContractId)).toBe(true);

    const outlook = async () => (await feeOutlook(db(), YEAR)).years.at(-2);
    expect(await outlook()).toMatchObject({
      planned: Number(preview.totals.invoiceTotal) * 100,
      billed: 0,
      total: 6000,
    });
    const nextYear = async () => (await feeOutlook(db(), YEAR)).years.at(-1);
    expect(await nextYear()).toMatchObject({ planned: 5500, uncertainFees: 0 });
    const committed = await call(
      appRouter.feeRuns.commit,
      {
        billingYear: YEAR,
        falligkeitsdatum: `${YEAR}-03-15`,
        expectedItemCount: preview.totals.count,
        expectedTotalAmount: preview.totals.grandTotal,
      },
      { context: vorstandContext() },
    );
    runId = committed.feeRunId;
    expect(committed.xmlFilename).toBeNull();
    expect(committed.invoiceCount).toBe(1);
    expect(await nextYear()).toMatchObject({ planned: 5500, uncertainFees: 500 });
    expect(await outlook()).toMatchObject({ planned: 0, billed: 6000, total: 6000, open: 6000 });

    const [posting] = await db()
      .select({ id: sollStellungenTable.id })
      .from(sollStellungenTable)
      .where(
        and(
          eq(sollStellungenTable.contractId, invoiceContractId),
          eq(sollStellungenTable.billingYear, YEAR),
        ),
      );
    await db()
      .update(sollStellungenTable)
      .set({ paidAmount: "1", openAmount: "59" })
      .where(eq(sollStellungenTable.id, posting!.id));
    expect(await outlook()).toMatchObject({ paid: 100, open: 5900 });
    await expect(
      call(appRouter.feeRuns.cancel, { id: runId }, { context: vorstandContext() }),
    ).rejects.toThrow(/nicht vollständig storniert/);

    await db()
      .update(sollStellungenTable)
      .set({ paidAmount: "0", openAmount: "60" })
      .where(eq(sollStellungenTable.id, posting!.id));
    await call(appRouter.feeRuns.cancel, { id: runId }, { context: vorstandContext() });

    expect(await outlook()).toMatchObject({ planned: 6000, billed: 0, open: 0 });
    const report = await call(
      appRouter.reports.finanzbericht,
      { year: YEAR },
      { context: vorstandContext() },
    );
    expect(Number(report.totals.billed)).toBe(0);
    expect(Number(report.totals.open)).toBe(0);
    expect(report.totals.count).toBe(0);
  });

  it("estimates unresolved family contributions without authorizing collection or duplicating postings", async () => {
    const [m] = await db()
      .select({ adr: membersTable.adrNr })
      .from(membersTable)
      .where(eq(membersTable.id, memberId));
    const adr = m!.adr + 1;
    const [child] = await db()
      .insert(membersTable)
      .values({ adrNr: adr, memberNo: MARKER })
      .returning();
    const childId = child!.id;
    try {
      await db().insert(relationshipsTable).values({
        fromMemberId: childId,
        toMemberId: memberId,
        fromAdrNr: adr,
        toAdrNr: m!.adr,
        istVertreter: true,
      });
      const base = {
        memberId: childId,
        adrNr: adr,
        seriesId: crypto.randomUUID(),
        isDirectDebit: true,
      };
      const change = new Date(`${YEAR + 1}-01-01`);
      const [old] = await db()
        .insert(contractsTable)
        .values([
          { ...base, vertragNr: `${MARKER}-before`, art: 87001, betrag: "36", vertragEnde: change },
          { ...base, vertragNr: `${MARKER}-after`, art: 87002, betrag: "45", vertragBegin: change },
        ])
        .returning();
      await db()
        .insert(sollStellungenTable)
        .values({
          memberId: childId,
          contractId: old!.id,
          billingYear: YEAR,
          falligkeitsdatum: `${YEAR}-03-15`,
          status: "eingezogen",
          amount: "36",
          paidAmount: "36",
          openAmount: "0",
        });
      const { years } = await feeOutlook(db(), YEAR);
      expect(years.at(-2)).toMatchObject({
        warning: null,
        billed: 3600,
        submitted: 3600,
        unresolvedCount: 0,
        planned: 6000,
        total: 9600,
      });
      expect(years.at(-1)).toMatchObject({
        warning: null,
        billed: 0,
        unresolvedCount: 1,
        unresolvedAmount: 4500,
        planned: 5500,
        total: 10000,
        switched: 900,
      });
      expect(years.at(-1)?.groups).toContainEqual(
        expect.objectContaining({ art: 87002, count: 1, total: 4500 }),
      );
      await expect(
        call(
          appRouter.feeRuns.preview,
          { billingYear: YEAR + 1, falligkeitsdatum: `${YEAR + 1}-03-15` },
          { context: vorstandContext() },
        ),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("Familienzuordnung"),
      });
      await db()
        .update(membersTable)
        .set({ beitragsbefreit: true })
        .where(eq(membersTable.id, childId));
      expect((await feeOutlook(db(), YEAR)).years.at(-1)).toMatchObject({
        unresolvedCount: 0,
        total: 5500,
      });
    } finally {
      await db().delete(membersTable).where(eq(membersTable.id, childId));
    }
  });

  it("tracks a family tariff succession and distinguishes collection from returns", async () => {
    const [member] = await db()
      .select({ adr: membersTable.adrNr })
      .from(membersTable)
      .where(eq(membersTable.id, memberId));
    const [payer] = await db()
      .insert(membersTable)
      .values({ adrNr: member!.adr + 1, memberNo: MARKER })
      .returning();
    const [family] = await db()
      .insert(familienTable)
      .values({ name: MARKER, zahlerMemberId: payer!.id })
      .returning();
    try {
      await db()
        .insert(familienMitgliederTable)
        .values([
          { familieId: family!.id, memberId: payer!.id, rolle: "zahler" },
          { familieId: family!.id, memberId, rolle: "kind" },
        ]);
      const change = new Date("2027-01-01");
      const base = {
        memberId,
        adrNr: member!.adr,
        seriesId: crypto.randomUUID(),
        isDirectDebit: false,
        zahlerMemberId: payer!.id,
      };
      const [old] = await db()
        .insert(contractsTable)
        .values([
          {
            ...base,
            vertragNr: MARKER + "-old",
            art: 81001,
            betrag: "60.25",
            vertragBegin: new Date("2026-01-01"),
            vertragEnde: change,
          },
          {
            ...base,
            vertragNr: MARKER + "-new",
            art: 81002,
            betrag: "72.50",
            vertragBegin: change,
          },
        ])
        .returning();
      const outlook = async () => (await feeOutlook(db(), 2026)).years.at(-1);
      expect(await outlook()).toMatchObject({
        switchCount: 1,
        switched: 1225,
        otherPayer: 1,
        planned: 7250,
      });
      const [posting] = await db()
        .insert(sollStellungenTable)
        .values({
          contractId: old!.id,
          memberId,
          billingYear: 2027,
          falligkeitsdatum: "2027-01-02",
          amount: "60.25",
          paidAmount: "60.25",
          openAmount: "0",
          status: "eingezogen",
        })
        .returning();
      expect(await outlook()).toMatchObject({
        billed: 6025,
        planned: 0,
        submitted: 6025,
        paid: 6025,
      });
      expect(revenueSnapshot(await feeOutlook(db(), 2026)).years.at(-1)).toMatchObject({
        paid: 0,
        submitted: 6025,
      });
      await db()
        .update(sollStellungenTable)
        .set({ status: "pending", paidAmount: "0", openAmount: "60.25" })
        .where(eq(sollStellungenTable.id, posting!.id));
      expect(await outlook()).toMatchObject({ pending: 6025, paid: 0, submitted: 0, open: 0 });
      await db()
        .update(sollStellungenTable)
        .set({ status: "returned", paidAmount: "0", openAmount: "60.25" })
        .where(eq(sollStellungenTable.id, posting!.id));
      expect(await outlook()).toMatchObject({
        billed: 6025,
        planned: 0,
        submitted: 0,
        returned: 6025,
        open: 6025,
        paid: 0,
      });
    } finally {
      await db().delete(familienTable).where(eq(familienTable.id, family!.id));
      await db().delete(membersTable).where(eq(membersTable.id, payer!.id));
    }
  });
});
