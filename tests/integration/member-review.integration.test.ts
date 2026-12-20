import { call } from "@orpc/server";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import type { Session } from "~/server/auth/auth";
import { type DB, db } from "~/server/db/client";
import { abteilungenTable, memberAbteilungenTable } from "~/server/db/schema/abteilungen";
import { membersTable } from "~/server/db/schema/members";
import { organizationSettingsTable } from "~/server/db/schema/organization-settings";
import type { AppContext } from "~/server/orpc/context";
import { lettersRouter } from "~/server/orpc/procedures/letters";
import * as template from "~/server/pdf/templates/member-review";

it.skipIf(!process.env.DATABASE_URL?.includes("svuwv_test"))(
  "restricts the review to one member, contact fields and IBAN suffix in the request database",
  async () => {
    const rollback = new Error("rollback fixture");
    const render = vi.spyOn(template, "MemberReviewDocument");
    try {
      await expect(
        db().transaction(async (tx) => {
          const [member, contact] = await tx
            .insert(membersTable)
            .values([
              {
                adrNr: 9800123,
                memberNo: "M-9800123",
                vorname: "Jana",
                nachname: "Muster",
                vertreterName: "Privat",
                iban1: "DE89370400440532013000",
                iban1Last4: "3000",
              },
              { adrNr: 9800124, vorname: "Anderer Kontakt" },
            ])
            .returning();
          if (!member || !contact) throw new Error("Missing fixtures");
          function download(memberId: string, role = "vorstand") {
            const context: AppContext = {
              db: tx as unknown as DB,
              session: {
                user: { id: "review", role },
                session: { id: "test" },
              } as unknown as Session,
              tenant: { key: "test", databaseUrl: "" },
              headers: new Headers(),
              requestId: "review",
            };
            return call(lettersRouter.review, { memberId }, { context });
          }
          await expect(download(member.id, "readonly")).rejects.toMatchObject({
            code: "FORBIDDEN",
          });
          await expect(download(contact.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
          await expect(download(crypto.randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });
          await tx.delete(organizationSettingsTable);
          await expect(download(member.id)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
          await tx.insert(organizationSettingsTable).values({
            id: 1,
            vereinsname: "Testverein",
            kontaktEmail: "verein@example.org",
            glaeubigerId: "test",
            vereinsIban: "test",
            vereinsIbanLast4: "0000",
            vereinsBic: "test",
          });
          vi.setSystemTime(new Date("2026-12-19T23:15:00Z"));
          const today = "2026-12-20";
          const yesterday = "2026-12-19";
          const tomorrow = "2026-12-21";
          const fixtures = [
            { name: "Turnen", start: today },
            { name: "Ballspiel", start: yesterday, end: tomorrow },
            { name: "Beendet", start: yesterday, end: today },
            { name: "Zukunft", start: tomorrow },
            { name: "Inaktiv", start: yesterday, inactive: true },
            { name: "Fremd", start: yesterday, memberId: contact.id },
          ];
          for (const fixture of fixtures) {
            const [group] = await tx
              .insert(abteilungenTable)
              .values({
                name: `Test ${fixture.name}`,
                slug: crypto.randomUUID(),
                inaktiv: fixture.inactive ?? false,
              })
              .returning({ id: abteilungenTable.id });
            if (!group) throw new Error("Missing department fixture");
            await tx.insert(memberAbteilungenTable).values({
              abteilungId: group.id,
              memberId: fixture.memberId ?? member.id,
              eintrittsdatum: fixture.start,
              austrittsdatum: fixture.end ?? null,
            });
          }
          const pdf = await download(member.id);
          expect(render.mock.calls[0]?.[0]).toMatchObject({
            asOf: "2026-12-20",
            departments: ["Test Ballspiel", "Test Turnen"],
          });
          expect(Buffer.from(pdf.base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
          expect(render).toHaveBeenCalledTimes(1);
          expect(render.mock.calls[0]?.[0].member).toEqual({
            vorname: "Jana",
            nachname: "Muster",
            firma1: null,
            adresszusatz: null,
            strasse: null,
            hausnummer: null,
            plz: null,
            ort: null,
            land: null,
            email: null,
            telefon1: null,
            telefon2: null,
            iban1Last4: "3000",
          });
          await tx
            .update(membersTable)
            .set({ deletedAt: new Date() })
            .where(eq(membersTable.id, member.id));
          await expect(download(member.id, "admin")).rejects.toMatchObject({ code: "NOT_FOUND" });
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      vi.useRealTimers();
      render.mockRestore();
    }
  },
);
