import { resolve } from "node:path";
import { Document, Text, View } from "@react-pdf/renderer";
import { formatLand } from "~/lib/country";
import { EMPTY_VALUE, formatDate } from "~/lib/format";
import type { membersTable } from "~/server/db/schema/members";
import type { organizationSettingsTable } from "~/server/db/schema/organization-settings";
import { LetterPage } from "~/server/pdf/letter-layout";
import { resolveClubLogo } from "~/server/pdf/logo";
import { pdfText } from "~/server/pdf/winansi";

type Member = Pick<
  typeof membersTable.$inferSelect,
  | "vorname"
  | "nachname"
  | "firma1"
  | "strasse"
  | "hausnummer"
  | "adresszusatz"
  | "plz"
  | "ort"
  | "land"
  | "email"
  | "telefon1"
  | "iban1Last4"
  | "telefon2"
>;
type Club = Pick<
  typeof organizationSettingsTable.$inferSelect,
  | "vereinsname"
  | "logo"
  | "anschriftStrasse"
  | "anschriftPlz"
  | "anschriftOrt"
  | "anschriftLand"
  | "mitgliedschaftEmail"
  | "kontaktEmail"
>;

function join(parts: (string | null)[], separator = " ") {
  return parts
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(separator);
}

export function reviewCountry(value: Member["land"]) {
  const name = formatLand(value);
  const domestic = /^(DE|Deutschland)$/i.test(name);
  return { envelope: domestic ? null : name || null, table: domestic ? "Deutschland" : name };
}

export function reviewContact(club: Club) {
  const postal =
    club.anschriftStrasse?.trim() && club.anschriftPlz?.trim() && club.anschriftOrt?.trim()
      ? join(
          [
            club.vereinsname,
            club.anschriftStrasse,
            join([club.anschriftPlz, club.anschriftOrt]),
            club.anschriftLand === "DE" ? null : club.anschriftLand,
          ],
          ", ",
        )
      : "";
  return { postal, email: club.mitgliedschaftEmail?.trim() || club.kontaktEmail?.trim() };
}

// Explicit breaks prevent the renderer from adding visible hyphens to long addresses.
function reviewEmail(value: string | null) {
  const email = value?.trim();
  if (!email || email.length <= 32) return email;
  return email
    .split(/(?=@)/u)
    .flatMap((part) => part.match(/.{1,32}/gu) ?? [])
    .join("\n");
}

// Keep even unbroken names within the left column. The list can flow across pages.
function reviewDepartments(names: string[]) {
  return names
    .map((name) =>
      name.trim().replace(/\S{23,}/gu, (word) => word.match(/.{1,22}/gu)?.join("\n") ?? word),
    )
    .join("\n");
}

const ink = "#14223d";
const rule = { borderBottomWidth: 0.6, borderColor: "#8491a2" };
const title = "Bitte prüfen Sie Ihre Mitgliedsdaten";

export function reviewIban(last4: string | null) {
  return last4 && /^[A-Z0-9]{4}$/i.test(last4) ? `… ${last4}` : EMPTY_VALUE;
}

export function reviewLogo(tenantKey: string, configured: Club["logo"]) {
  return tenantKey === "svu"
    ? resolve("public", "urkunde", "svu-wappen.png")
    : resolveClubLogo(configured, () => null);
}

