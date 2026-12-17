import { ORPCError } from "@orpc/server";
import { and, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { applicationFeeDay } from "~/lib/application-fee-schedule";
import { appendAudit } from "~/server/audit/log";
import type { DBOrTx } from "~/server/db/client";
import { contractsTable as contracts } from "~/server/db/schema/contracts";
import { sollStellungenTable as postings } from "~/server/db/schema/fee-runs";
import { feeTypesTable as fees } from "~/server/db/schema/fee-types";
import { membersTable as members } from "~/server/db/schema/members";
import type { MembershipApplication } from "~/server/db/schema/membership-applications";
import { organizationSettingsTable } from "~/server/db/schema/organization-settings";
import { antragsRolleFor } from "./fees";

type Person = {
  key: string;
  label: string;
  vorname?: string | null;
  nachname?: string | null;
  geburtsdatum?: Date | string | null;
};
type Link = { personKey: string; memberId: string };
const normalize = (value?: string | null) => value?.trim().toLowerCase() ?? "";
const day = (date: Date | string | null | undefined) =>
  date ? new Date(date).toISOString().slice(0, 10) : null;

export async function matchPeople(
  db: DBOrTx,
  people: Person[],
  explicit: Link[] = [],
  lock = false,
) {
  const links: Link[] = [];
  const unresolved: string[] = [];
  const seen = new Set<string>();
  for (const person of people) {
    const first = normalize(person.vorname);
    const last = normalize(person.nachname);
    const birth = day(person.geburtsdatum);
    const identity = JSON.stringify([first, last, birth]);
    if (seen.has(identity))
      throw new ORPCError("CONFLICT", { message: "Dieselbe Person steht mehrfach im Antrag." });
    seen.add(identity);
    const query = db
      .select({
        id: members.id,
        birth: members.geburtsdatum,
        exit: members.austritt,
        death: members.verstorbenAm,
      })
      .from(members)
      .where(
        and(
          isNull(members.deletedAt),
          sql`lower(trim(${members.vorname})) = ${first}`,
          sql`lower(trim(${members.nachname})) = ${last}`,
        ),
      );
    const rows = await (lock ? query.for("update") : query);
    const exact = rows.filter(
      (row) => birth && !birth.endsWith("-01-01") && day(row.birth) === birth,
    );
    const choice = explicit.find((link) => link.personKey === person.key);
    const row = choice
      ? rows.find((item) => item.id === choice.memberId)
      : exact.length === 1
        ? exact[0]
        : undefined;
    if (choice && !row)
      throw new ORPCError("CONFLICT", {
        message: `${person.label}: Passender Datensatz nicht gefunden. Bitte neu laden.`,
      });
    if (
      row &&
      (row.exit ||
        row.death ||
        (birth &&
          row.birth &&
          !birth.endsWith("-01-01") &&
          !day(row.birth)?.endsWith("-01-01") &&
          day(row.birth) !== birth))
    ) {
      unresolved.push(person.key);
    } else if (row) links.push({ personKey: person.key, memberId: row.id });
    else if (rows.length) unresolved.push(person.key);
  }
  return { links, unresolved };
}

export async function approvalTariff(db: DBOrTx, app: MembershipApplication) {
  if (app.vorgeschlageneArt != null || !app.jahresbeitrag) return app.vorgeschlageneArt;
  const role = antragsRolleFor(app.mitgliedschaftTyp, app.elternteilMitglied);
  const matches = await db
    .select({ art: fees.art, role: fees.antragsRolle })
    .from(fees)
    .where(
      and(
        eq(fees.betrag1, app.jahresbeitrag),
        or(isNull(fees.nichAktiv), ne(fees.nichAktiv, "J")),
        or(eq(fees.antragsRolle, role), isNull(fees.antragsRolle)),
      ),
    );
  const tagged = matches.find((item) => item.role === role);
  return tagged?.art ?? (matches.length === 1 ? matches[0]!.art : null);
}

// Only replace an unbilled, scheduled individual successor when this year's
// contribution has already been collected. Retain both rows for the history.
export async function familyTransition(
  db: DBOrTx,
  app: MembershipApplication,
  links: Link[],
  lock = false,
) {
  if (app.antragstyp !== "familie" || !links.length) return null;
  const ids = links.filter((link) => link.personKey !== "primary").map((link) => link.memberId);
  if (!ids.length) return null;
  const today = applicationFeeDay();
  const year = Number(today.slice(0, 4));
  const start = new Date(`${year + 1}-01-01T00:00:00Z`);
  const query = db
    .select()
    .from(contracts)
    .where(
      and(
        inArray(contracts.memberId, ids),
        or(isNull(contracts.vertragEnde), gt(contracts.vertragEnde, new Date())),
        or(isNull(contracts.gekuendZum), gt(contracts.gekuendZum, new Date())),
      ),
    )
    .orderBy(contracts.id);
  const rows = await (lock ? query.for("update") : query);
  if (!rows.length) return null;
  const [org] = await db
    .select({ schedule: organizationSettingsTable.applicationFeeSchedule })
    .from(organizationSettingsTable)
    .where(eq(organizationSettingsTable.id, 1));
  const schedule = org?.schedule;
  const art = schedule?.feeTypes?.familie;
  const conflict = () =>
    new ORPCError("CONFLICT", {
      message:
        "Bestehende Einzelverträge lassen sich nicht eindeutig auf den Familienbeitrag umstellen. Bitte Verträge prüfen.",
    });
  if (
    !schedule ||
    !art ||
    schedule.effectiveFrom !== day(start) ||
    links.some((l) => l.personKey === "primary")
  )
    throw conflict();
  const [fee] = await db.select().from(fees).where(eq(fees.art, art));
  if (
    !fee?.betrag1 ||
    fee.nichAktiv === "J" ||
    Number(fee.betrag1) !== Number(schedule.staffel.familie)
  )
    throw conflict();
  const bills = await db
    .select({ id: postings.contractId, year: postings.billingYear, status: postings.status })
    .from(postings)
    .where(
      and(
        inArray(
          postings.contractId,
          rows.map((r) => r.id),
        ),
        gt(postings.billingYear, year - 1),
        ne(postings.status, "cancelled"),
      ),
    );
  const successors = [];
  for (const id of new Set(rows.map((r) => r.memberId))) {
    const pair = rows.filter((r) => r.memberId === id);
    const old = pair.find((r) => r.vertragEnde?.getTime() === start.getTime());
    const next = pair.find((r) => r.vertragBegin?.getTime() === start.getTime() && !r.vertragEnde);
    if (
      pair.length !== 2 ||
      !old?.seriesId ||
      !next ||
      old.seriesId !== next.seriesId ||
      pair.some((r) => r.zahlerMemberId || r.gekuendZum) ||
      next.art === art ||
      !Object.values(schedule.feeTypes ?? {}).includes(next.art) ||
      !bills.some(
        (b) =>
          b.id === old.id && b.year === year && (b.status === "eingezogen" || b.status === "paid"),
      ) ||
      bills.some((b) => b.id === next.id || (b.id === old.id && b.year > year))
    )
      throw conflict();
    successors.push(next);
  }
  return { successors, start, art, amount: fee.betrag1 };
}

export async function endIndividualSuccessors(
  tx: DBOrTx,
  plan: NonNullable<Awaited<ReturnType<typeof familyTransition>>>,
  actor: { id: string; email: string },
) {
  for (const row of plan.successors) {
    await tx
      .update(contracts)
      .set({ vertragEnde: plan.start, updatedAt: new Date() })
      .where(eq(contracts.id, row.id));
    await appendAudit(tx, {
      entityType: "contract",
      entityId: row.id,
      action: "update",
      source: "ui",
      actorId: actor.id,
      actorEmail: actor.email,
      changes: {
        vertragEnde: { before: null, after: day(plan.start) },
        familienbeitrag: { before: null, after: plan.art },
      },
    });
  }
}
