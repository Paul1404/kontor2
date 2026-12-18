import { and, eq, gt, lte } from "drizzle-orm";
import { type ApplicationFeeSchedule, applicationFeeDay } from "~/lib/application-fee-schedule";
import type { DBOrTx } from "~/server/db/client";
import { feeRunsTable } from "~/server/db/schema/fee-runs";
import type { MembershipApplication } from "~/server/db/schema/membership-applications";
import { organizationSettingsTable } from "~/server/db/schema/organization-settings";
import { mitgliedschaftTypFor } from "./antragstyp";
import { resolveApplicationFee } from "./resolve-fee";

export async function nextAdmissionSchedule(db: DBOrTx, at = new Date()) {
  const [org] = await db
    .select({ schedule: organizationSettingsTable.applicationFeeSchedule })
    .from(organizationSettingsTable)
    .where(eq(organizationSettingsTable.id, 1));
  const schedule = org?.schedule;
  const today = applicationFeeDay(at);
  const year = Number(today.slice(0, 4));
  if (!schedule || schedule.effectiveFrom !== `${year + 1}-01-01`) return null;
  return (await hasAnnualCollection(db, year, today)) ? schedule : null;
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

export function feeReferenceDate(schedule: ApplicationFeeSchedule | null, at: Date) {
  return schedule ? new Date(schedule.effectiveFrom + "T00:00:00Z") : at;
}

export async function admissionQuote(db: DBOrTx, app: MembershipApplication) {
  const schedule = await nextAdmissionSchedule(db);
  if (!schedule) return null;
  const start = feeReferenceDate(schedule, new Date());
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
