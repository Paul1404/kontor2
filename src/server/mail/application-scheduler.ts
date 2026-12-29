import { runWithTenantKeyring } from "~/server/crypto/tenant-crypto";
import { logger } from "~/server/lib/logger";
import { deliverApplications } from "~/server/mail/application-outbox";
import { tenantHandles } from "~/server/snapshots/scheduler";

let timer: ReturnType<typeof setInterval> | null = null;
let active: Promise<void> | null = null;
export function startApplicationScheduler() {
  if (timer || process.env.SNAPSHOT_CRON_DISABLED === "1") return;
  const run = () => {
    if (active) return;
    active = (async () => {
      for (const tenant of await tenantHandles())
        try {
          await runWithTenantKeyring(tenant.key, () => deliverApplications(tenant.handle));
        } catch {
          logger.error("application delivery failed", {
            tenant: tenant.key,
          });
        }
    })()
      .catch(() => logger.error("application scheduler failed"))
      .finally(() => {
        active = null;
      });
  };
  timer = setInterval(run, 15_000);
  timer.unref();
  run();
}
export async function stopApplicationScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
  await active;
}
