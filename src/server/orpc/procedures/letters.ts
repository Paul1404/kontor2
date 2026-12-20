import { ORPCError } from "@orpc/server";
import { and, desc, eq, gt, isNull, lte, or } from "drizzle-orm";
import * as v from "valibot";
import { berlinDay, formatDate } from "~/lib/format";
import { manualLetterOptionsSchema } from "~/lib/manual-letter";
import { memberHasNumber, memberNotDeleted } from "~/server/db/member-filters";
import { abteilungenTable, memberAbteilungenTable } from "~/server/db/schema/abteilungen";
import { attachmentsTable } from "~/server/db/schema/attachments";
import { cancellationLettersTable } from "~/server/db/schema/cancellations";
import { emailLogTable } from "~/server/db/schema/email-log";
import { membersTable } from "~/server/db/schema/members";
import { organizationSettingsTable as org } from "~/server/db/schema/organization-settings";
import { memberRef } from "~/server/domain/member";
import { EMAIL_KIND } from "~/server/mail/email-log";
import { paragraphsFromText } from "~/server/mail/layout";
import { hasPostalAddress, notifyByPost, recipientLinesFor } from "~/server/mail/notify-by-post";
import { authedProc, vorstandProc } from "~/server/orpc/base";
import { renderPdfBase64 } from "~/server/pdf/renderer";
import { MemberReviewDocument, reviewContact } from "~/server/pdf/templates/member-review";
import { presignDownload } from "~/server/s3/client";

/**
 * A stored file is named for the filesystem, not for a reader. On a letter the
 * Anlagenvermerk should say what the document is, so the kind leads and the
 * file name only follows when it adds something.
 */
function attachmentLabel(kind: string, filename: string): string {
  if (kind === "cancellation_notice") return "Ihre Austrittserklärung";
  if (kind === "bank_details_change") return "Nachweis zur Bankverbindung";
  return (
    filename
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[_-]+/g, " ")
      .trim() || filename
  );
}

const Subject = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120));
const Body = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(20_000));

