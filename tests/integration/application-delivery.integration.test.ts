import { call } from "@orpc/server";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { db } from "~/server/db/client";
import {
  membershipApplicationsTable as apps,
  membershipApplicationFilesTable as files,
  applicationOutbox as jobs,
} from "~/server/db/schema/membership-applications";
import { organizationSettingsTable as org } from "~/server/db/schema/organization-settings";
import { smtpConfigTable as smtp } from "~/server/db/schema/settings";
import { deliverApplications } from "~/server/mail/application-outbox";
import { appRouter } from "~/server/orpc/router";
import { putObject } from "~/server/s3/client";

const send = vi.hoisted(() => vi.fn());
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: send }) } }));
vi.mock("~/server/s3/client", async (original) => ({
  ...(await original<typeof import("~/server/s3/client")>()),
  getObject: vi.fn(async () => Buffer.from("pdf")),
  putObject: vi.fn(async () => undefined),
  deleteObject: vi.fn(async () => undefined),
}));
it.skipIf(!process.env.DATABASE_URL?.includes("svuwv_test"))(
  "commits once before mail, retries only a failed recipient and rolls back lost files",
  async () => {
    const handle = db();
    const [before] = await handle.select().from(org);
    const [config] = await handle.select().from(smtp);
    const settings = {
      vereinsname: "Demo",
      glaeubigerId: "TEST",
      vereinsIban: "DE89370400440532013000",
      vereinsIbanLast4: "3000",
      vereinsBic: "COBADEFFXXX",
      antragBenachrichtigungAktiv: true,
      antragVorstandEmail: "club@example.test",
      applicationFeeSchedule: null,
      beitragsstaffel: {
        familie: "96",
        kind: "24",
        kindElternMitglied: "12",
        jugendlich: "36",
        jugendlichElternMitglied: "24",
        jungerErwachsener: "42",
        erwachsener: "54",
      },
      tenantPolicy: { departmentPerPersonRequired: false } as never,
    };
    const input = {
      submissionId: crypto.randomUUID(),
      vorname: "Demo",
      nachname: "Versand",
      geburtsdatum: "1990-06-01",
      strasse: "Teststrasse",
      hausnummer: "1",
      plz: "97508",
      ort: "Testort",
      telefonOptOut: true,
      email: "delivery@example.test",
      abteilungen: [],
      iban: "DE89370400440532013000",
      bic: "COBADEFFXXX",
      datenschutzAccepted: true,
      satzungAccepted: true,
      expectedAnnualFee: "54",
    };
    const context = {
      db: handle,
      tenant: { key: "delivery", databaseUrl: "" },
      session: null,
      headers: new Headers({ "x-forwarded-for": `2001:db8::${crypto.randomUUID().slice(0, 4)}` }),
      requestId: crypto.randomUUID(),
    };
    const submit = (data = input) => call(appRouter.applications.submit, data, { context });
    const rows = () => handle.select().from(apps).where(eq(apps.email, input.email));
    try {
      await handle
        .insert(org)
        .values({ id: 1, ...settings })
        .onConflictDoUpdate({ target: org.id, set: settings });
      const transport = { host: "smtp.example.test", port: 465, fromAddress: "test@example.test" };
      await handle
        .insert(smtp)
        .values(transport)
        .onConflictDoUpdate({ target: smtp.id, set: transport });
      vi.mocked(putObject).mockRejectedValueOnce(new Error("offline"));
      await expect(submit()).rejects.toThrow("gespeichert");
      expect(await rows()).toHaveLength(0);
      const [a, b] = await Promise.all([submit(), submit()]);
      expect(a).toEqual(b);
      expect(await submit()).toEqual(a);
      await expect(submit({ ...input, nachname: "Andere" })).rejects.toThrow("bereits");
      const saved = await rows();
      expect(saved).toHaveLength(1);
      const id = saved[0]!.id;
      expect(await handle.select().from(files).where(eq(files.applicationId, id))).toHaveLength(1);
      expect(send).not.toHaveBeenCalled();
      let offline = true;
      send.mockImplementation(async ({ to }) => {
        if (offline && to === input.email)
          throw Object.assign(new Error("offline"), {
            code: "ETIMEDOUT",
            timeoutType: "CONNECT_TIMEOUT",
          });
        return { messageId: "<test@example.test>" };
      });
      const states = async () =>
        (await handle.select().from(jobs).where(eq(jobs.applicationId, id)))
          .map((j) => j.state)
          .sort();
      await Promise.all([deliverApplications(handle), deliverApplications(handle)]);
      expect(await states()).toEqual(["pending", "sent"]);
      offline = false;
      await handle
        .update(jobs)
        .set({ due: new Date(0) })
        .where(eq(jobs.applicationId, id));
      await deliverApplications(handle);
      expect(await states()).toEqual(["sent", "sent"]);
      expect(send).toHaveBeenCalledTimes(3);
      expect(
        send.mock.calls.filter(([mail]) => mail.to === settings.antragVorstandEmail),
      ).toHaveLength(1);
      await submit({ ...input, submissionId: crypto.randomUUID() });
      expect(await rows()).toHaveLength(2);
      send.mockRejectedValue(
        Object.assign(new Error("unknown"), { code: "ETIMEDOUT", timeoutType: "SOCKET_TIMEOUT" }),
      );
      await deliverApplications(handle);
      expect(await handle.select().from(jobs).where(eq(jobs.state, "pending"))).toHaveLength(0);
    } finally {
      await handle.delete(apps).where(eq(apps.email, input.email));
      if (before) await handle.update(org).set(before).where(eq(org.id, 1));
      else await handle.delete(org).where(eq(org.id, 1));
      if (config) await handle.update(smtp).set(config).where(eq(smtp.id, 1));
      else await handle.delete(smtp).where(eq(smtp.id, 1));
    }
  },
);
