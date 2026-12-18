import { createFileRoute } from "@tanstack/react-router";
import { createServerOnlyFn } from "@tanstack/react-start";

const readRevenue = createServerOnlyFn(async ({ request }: { request: Request }) => {
  const { authorizedRevenueRequest, revenueSnapshot } = await import("~/server/domain/rendant");
  const { requestHost } = await import("~/server/tenants/request-host");
  const host = requestHost(request.headers);
  const headers = { "Cache-Control": "private, no-store" };
  if (
    !authorizedRevenueRequest(
      host,
      request.headers.get("authorization"),
      process.env.SVU_REVENUE_KEY,
    )
  )
    return new Response(null, { status: 401, headers });
  const { resolveTenantFromHost } = await import("~/server/tenants/resolve");
  const tenant = resolveTenantFromHost(host);
  if (tenant.key !== "svu") return new Response(null, { status: 403, headers });
  const { runWithTenantKeyring } = await import("~/server/crypto/tenant-crypto");
  const { dbForTenant } = await import("~/server/db/client");
  const { feeOutlook } = await import("~/server/domain/fee-outlook");
  const result = await runWithTenantKeyring(tenant.key, () =>
    feeOutlook(dbForTenant(tenant.databaseUrl)),
  );
  return Response.json(revenueSnapshot(result), { headers });
});
export const Route = createFileRoute("/api/rendant")({
  server: { handlers: { GET: readRevenue } },
});
