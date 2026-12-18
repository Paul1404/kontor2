import { ORPCError } from "@orpc/server";
import { and, between, eq, gt, min, ne } from "drizzle-orm";
import { applicationFeeDay } from "~/lib/application-fee-schedule";
import type { DB } from "~/server/db/client";
import { memberNotDeleted } from "~/server/db/member-filters";
import { contractsTable as contracts } from "~/server/db/schema/contracts";
import { sollStellungenTable as postings } from "~/server/db/schema/fee-runs";
import { membersTable } from "~/server/db/schema/members";
import { hasAnnualCollection } from "~/server/domain/application/admission";
import { amountStrToCents, buildFeeOutlookPreview } from "~/server/sepa/build-fee-run";

const cents = (amount: string) => Number(amountStrToCents(amount));

export async function feeOutlook(
  db: DB,
  current = Number(
    new Intl.DateTimeFormat("de-DE", { year: "numeric", timeZone: "Europe/Berlin" }).format(
      new Date(),
    ),
  ),
) {
  return db.transaction(
    async (tx) => {
      const collected = await hasAnnualCollection(tx, current, applicationFeeDay(new Date()));
      const booked = await tx
        .select({
          year: postings.billingYear,
          status: postings.status,
          amount: postings.amount,
          paid: postings.paidAmount,
          open: postings.openAmount,
          contractId: contracts.id,
          art: contracts.art,
          artName: contracts.artName,
        })
        .from(postings)
        .innerJoin(contracts, eq(contracts.id, postings.contractId))
        .innerJoin(membersTable, eq(membersTable.id, postings.memberId))
        .where(
          and(
            memberNotDeleted(),
            ne(postings.status, "cancelled"),
            between(postings.billingYear, current - 8, current + 1),
          ),
        );
      const series = new Map(
        (await tx.select({ id: contracts.id, series: contracts.seriesId }).from(contracts)).map(
          (c) => [c.id, c.series ?? c.id],
        ),
      );
      // Invoice runs have no fee_run_item proving which portion was an admission fee.
      // Keep that uncertainty separate from fees already projected in the first year.
      const firstBill = new Map(
        (
          await tx
            .select({ id: postings.contractId, year: min(postings.billingYear) })
            .from(postings)
            .innerJoin(contracts, eq(contracts.id, postings.contractId))
            .where(and(ne(postings.status, "cancelled"), gt(contracts.aufnahmegeb, "0")))
            .groupBy(postings.contractId)
        ).map((row) => [row.id, row.year]),
      );
      const enrollment = new Set<string>();
      const years = [];
      let previous = new Map<string, { id: string; amount: number }>();
      for (let year = current - 8; year <= current + 1; year++) {
        const settled = year < current || (year === current && collected);
        const groups = new Map<
          number,
          { art: number; name: string; count: number; total: number }
        >();
        const lines = new Map<string, { id: string; amount: number }>();
        function add(
          row: { art: number; artName: string | null; contractId: string },
          amount: number,
        ) {
          const group = groups.get(row.art) ?? {
            art: row.art,
            name: row.artName?.trim() || `Art ${row.art}`,
            count: 0,
            total: 0,
          };
          group.count++;
          group.total += amount;
          groups.set(row.art, group);
          const key = series.get(row.contractId) ?? row.contractId;
          // Imported postings may span multiple contracts in the same series.
          lines.set(key, { id: row.contractId, amount: amount + (lines.get(key)?.amount ?? 0) });
        }
        let billed = 0,
          open = 0,
          paid = 0,
          submitted = 0,
          pending = 0,
          returned = 0,
          planned = 0,
          unresolvedCount = 0,
          unresolvedAmount = 0,
          uncertainFees = 0,
          excluded = 0,
          conflicts = 0,
          otherPayer = 0;
        let warning: string | null = null;
        for (const p of booked.filter((p) => p.year === year)) {
          const amount = cents(p.amount);
          add(p, amount);
          billed += amount;
          if (p.status === "pending") pending += amount;
          else {
            const paidCents = cents(p.paid);
            paid += paidCents;
            if (p.status === "eingezogen") submitted += paidCents;
            open += cents(p.open);
            if (p.status === "returned") returned += cents(p.open);
          }
        }
        if (year >= current) {
          try {
            const preview = await buildFeeOutlookPreview(tx, {
              billingYear: year,
              falligkeitsdatum: new Date(Date.UTC(year, 11, 31)),
            });
            conflicts = preview.conflicts.length;
            excluded = preview.excluded.filter(
              (e) => !lines.has(series.get(e.contractId) ?? e.contractId),
            ).length;
            for (const item of [
              ...preview.candidates,
              ...preview.invoices,
              ...preview.unresolved,
            ]) {
              // Simulate the first collection once across both years without writing a run.
              let amount = cents(item.amount);
              if (item.includesAufnahmegebuhr) {
                const first = firstBill.get(item.contractId);
                if (first != null && first < year) {
                  uncertainFees += cents(item.aufnahmegeb);
                  amount -= cents(item.aufnahmegeb);
                } else if (enrollment.has(item.contractId)) {
                  amount -= cents(item.aufnahmegeb);
                } else if (!settled) enrollment.add(item.contractId);
              }
              if ("zahlerMemberId" in item) {
                if (item.zahlerMemberId !== item.memberId) otherPayer++;
                planned += amount;
              } else {
                unresolvedCount++;
                unresolvedAmount += amount;
              }
              if (!settled) add(item, amount);
            }
          } catch (error) {
            if (!(error instanceof ORPCError && error.code === "CONFLICT")) throw error;
            warning = error.message;
          }
        }
        let added = 0,
          removed = 0,
          switched = 0,
          changed = 0,
          switchCount = 0;
        for (const [key, line] of lines) {
          const before = previous.get(key);
          if (!before) added += line.amount;
          else if (before.id !== line.id) {
            switched += line.amount - before.amount;
            switchCount++;
          } else changed += line.amount - before.amount;
        }
        for (const [key, line] of previous) if (!lines.has(key)) removed -= line.amount;
        years.push({
          year,
          billed,
          open,
          paid,
          submitted,
          pending,
          returned,
          planned,
          uncertainFees,
          unresolvedCount,
          unresolvedAmount,
          settled,
          total: settled ? billed : billed + planned + unresolvedAmount,
          excluded,
          conflicts,
          otherPayer,
          warning,
          added,
          removed,
          switched,
          switchCount,
          changed,
          groups: [...groups.values()].sort((a, b) => b.total - a.total),
        });
        previous = lines;
      }
      return { current, years };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
