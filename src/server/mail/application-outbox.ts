import { and, asc, eq, isNotNull, lt, lte, sql } from "drizzle-orm";
import type { DB } from "~/server/db/client";
import {
  applicationReceipts,
  membershipApplicationsTable as applications,
  applicationOutbox as jobs,
} from "~/server/db/schema/membership-applications";
import { logger } from "~/server/lib/logger";
import { getObject } from "~/server/s3/client";
import { recordEmail } from "./email-log";
import { sendApplicationMails } from "./send-application-mail";

type Payload = Omit<Parameters<typeof sendApplicationMails>[1], "pdf"> & {
  s3Key: string;
  filename: string;
};
const delays = [60, 300, 1800, 7200, 21600];

export async function deliverApplications(db: DB) {
  await db
    .update(applicationReceipts)
    .set({ statusUrl: null })
    .where(
      and(
        isNotNull(applicationReceipts.statusUrl),
        lt(applicationReceipts.createdAt, sql`now() - interval '30 days'`),
      ),
    );
  // A crash between SMTP acceptance and commit leaves an ambiguous delivery.
  const stale = await db
    .update(jobs)
    .set({ state: "unknown", payload: null })
    .where(and(eq(jobs.state, "sending"), lt(jobs.due, sql`now() - interval '10 minutes'`)))
    .returning({ id: jobs.id });
  if (stale.length) logger.warn("application.mail.unknown", { count: stale.length });
  for (let n = 0; n < 10; n++) {
    const job = await db.transaction(async (tx) => {
      const [next] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.state, "pending"), lte(jobs.due, sql`now()`)))
        .orderBy(asc(jobs.due))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!next) return;
      const [claimed] = await tx
        .update(jobs)
        .set({ state: "sending", due: sql`now()`, attempts: sql`${jobs.attempts}+1` })
        .where(eq(jobs.id, next.id))
        .returning();
      return claimed;
    });
    if (!job) return;
    const delay = delays[job.attempts - 1];
    let dispatching = false;
    try {
      const payload: Payload = JSON.parse(job.payload ?? "");
      const content = await getObject(payload.s3Key);
      dispatching = true;
      const result = await sendApplicationMails(db, {
        ...payload,
        audience: job.audience,
        pdf: { content, filename: payload.filename, contentType: "application/pdf" },
      });
      const sent = result.applicantSent || result.clubSent;
      const retry = !sent && result.retryable && delay !== undefined;
      await db.transaction(async (tx) => {
        await tx
          .update(jobs)
          .set(
            retry
              ? { state: "pending", due: new Date(Date.now() + delay * 1000) }
              : { state: sent ? "sent" : "failed", payload: null },
          )
          .where(eq(jobs.id, job.id));
        if (sent)
          await tx
            .update(applications)
            .set({ emailSent: true })
            .where(eq(applications.id, job.applicationId));
        await recordEmail(
          result.records.map((record) => ({
            ...record,
            entityType: "membership_application",
            entityId: job.applicationId,
          })),
          tx,
        );
      });
    } catch {
      const retry = !dispatching && delay !== undefined;
      await db
        .update(jobs)
        .set(
          retry
            ? { state: "pending", due: new Date(Date.now() + delay * 1000) }
            : { state: dispatching ? "unknown" : "failed", payload: null },
        )
        .where(and(eq(jobs.id, job.id), eq(jobs.state, "sending")));
      logger.warn("application.mail.worker_failed", { retry, dispatching });
    }
  }
}
