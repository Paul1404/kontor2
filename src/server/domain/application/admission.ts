import { and, eq, gt, lte } from "drizzle-orm";
import { applicationFeeDay } from "~/lib/application-fee-schedule";
import type { DBOrTx } from "~/server/db/client";
import { feeRunsTable } from "~/server/db/schema/fee-runs";
import type { MembershipApplication } from "~/server/db/schema/membership-applications";
import { organizationSettingsTable } from "~/server/db/schema/organization-settings";
import { mitgliedschaftTypFor } from "./antragstyp";
import { resolveApplicationFee } from "./resolve-fee";

export async function deferredBillingYear(db: DBOrTx, at = new Date()) {
  const today = applicationFeeDay(at);
  const year = Number(today.slice(0, 4));
  return (await hasAnnualCollection(db, year, today)) ? year + 1 : null;
}

export async function hasAnnualCollection(db: DBOrTx, year: number, today: string) {
  const [run] = await db
    .select({ id: feeRunsTable.id })
    .from(feeRunsTable)
    .where(
      and(
        eq(feeRunsTable.billingYear, year),
        eq(feeRunsTable.kind, "regular"),
        eq(feeRunsTable.status, "submitted"),
        gt(feeRunsTable.itemCount, 0),
        lte(feeRunsTable.falligkeitsdatum, today),
      ),
    )
    .limit(1);
  return Boolean(run);
}

export async function admissionQuote(
  db: DBOrTx,
  app: Pick<MembershipApplication, "antragstyp" | "geburtsdatum" | "elternteilMitglied">,
  at = new Date(),
) {
  const year = await deferredBillingYear(db, at);
  if (!year) return null;
  const start = new Date(Date.UTC(year, 0, 1));
  const [org] = await db
    .select({ schedule: organizationSettingsTable.applicationFeeSchedule })
    .from(organizationSettingsTable)
    .where(eq(organizationSettingsTable.id, 1));
  const schedule = org?.schedule;
  if (!schedule || schedule.effectiveFrom !== start.toISOString().slice(0, 10))
    return { start, art: null, amount: null };
  const kategorie = mitgliedschaftTypFor(
    app.antragstyp,
    app.geburtsdatum,
    schedule.altersgrenzen,
    start,
  );
  const fee = await resolveApplicationFee(db, {
    ...schedule,
    scheduled: true,
    kategorie,
    elternteilMitglied: app.elternteilMitglied,
  });
  return { start, art: fee.art, amount: fee.betrag };
}
