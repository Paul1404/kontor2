import { timingSafeEqual } from "node:crypto";
import type { feeOutlook } from "./fee-outlook";

export function authorizedRevenueRequest(
  host: string | null,
  authorization: string | null,
  key: string | undefined,
) {
  if (host !== "svu.kontor2.com" || !key || key.length < 32 || !authorization) return false;
  const expected = Buffer.from(`Bearer ${key}`);
  const supplied = Buffer.from(authorization);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function revenueSnapshot({ years, current }: Awaited<ReturnType<typeof feeOutlook>>) {
  return {
    current,
    years: years
      .filter((y) => y.year >= current || y.groups.length > 0)
      .map((y) => ({
        year: y.year,
        billed: y.billed,
        // Rendant adds these disjoint amounts once, including during independent deployments.
        paid: y.paid - y.submitted,
        submitted: y.submitted,
        open: y.open,
        pending: y.pending,
        forecast: y.settled || y.warning ? null : y.total,
        estimated: y.settled || y.warning ? 0 : y.unresolvedAmount,
      })),
  };
}