export function MemberReviewDocument({
  member: m,
  departments,
  asOf,
  club,
  tenantKey,
}: {
  member: Member;
  departments: string[];
  asOf: string;
  club: Club;
  tenantKey: string;
}) {
  const { postal, email } = reviewContact(club);
  const name = join([m.vorname, m.nachname]) || join([m.firma1]);
  const street = join([m.strasse, m.hausnummer]);
  const city = join([m.plz, m.ort]);
  const country = reviewCountry(m.land);
  const address = [name, m.adresszusatz?.trim(), street, city, country.envelope].filter(
    (line): line is string => Boolean(line),
  );
  // Keep unusually long addresses out of the fixed envelope window. The table prints them in full.
  const fitsWindow = address.reduce((n, line) => n + Math.ceil(line.length / 35), 0) <= 6;
  const rows = [
    ["Name", name],
    ["Straße und Hausnummer", join([street, m.adresszusatz], ", ")],
    ["PLZ, Ort und Land", join([city, country.table], ", ")],
    ["E-Mail", reviewEmail(m.email)],
    ["Telefon", m.telefon1?.trim()],
    ["Mobil", m.telefon2?.trim()],
    ["Abteilungen", reviewDepartments(departments), true],
  ] as const;
  return (
    <Document title={title} author={club.vereinsname} creator="Kontor²">
      <LetterPage
        orgName={club.vereinsname}
        logoDataUri={reviewLogo(tenantKey, club.logo)}
        returnLine={postal || club.vereinsname}
        recipientLines={fitsWindow ? address : []}
        recipientNote={fitsWindow ? undefined : "Anschrift siehe unten"}
        infoRows={[{ label: "Stand", value: formatDate(asOf) }]}
        subject={title}
        footerText="Mitgliedsdaten"
        bodyStartMm={fitsWindow ? 88 : 73}
      >
        <Text style={{ marginBottom: 6 }}>
          Bitte tragen Sie Änderungen und Ergänzungen rechts ein oder bestätigen Sie die Angaben
          unten.
        </Text>
        <View
          style={{
            flexDirection: "row",
            backgroundColor: ink,
            color: "#fff",
            fontSize: 9,
            paddingVertical: 4,
          }}
        >
          {["Bei uns gespeichert", "Korrektur oder Ergänzung"].map((label) => (
            <Text key={label} style={{ width: "50%", paddingLeft: 6 }}>
              {label}
            </Text>
          ))}
        </View>
        {rows.map(([label, value, multiline = false]) => (
          <View
            key={label}
            wrap={multiline}
            style={{ ...rule, flexDirection: "row", minHeight: multiline ? 52 : 33 }}
          >
            <View
              style={{
                width: "50%",
                paddingHorizontal: 6,
                paddingVertical: 3,
                borderRightWidth: 0.5,
                borderColor: "#8491a2",
                backgroundColor: "#f2f5f8",
              }}
            >
              <Text style={{ fontSize: 8, color: "#455569" }}>{label}</Text>
              <Text style={{ fontSize: 9.5, lineHeight: 1.2 }}>
                {pdfText(value || EMPTY_VALUE)}
              </Text>
            </View>
          </View>
        ))}
        <View wrap={false} style={{ ...rule, flexDirection: "row", minHeight: 39 }}>
          <View
            style={{
              width: "24%",
              paddingHorizontal: 6,
              paddingVertical: 3,
              borderRightWidth: 0.5,
              borderColor: "#8491a2",
              backgroundColor: "#f2f5f8",
            }}
          >
            <Text style={{ fontSize: 8, color: "#455569" }}>IBAN (letzte Stellen)</Text>
            <Text>{pdfText(reviewIban(m.iban1Last4))}</Text>
          </View>
          <Text style={{ fontSize: 8, color: "#455569", paddingHorizontal: 6, paddingVertical: 3 }}>
            Bei Änderung bitte die neue IBAN vollständig eintragen
          </Text>
        </View>
        <View wrap={false} style={{ marginTop: 9 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <View style={{ width: 12, height: 12, borderWidth: 1, borderColor: ink }} />
            <Text>Alle Angaben sind vollständig und richtig.</Text>
          </View>
          <Text style={{ marginTop: 8, color: ink }}>Weitere Änderungen</Text>
          <View style={{ ...rule, height: 18 }} />
          <View style={{ flexDirection: "row", gap: 24, marginTop: 28, fontSize: 9 }}>
            {["Datum", "Unterschrift"].map((label, i) => (
              <Text key={label} style={{ flexGrow: i + 1, borderTopWidth: 0.7, paddingTop: 3 }}>
                {label}
              </Text>
            ))}
          </View>
          <Text hyphenationCallback={(word) => [word]} style={{ marginTop: 10, fontSize: 9 }}>
            Bitte senden Sie den unterschriebenen Bogen{postal ? " per Post an" : ""}
            {postal ? ` ${pdfText(postal)}` : ""}
            {email ? `${postal ? " oder" : ""} als Scan an ${pdfText(email)}` : ""} zurück.
          </Text>
        </View>
      </LetterPage>
    </Document>
  );
}
