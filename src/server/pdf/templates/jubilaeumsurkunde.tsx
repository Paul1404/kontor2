import { resolve } from "node:path";
import { Document, Image, Page, Text, View } from "@react-pdf/renderer";

import { pdfFamily } from "~/server/pdf/fonts";

type Props = {
  name: string;
  jahre: number;
  datum: Date;
};

const asset = (filename: string) => resolve("public", "urkunde", filename);

function Urkundenseite({ name, jahre, datum }: Props) {
  const monat = datum.toLocaleDateString("de-DE", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return (
    <Page size="A4" style={{ fontFamily: "Times-Roman", color: "#101010" }}>
      <Image
        src={asset("svu-wappen.png")}
        style={{ position: "absolute", left: 42, top: 60, width: 118 }}
      />
      <Image
        src={asset("schmuckband.png")}
        style={{ position: "absolute", left: 26, top: 210, width: 154, height: 569 }}
      />
      <View
        style={{
          marginLeft: 194,
          marginRight: 34,
          marginTop: 54,
          alignItems: "center",
          textAlign: "center",
        }}
      >
        <Text style={{ fontFamily: "Courier", fontSize: 74 }}>Urkunde</Text>
        <Text style={{ marginTop: 40, fontSize: 29, lineHeight: 1.4 }}>
          FÜR{"\n"}
          {jahre}-JÄHRIGE{"\n"}VEREINSTREUE{"\n"}BEIM
        </Text>
        <Text style={{ fontSize: 34, lineHeight: 1.25 }}>SPORTVEREIN 1945{"\n"}UNTEREUERHEIM</Text>
        <Text style={{ marginTop: 10, fontSize: 26 }}>WIRD</Text>
        <View style={{ height: 144, justifyContent: "center" }}>
          <Text
            hyphenationCallback={(word) => [word]}
            style={{ fontFamily: pdfFamily(), fontSize: name.length > 45 ? 24 : 34 }}
          >
            {name.toLocaleUpperCase("de-DE")}
          </Text>
        </View>
        <Text style={{ fontSize: 19 }}>DIESE URKUNDE VERLIEHEN</Text>
        <Text style={{ marginTop: 35, fontSize: 17 }}>
          UNTEREUERHEIM, {monat.toLocaleUpperCase("de-DE")}
        </Text>
        <Text
          style={{ marginTop: 51, width: 160, paddingTop: 4, borderTopWidth: 0.6, fontSize: 13 }}
        >
          1. Vorstand
        </Text>
      </View>
    </Page>
  );
}

export function SvuJubilaeumsurkunde(props: Props) {
  return (
    <Document title={`Urkunde für ${props.name}`} author="SV Untereuerheim">
      <Urkundenseite {...props} />
    </Document>
  );
}

export function SvuSammelurkunden(urkunden: (Props & { memberId: string })[], year: number) {
  return (
    <Document title={`Jubiläumsurkunden ${year}`} author="SV Untereuerheim">
      {urkunden.map((u) => (
        <Urkundenseite key={u.memberId} {...u} />
      ))}
    </Document>
  );
}