export const lettersRouter = {
  review: vorstandProc
    .input(v.strictObject({ memberId: v.pipe(v.string(), v.uuid()) }))
    .handler(async ({ context, input }) => {
      const m = membersTable;
      const [member] = await context.db
        .select({
          vorname: m.vorname,
          nachname: m.nachname,
          firma1: m.firma1,
          strasse: m.strasse,
          hausnummer: m.hausnummer,
          adresszusatz: m.adresszusatz,
          plz: m.plz,
          ort: m.ort,
          land: m.land,
          email: m.email,
          telefon1: m.telefon1,
          telefon2: m.telefon2,
          iban1Last4: m.iban1Last4,
        })
        .from(m)
        .where(
          and(
            eq(m.id, input.memberId),
            memberNotDeleted(),
            memberHasNumber(),
            isNull(m.verstorbenAm),
          ),
        )
        .limit(1);
      if (!member) throw new ORPCError("NOT_FOUND", { message: "Mitglied nicht gefunden." });
      const [club] = await context.db
        .select({
          vereinsname: org.vereinsname,
          logo: org.logo,
          anschriftStrasse: org.anschriftStrasse,
          anschriftPlz: org.anschriftPlz,
          anschriftOrt: org.anschriftOrt,
          anschriftLand: org.anschriftLand,
          mitgliedschaftEmail: org.mitgliedschaftEmail,
          kontaktEmail: org.kontaktEmail,
        })
        .from(org)
        .limit(1);
      const contact = club && reviewContact(club);
      if (!club || (!contact?.postal && !contact?.email))
        throw new ORPCError("PRECONDITION_FAILED", {
          message:
            "Bitte in den Vereinsdaten eine vollständige Postanschrift oder eine E-Mail-Adresse hinterlegen.",
        });
      const asOf = berlinDay();
      const a = abteilungenTable;
      const ma = memberAbteilungenTable;
      const departments = await context.db
        .selectDistinct({ name: a.name })
        .from(ma)
        .innerJoin(a, eq(a.id, ma.abteilungId))
        .where(
          and(
            eq(ma.memberId, input.memberId),
            eq(a.inaktiv, false),
            lte(ma.eintrittsdatum, asOf),
            or(isNull(ma.austrittsdatum), gt(ma.austrittsdatum, asOf)),
          ),
        )
        .orderBy(a.name);
      const { base64 } = await renderPdfBase64(
        MemberReviewDocument({
          member,
          club,
          tenantKey: context.tenant.key,
          asOf,
          departments: departments.map(({ name }) => name),
        }),
      );
      return { filename: "Pruefbogen-Mitgliedsdaten.pdf", base64 };
    }),
  /**
   * Write one free-text letter to a member. The Serienbrief covers a whole
   * segment; this is the everyday case it never fitted, a single letter to a
   * single person, and it reuses the same DIN 5008 layout rather than leaving
   * the Vorstand to rebuild letterhead and address field in a word processor.
   *
   * Blank lines separate paragraphs, matching the Rundschreiben editor. The
   * text is placed as text, never interpreted as markup.
   */
  create: vorstandProc
    .input(
      v.object({
        memberId: v.pipe(v.string(), v.uuid()),
        subject: Subject,
        ...manualLetterOptionsSchema.entries,
        body: Body,
        /**
         * Documents to enclose. Named on the letter as an Anlagenvermerk; the
         * files themselves are printed separately and go in the same envelope.
         */
        enclosures: v.optional(
          v.array(
            v.object({
              source: v.picklist(["cancellation_letter", "attachment"]),
              id: v.pipe(v.string(), v.minLength(1)),
              /** Wording for the Anlagenvermerk; a readable default is derived. */
              label: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(120))), null),
            }),
          ),
          [],
        ),
        /** Omit the sign-off when the text already carries one. */
        closing: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(60))), undefined),
        /** Salutation line; empty means the text starts on its own. */
        greeting: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(120))), null),
      }),
    )
    .handler(async ({ context, input }) => {
      const [member] = await context.db
        .select()
        .from(membersTable)
        .where(and(eq(membersTable.id, input.memberId), memberNotDeleted()))
        .limit(1);
      if (!member) throw new ORPCError("NOT_FOUND", { message: "Mitglied nicht gefunden." });
      if (!hasPostalAddress(member)) {
        throw new ORPCError("PRECONDITION_FAILED", {
          message:
            "Für dieses Mitglied ist keine vollständige Anschrift hinterlegt. Bitte zuerst Straße, PLZ und Ort ergänzen.",
        });
      }

      const blocks = paragraphsFromText(input.body);
      if (blocks.length === 0) {
        throw new ORPCError("VALIDATION_FAILED", { message: "Der Brieftext ist leer." });
      }

      // Resolve the enclosure names here rather than trusting labels from the
      // request, and refuse anything that belongs to a different member.
      const enclosures: { source: string; id: string; label: string }[] = [];
      for (const entry of input.enclosures) {
        if (entry.source === "cancellation_letter") {
          const [row] = await context.db
            .select({
              docRef: cancellationLettersTable.docRef,
              memberId: cancellationLettersTable.memberId,
              austrittDatum: cancellationLettersTable.austrittDatum,
            })
            .from(cancellationLettersTable)
            .where(eq(cancellationLettersTable.id, entry.id))
            .limit(1);
          if (!row || row.memberId !== member.id) {
            throw new ORPCError("NOT_FOUND", { message: "Anlage nicht gefunden." });
          }
          enclosures.push({
            ...entry,
            label:
              entry.label || `Austrittsbestätigung, Austritt zum ${formatDate(row.austrittDatum)}`,
          });
          continue;
        }
        const [row] = await context.db
          .select({
            filename: attachmentsTable.filename,
            kind: attachmentsTable.kind,
            memberId: attachmentsTable.memberId,
          })
          .from(attachmentsTable)
          .where(eq(attachmentsTable.id, entry.id))
          .limit(1);
        if (!row || row.memberId !== member.id) {
          throw new ORPCError("NOT_FOUND", { message: "Anlage nicht gefunden." });
        }
        enclosures.push({
          ...entry,
          label: entry.label || attachmentLabel(row.kind, row.filename),
        });
      }

      const letter = await notifyByPost(context.db, {
        kind: EMAIL_KIND.letter,
        recipient: {
          memberId: member.id,
          recipientLines: recipientLinesFor(member),
          reference: memberRef(member),
        },
        subject: input.subject,
        greeting: input.greeting || null,
        blocks,
        closing: input.closing,
        letterOptions: v.parse(manualLetterOptionsSchema, input),
        // The protocol stores what was written, so the letter stays readable
        // years later without keeping the PDF around.
        bodyText: [input.greeting, "", input.body].filter(Boolean).join("\n"),
        enclosures: enclosures.map((entry) => entry.label),
        actorEmail: context.session!.user.email,
        requestId: context.requestId ?? null,
      });
      return { ...letter, enclosures };
    }),

  /** Presigned link to a stored letter, for reading it again or reprinting. */
  download: authedProc
    .input(v.object({ id: v.pipe(v.string(), v.uuid()) }))
    .handler(async ({ context, input }) => {
      const [row] = await context.db
        .select({
          s3Key: emailLogTable.documentS3Key,
          filename: emailLogTable.documentFilename,
        })
        .from(emailLogTable)
        .where(eq(emailLogTable.id, input.id))
        .limit(1);
      if (!row?.s3Key) {
        throw new ORPCError("NOT_FOUND", {
          message:
            "Für diesen Eintrag ist kein Dokument hinterlegt. Briefe vor dieser Version wurden nur heruntergeladen.",
        });
      }
      const url = await presignDownload({
        key: row.s3Key,
        filename: row.filename ?? "Brief.pdf",
        expiresSeconds: 300,
      });
      return { url, filename: row.filename ?? "Brief.pdf" };
    }),

  /** Letters written to this member, newest first. */
  listForMember: authedProc
    .input(v.object({ memberId: v.pipe(v.string(), v.uuid()) }))
    .handler(async ({ context, input }) =>
      context.db
        .select({
          id: emailLogTable.id,
          subject: emailLogTable.subject,
          docRef: emailLogTable.detail,
          createdAt: emailLogTable.createdAt,
          actorEmail: emailLogTable.actorEmail,
          attachmentNames: emailLogTable.attachmentNames,
          hasDocument: emailLogTable.documentS3Key,
        })
        .from(emailLogTable)
        .where(
          and(
            eq(emailLogTable.entityType, "member"),
            eq(emailLogTable.entityId, input.memberId),
            eq(emailLogTable.kind, EMAIL_KIND.letter),
          ),
        )
        .orderBy(desc(emailLogTable.createdAt))
        .limit(20),
    ),
};
