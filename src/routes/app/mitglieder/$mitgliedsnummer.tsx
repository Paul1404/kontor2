import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArchiveRestore,
  ArrowLeft,
  Ban,
  ChevronDown,
  Contact,
  Copy,
  FileText,
  History,
  KeyRound,
  Loader2,
  LogOut,
  MailWarning,
  Pencil,
  PenLine,
  RotateCcw,
  Trash2,
  User,
  Wallet,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AbteilungenCard } from "~/components/forms/AbteilungenCard";
import { AktivitaetTimeline } from "~/components/forms/AktivitaetTimeline";
import { AttachmentsCard } from "~/components/forms/AttachmentsCard";
import { AustrittDialog } from "~/components/forms/AustrittDialog";
import { AustrittsbestaetigungCard } from "~/components/forms/AustrittsbestaetigungCard";
import { BankDetailsChangeDialog } from "~/components/forms/BankDetailsChangeDialog";
import { BriefDialog } from "~/components/forms/BriefDialog";
import { BriefeCard } from "~/components/forms/BriefeCard";
import { ContractsCard } from "~/components/forms/ContractsCard";
import { DsgvoCard } from "~/components/forms/DsgvoCard";
import { EhrungenCard } from "~/components/forms/EhrungenCard";
import { FamilieCard } from "~/components/forms/FamilieCard";
import { KuendigungsCard } from "~/components/forms/KuendigungsCard";
import { MemberConversionDialog } from "~/components/forms/MemberConversionDialog";
import { SepaCard } from "~/components/forms/SepaCard";
import { WiedervorlagenCard } from "~/components/forms/WiedervorlagenCard";
import { SnapshotsTab } from "~/components/snapshots/SnapshotsTab";
import { Badge } from "~/components/ui/badge";
import { Button, buttonVariants } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { ConfirmDialog } from "~/components/ui/confirm-dialog";
import { CopyButton } from "~/components/ui/copy-button";
import { Skeleton } from "~/components/ui/skeleton";
import { Tabs } from "~/components/ui/tabs";
import { toast } from "~/components/ui/toaster";
import { Tooltip } from "~/components/ui/tooltip";
import { isKeineAbteilung } from "~/lib/abteilung-filter";
import { actionLabel, fieldLabel, formatAuditValue, isHiddenField } from "~/lib/audit-labels";
import { formatLand } from "~/lib/country";
import { triggerDocumentDownload, triggerDownload } from "~/lib/download";
import {
  EMPTY_VALUE,
  formatCurrency,
  formatDate,
  formatDateTime,
  formatPhone,
  orEmpty,
} from "~/lib/format";
import { memberRef } from "~/lib/member-ref";
import { memberStatusView } from "~/lib/member-status";
import { orpc } from "~/lib/orpc";
import { usePageShortcut } from "~/lib/use-global-shortcuts";
import { useRecentMembers } from "~/lib/use-recent-members";
import { buildVCard, vcardFilename } from "~/lib/vcard";

export const Route = createFileRoute("/app/mitglieder/$mitgliedsnummer")({
  component: MemberDetailPage,
});

function MemberDetailPage() {
  const { mitgliedsnummer } = Route.useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [conversionOpen, setConversionOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmAustritt, setConfirmAustritt] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  const [bankChangeOpen, setBankChangeOpen] = useState(false);
  const [tab, setTab] = useState("uebersicht");

  const me = useQuery({ queryKey: ["me"], queryFn: () => orpc.auth.me() });
  const detail = useQuery({
    queryKey: ["members.get", mitgliedsnummer],
    queryFn: () => orpc.members.get({ mitgliedsnummer }),
  });

  const softDelete = useMutation({
    mutationFn: (memberId: string) => orpc.members.softDelete({ memberId }),
    onSuccess: async () => {
      toast.success("Mitglied gelöscht");
      await qc.invalidateQueries({ queryKey: ["members.list"] });
      navigate({ to: "/app/mitglieder", search: () => ({}) as never });
    },
    onError: (err) =>
      toast.error("Löschen fehlgeschlagen", {
        description: err instanceof Error ? err.message : String(err),
      }),
  });

  const restore = useMutation({
    mutationFn: (memberId: string) => orpc.members.restore({ memberId }),
    onSuccess: async () => {
      toast.success("Mitglied wiederhergestellt");
      await qc.invalidateQueries({ queryKey: ["members.get", mitgliedsnummer] });
      await qc.invalidateQueries({ queryKey: ["members.list"] });
    },
    onError: (err) =>
      toast.error("Wiederherstellen fehlgeschlagen", {
        description: err instanceof Error ? err.message : String(err),
      }),
  });

  const review = useMutation({
    mutationFn: async (memberId: string) => {
      const document = await orpc.letters.review({ memberId });
      triggerDocumentDownload(document);
    },
    onError: (err) =>
      toast.error("Prüfbogen konnte nicht erstellt werden", { description: err.message }),
  });

  const reactivate = useMutation({
    mutationFn: (memberId: string) => orpc.members.reactivate({ memberId }),
    onSuccess: async () => {
      toast.success("Austritt rückgängig gemacht");
      await qc.invalidateQueries({ queryKey: ["members.get", mitgliedsnummer] });
      await qc.invalidateQueries({ queryKey: ["members.list"] });
    },
    onError: (err) =>
      toast.error("Reaktivierung fehlgeschlagen", {
        description: err instanceof Error ? err.message : String(err),
      }),
  });

  const { push: pushRecent } = useRecentMembers();
  const canEdit =
    (me.data?.role === "vorstand" || me.data?.role === "admin") &&
    detail.data?.member.deletedAt == null;
  const bankChanges = useQuery({
    queryKey: ["bankDetails.recentChanges", detail.data?.member.id],
    queryFn: () => orpc.bankDetails.recentChanges({ memberId: detail.data!.member.id }),
    enabled: canEdit && Boolean(detail.data?.member.id),
  });

  usePageShortcut(
    "e",
    canEdit
      ? () =>
          navigate({
            to: "/app/mitglieder/$mitgliedsnummer/bearbeiten",
            params: { mitgliedsnummer },
          })
      : null,
  );

  // Pull the IBAN before the early-return so the hook is called in the
  // same order on every render (rules-of-hooks).
  const memberIban = ((detail.data?.member as Record<string, unknown> | undefined)?.iban1 ??
    null) as string | null;
  const ibanInfo = useIbanBank(memberIban);

  const memberDisplayName = useMemo(() => {
    const m = detail.data?.member;
    if (!m) return "";
    // Never render a blank title: fall back to the company name, else a label.
    return [m.titel1, m.vorname, m.nachname].filter(Boolean).join(" ") || m.firma1 || "Unbenannt";
  }, [detail.data?.member]);

  const memberReference = detail.data?.member ? memberRef(detail.data.member) : "";
  useEffect(() => {
    if (!memberReference) return;
    pushRecent({ reference: memberReference, name: memberDisplayName });
  }, [memberReference, memberDisplayName, pushRecent]);

  if (detail.isLoading) return <MemberDetailSkeleton />;
  if (detail.isError || !detail.data) {
    return (
      <div className="flex flex-col items-start gap-3">
        <Link
          to="/app/mitglieder"
          search={() => ({}) as never}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> Zurück zur Liste
        </Link>
        <Card className="w-full max-w-xl">
          <CardContent className="flex flex-col gap-2 p-6">
            <p className="font-medium text-foreground">Mitglied nicht gefunden</p>
            <p className="text-sm text-muted-foreground">
              Die Mitgliedsnummer existiert nicht oder wurde gelöscht.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const {
    member,
    abteilungen,
    vertraege,
    sepa,
    anhaenge,
    audit,
    beziehungen,
    incomingBeziehungenCount,
    familyRecipients,
    sollstellungen,
  } = detail.data;
  // Kontakt = a payer/contact (kontaktNo, no memberNo). The data-model rule is
  // that every such row exists *because* something/someone references it. Zero
  // relationships in either direction means this row is leftover from the Linear
  // import and should either get linked up or deleted. Keying on memberNo (not
  // the legacy Mitgliedsnummer) so app-created members are never flagged orphan.
  const isOrphanKontakt = !member.memberNo && familyRecipients.length === 0;
  const isDeleted = (member as { deletedAt?: string | Date | null }).deletedAt != null;

  // aktiv vs passiv is derived: a live member counts as aktiv only while they
  // hold an active membership in a real Abteilung (not "Keine Abteilung").
  const hatAktiveAbteilung = abteilungen.some(
    (a) =>
      !isKeineAbteilung(a.name) &&
      (a.austrittsdatum == null || new Date(a.austrittsdatum) > new Date()),
  );

  // Bank name is derived from the IBAN; the legacy free-text bank field was
  // dropped. BIC prefers the IBAN-derived value over the stored one.
  const bankDisplay = ibanInfo?.name ?? null;
  const bicDisplay = ibanInfo?.bic ?? member.bic1;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div>
          <Link
            to="/app/mitglieder"
            search={() => ({}) as never}
            className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4" /> Zurück zur Liste
          </Link>
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
            {memberDisplayName}
            <MemberStatusBadge member={member} hatAktiveAbteilung={hatAktiveAbteilung} />
            {!member.memberNo ? (
              <Tooltip content="Zahlt für ein Mitglied, ist aber selbst keines">
                <Badge variant="outline">Kontakt</Badge>
              </Tooltip>
            ) : null}
            {member.directDebitBlocked ? (
              <Tooltip content="SEPA-Lastschrift ist für dieses Mitglied ausgesetzt">
                <Badge variant="warning">Einzug ausgesetzt</Badge>
              </Tooltip>
            ) : null}
            {member.ruhend ? (
              <Tooltip content="Ruhende Mitgliedschaft: der Beitragslauf überspringt dieses Mitglied">
                <Badge variant="secondary">Ruhend</Badge>
              </Tooltip>
            ) : null}
            {member.beitragsbefreit ? (
              <Tooltip content="Beitragsbefreit: der Beitragslauf erstellt keine Sollstellung">
                <Badge variant="secondary">Beitragsbefreit</Badge>
              </Tooltip>
            ) : null}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-muted px-2 py-0.5">
              <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {member.memberNo ? "Mitgliedsnr." : "Kontaktnr."}
              </span>
              <span className="font-medium tabular-nums text-foreground">
                {member.memberNo ?? member.kontaktNo ?? EMPTY_VALUE}
              </span>
              <CopyButton
                value={member.memberNo ?? member.kontaktNo ?? ""}
                label={member.memberNo ? "Mitgliedsnummer" : "Kontaktnummer"}
                className="-mr-1 size-5"
              />
            </span>
            {member.mitgliedsnummer ? (
              <Tooltip content="Frühere Mitgliedsnummer aus der Linear-Verwaltung">
                <span className="inline-flex items-center gap-1 rounded-md bg-muted/60 px-2 py-0.5 text-xs text-muted-foreground">
                  Alt-Nr.
                  <span className="tabular-nums text-foreground/80">{member.mitgliedsnummer}</span>
                </span>
              </Tooltip>
            ) : null}
            <Tooltip content="Interne Adressnummer aus der Stammdatenverwaltung">
              <span className="inline-flex items-center gap-1 rounded-md bg-muted/60 px-2 py-0.5 text-xs text-muted-foreground">
                AdrNr
                <span className="tabular-nums text-foreground/80">{member.adrNr}</span>
              </span>
            </Tooltip>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              const vcf = buildVCard({
                vorname: member.vorname,
                nachname: member.nachname,
                titel: member.titel1,
                firma: member.firma1,
                funktion: member.funktion,
                email: member.email,
                telefon: member.telefon1,
                mobil: member.telefon2,
                strasse: member.strasse,
                hausnummer: member.hausnummer,
                plz: member.plz,
                ort: member.ort,
                land: member.land,
                geburtsdatum: member.geburtsdatum,
                website: member.www,
                mitgliedsnummer: member.mitgliedsnummer,
              });
              triggerDownload(
                vcardFilename({
                  vorname: member.vorname,
                  nachname: member.nachname,
                  mitgliedsnummer: member.mitgliedsnummer,
                }),
                vcf,
                "text/vcard;charset=utf-8",
              );
              toast.success("vCard heruntergeladen");
            }}
          >
            <Contact className="size-4" /> Kontakt herunterladen
          </Button>
          {canEdit && member.memberNo ? (
            <Button variant="outline" size="sm" onClick={() => setConversionOpen(true)}>
              In Kontakt umwandeln
            </Button>
          ) : null}
          {canEdit ? (
            <Link
              to="/app/mitglieder/$mitgliedsnummer/bearbeiten"
              params={{ mitgliedsnummer }}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <Pencil className="size-4" /> Bearbeiten
            </Link>
          ) : null}
          {canEdit ? (
            <PortalAccessButton memberId={detail.data!.member.id} email={member.email} />
          ) : null}
          {canEdit ? (
            <Button variant="outline" size="sm" onClick={() => setBriefOpen(true)}>
              <PenLine className="size-4" /> Brief
            </Button>
          ) : null}
          {canEdit && member.memberNo && !member.verstorbenAm ? (
            <Button
              variant="outline"
              size="sm"
              disabled={review.isPending}
              onClick={() => review.mutate(member.id)}
            >
              <FileText className="size-4" />{" "}
              {review.isPending ? "Prüfbogen wird erstellt…" : "Prüfbogen (PDF)"}
            </Button>
          ) : null}
          {canEdit && member.memberNo && !member.verstorbenAm ? (
            member.austritt ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => reactivate.mutate(member.id)}
                disabled={reactivate.isPending}
              >
                <RotateCcw className="size-4" /> Austritt rückgängig
              </Button>
            ) : (
              <Button variant="outline" size="sm" onClick={() => setConfirmAustritt(true)}>
                <LogOut className="size-4" /> Austritt
              </Button>
            )
          ) : null}
          {canEdit && isDeleted ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => restore.mutate(member.id)}
              disabled={restore.isPending}
            >
              <ArchiveRestore className="size-4" /> Wiederherstellen
            </Button>
          ) : null}
          {canEdit && !isDeleted ? (
            <Button variant="outline" size="sm" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="size-4 text-destructive" /> Löschen
            </Button>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={(v) => {
          if (softDelete.isPending) return;
          setConfirmDelete(v);
        }}
        title="Mitglied löschen?"
        description={`Möchten Sie ${memberDisplayName || "dieses Mitglied"} wirklich löschen? Die Daten bleiben im Audit Log und können über Snapshots wiederhergestellt werden.`}
        confirmLabel="Löschen"
        cancelLabel="Abbrechen"
        destructive
        loading={softDelete.isPending}
        onConfirm={() => softDelete.mutate(member.id)}
      />

      <BriefDialog
        open={briefOpen}
        onOpenChange={setBriefOpen}
        memberId={member.id}
        memberName={memberDisplayName}
        hasAddress={Boolean(member.strasse?.trim() && member.plz?.trim() && member.ort?.trim())}
        anhaenge={anhaenge}
      />

      <MemberConversionDialog
        memberId={member.id}
        open={conversionOpen}
        onOpenChange={setConversionOpen}
        onDone={async (reference) => {
          setConversionOpen(false);
          await qc.invalidateQueries();
          navigate({
            to: "/app/mitglieder/$mitgliedsnummer",
            params: { mitgliedsnummer: reference },
          });
        }}
      />
      <AustrittDialog
        open={confirmAustritt}
        onOpenChange={setConfirmAustritt}
        memberId={member.id}
        memberName={memberDisplayName}
        expectedUpdatedAt={new Date(member.updatedAt).toISOString()}
        abteilungen={abteilungen}
        vertraege={vertraege}
        sepa={sepa}
        sollstellungen={sollstellungen}
        onLeft={async () => {
          await qc.invalidateQueries({ queryKey: ["members.get", mitgliedsnummer] });
          await qc.invalidateQueries({ queryKey: ["members.list"] });
          // Surface the Austrittsbestätigung so the operator can issue it
          // right after the cascade.
          setTab("dokumente");
        }}
      />

      {member.emailUndeliverableAt ? (
        <div className="flex items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          <MailWarning className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="flex flex-col gap-1">
            <p className="font-medium text-foreground">E-Mail nicht zustellbar</p>
            <p className="text-muted-foreground">
              Ein Mailserver hat {orEmpty(member.email)} zurückgewiesen
              {member.emailUndeliverableReason ? `: ${member.emailUndeliverableReason}` : ""}. Seit{" "}
              {formatDate(member.emailUndeliverableAt)}. Weitere E-Mails an diese Adresse kommen
              voraussichtlich nicht an. Der Hinweis verschwindet, sobald die Adresse geändert wird.
            </p>
          </div>
        </div>
      ) : null}

      {isDeleted ? (
        <div className="flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
          <Trash2 className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div className="flex flex-col gap-1">
            <p className="font-medium text-foreground">Gelöschtes Mitglied</p>
            <p className="text-muted-foreground">
              Dieser Eintrag ist gelöscht und taucht nicht mehr in der Liste, in Mahnläufen oder
              Berichten auf. Über „Wiederherstellen“ wird er wieder aktiv.
            </p>
            {canEdit ? (
              <button
                type="button"
                onClick={() => restore.mutate(member.id)}
                disabled={restore.isPending}
                className="self-start text-xs text-destructive underline-offset-2 hover:underline disabled:opacity-60"
              >
                Jetzt wiederherstellen
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {isOrphanKontakt ? (
        <div className="flex items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="flex flex-col gap-1">
            <p className="font-medium text-foreground">Verwaister Kontakt</p>
            <p className="text-muted-foreground">
              Dieser Eintrag hat keine Mitgliedsnummer und keine Familienzuordnung. Kontakte sollten
              immer einem Mitglied über eine Beziehung zugeordnet sein. Sonst sind sie vermutlich
              Altlasten aus dem Linear-Import.
            </p>
            {canEdit && me.data?.role === "admin" ? (
              <Link
                to="/app/admin/erweitert"
                className="text-xs text-warning underline-offset-2 hover:underline"
              >
                Im Adminbereich aufräumen →
              </Link>
            ) : null}
          </div>
        </div>
      ) : null}

      <Tabs
        items={[
          { value: "uebersicht", label: "Übersicht", icon: User },
          { value: "beitraege", label: "Beiträge & SEPA", icon: Wallet, count: vertraege.length },
          { value: "dokumente", label: "Dokumente", icon: FileText, count: anhaenge.length },
          { value: "verlauf", label: "Verlauf", icon: History, count: audit.length },
        ]}
        value={tab}
        onValueChange={setTab}
      />

      {tab === "uebersicht" ? (
        <div role="tabpanel" className="flex flex-col gap-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Stammdaten</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                <Field label="Anrede" value={member.anrede} />
                <Field
                  label="Geburtsdatum & Alter"
                  value={formatBirthdayWithAge(member.geburtsdatum)}
                />
                <Field label="Geschlecht" value={formatGeschlecht(member.geschlecht)} />
                <Field label="Funktion" value={member.funktion} />
                <Field label="Firma" value={member.firma1} />
                <Field
                  label="Adresse"
                  value={[
                    `${member.strasse ?? ""} ${member.hausnummer ?? ""}`.trim(),
                    member.adresszusatz ?? "",
                    `${member.plz ?? ""} ${member.ort ?? ""}`.trim(),
                  ]
                    .filter(Boolean)
                    .join("\n")}
                  href={buildMapsUrl(member)}
                />
                <Field label="Land" value={formatLand(member.land)} />
                <Field
                  label="Telefon"
                  value={formatPhone(member.telefon1)}
                  copyValue={member.telefon1}
                  href={buildTelHref(member.telefon1)}
                />
                <Field
                  label="Mobil"
                  value={formatPhone(member.telefon2)}
                  copyValue={member.telefon2}
                  href={buildTelHref(member.telefon2)}
                />
                <Field
                  label="E-Mail"
                  value={member.email}
                  copyValue={member.email}
                  href={buildMailtoHref(member.email)}
                />
                <Field label="Website" value={member.www} href={buildWebsiteHref(member.www)} />
                <Field label="Eintritt" value={formatDate(member.eintritt)} />
                <Field label="Austritt" value={formatDate(member.austritt)} />
                <Field
                  label="Spender"
                  value={member.spender == null ? null : member.spender === "J" ? "Ja" : "Nein"}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-3">
                <CardTitle>Bankverbindung</CardTitle>
                {canEdit ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setBankChangeOpen(true)}
                  >
                    <Wallet className="size-4" />
                    {member.iban1 ? "Ändern" : "Hinterlegen"}
                  </Button>
                ) : null}
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-sm">
                <Field
                  label="IBAN"
                  value={formatIbanGrouped(member.iban1)}
                  copyValue={member.iban1 ? (member.iban1 as string).replace(/\s+/g, "") : null}
                  mono
                />
                <Field label="Bank" value={bankDisplay} />
                <Field label="BIC" value={bicDisplay} copyValue={bicDisplay} mono />
                <Field label="Kontoinhaber" value={member.abwKontoInh} />
                {ibanInfo ? (
                  <p className="text-xs text-muted-foreground">
                    Bank und BIC werden aus der IBAN abgeleitet (Quelle: Bundesbank
                    BLZ-Verzeichnis).
                  </p>
                ) : null}
                {bankChanges.data?.[0] ? (
                  <div className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-xs">
                    <p className="font-medium">Zuletzt geändert</p>
                    <p className="mt-0.5 text-muted-foreground">
                      {formatDate(bankChanges.data[0].appliedAt)} · IBAN endet auf{" "}
                      {bankChanges.data[0].newIbanLast4} · {bankChanges.data[0].evidenceFilename}
                    </p>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </div>

          {member.notes ? (
            <Card>
              <CardHeader>
                <CardTitle>Notizen</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="whitespace-pre-line text-sm text-foreground">{member.notes}</p>
              </CardContent>
            </Card>
          ) : null}

          <AbteilungenCard
            memberId={member.id}
            mitgliedsnummer={mitgliedsnummer}
            abteilungen={abteilungen as never}
            canEdit={canEdit}
          />

          <FamilieCard
            memberId={member.id}
            memberNachname={member.nachname}
            memberGeburtsdatum={member.geburtsdatum}
            canEdit={canEdit}
          />

          <WiedervorlagenCard memberId={member.id} canEdit={canEdit} />

          <EhrungenCard memberId={member.id} canEdit={canEdit} />
        </div>
      ) : null}

      {tab === "beitraege" ? (
        <div role="tabpanel" className="flex flex-col gap-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <ContractsCard
              memberId={member.id}
              mitgliedsnummer={mitgliedsnummer}
              vertraege={vertraege as never}
              canEdit={canEdit}
            />
            <SepaCard
              memberId={member.id}
              mitgliedsnummer={mitgliedsnummer}
              mandate={sepa as never}
              canEdit={canEdit}
            />
          </div>

          <SollstellungenCard
            rows={sollstellungen as never}
            memberId={member.id}
            mitgliedsnummer={mitgliedsnummer}
            canEdit={canEdit}
          />
        </div>
      ) : null}

      {tab === "dokumente" ? (
        <div role="tabpanel" className="flex flex-col gap-6">
          <AttachmentsCard
            memberId={member.id}
            mitgliedsnummer={mitgliedsnummer}
            anhaenge={anhaenge}
            canEdit={canEdit}
          />

          <BriefeCard memberId={member.id} />

          <KuendigungsCard memberId={member.id} austrittDatum={member.austritt} canEdit={canEdit} />

          <AustrittsbestaetigungCard
            memberId={member.id}
            member={member as unknown as Record<string, unknown>}
            abteilungen={abteilungen}
            beziehungen={beziehungen as never}
            canEdit={canEdit}
          />
        </div>
      ) : null}

      {tab === "verlauf" ? (
        <div role="tabpanel" className="flex flex-col gap-6">
          <AktivitaetTimeline memberId={member.id} />

          <SnapshotsTab
            memberId={member.id}
            mitgliedsnummer={mitgliedsnummer}
            canRestore={canEdit}
          />

          <DsgvoCard
            memberId={member.id}
            memberSlug={mitgliedsnummer}
            canManage={canEdit}
            isAdmin={me.data?.role === "admin"}
          />

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Audit Log</CardTitle>
              <Link
                to="/app/audit"
                search={{
                  q: "",
                  actorEmail: "",
                  action: "",
                  entityType: "member",
                  entityId: member.id,
                  from: "",
                  to: "",
                }}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                Vollständige Historie →
              </Link>
            </CardHeader>
            <CardContent>
              {audit.length === 0 ? (
                <p className="text-sm text-muted-foreground">Keine Änderungen protokolliert.</p>
              ) : (
                <ul className="flex flex-col divide-y text-sm">
                  {audit.map((entry) => (
                    <AuditEntry key={entry.id} entry={entry} />
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}

      <BankDetailsChangeDialog
        open={bankChangeOpen}
        onOpenChange={setBankChangeOpen}
        memberId={member.id}
        mitgliedsnummer={mitgliedsnummer}
        currentIban={member.iban1 as string | null}
        currentAccountHolder={member.abwKontoInh}
        expectedUpdatedAt={new Date(member.updatedAt).toISOString()}
        hasActiveMandate={sepa.some((mandate) => !mandate.widerrufenAm && !mandate.isDeleted)}
        directDebitBlocked={member.directDebitBlocked}
        affectedMemberCount={incomingBeziehungenCount}
      />
    </div>
  );
}

function MemberDetailSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-live="polite">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-7 w-72" />
        <Skeleton className="h-4 w-48" />
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <Skeleton className="h-5 w-32" />
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-y-3 gap-x-6 sm:grid-cols-2">
            {Array.from({ length: 10 }).map((_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: pure visual placeholder
              <div key={i} className="flex flex-col gap-1">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-4 w-full max-w-40" />
              </div>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <Skeleton className="h-5 w-32" />
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {Array.from({ length: 4 }).map((_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: pure visual placeholder
              <div key={i} className="flex flex-col gap-1">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-4 w-full max-w-48" />
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardContent className="p-4">
          <Skeleton className="h-32 w-full" />
        </CardContent>
      </Card>
    </div>
  );
}

function useIbanBank(iban: string | null | undefined): { name: string; bic: string } | null {
  const cleaned = useMemo(() => (iban ? iban.replace(/\s+/g, "").toUpperCase() : ""), [iban]);
  const enabled = cleaned.length >= 12 && cleaned.startsWith("DE");
  const query = useQuery({
    queryKey: ["banks.lookupByIban", cleaned],
    queryFn: () => orpc.banks.lookupByIban({ iban: cleaned }),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (!query.data?.found) return null;
  return { name: query.data.name, bic: query.data.bic };
}

function formatIbanGrouped(iban: string | null | undefined): string {
  if (!iban) return "";
  return iban
    .replace(/\s+/g, "")
    .toUpperCase()
    .replace(/(.{4})/g, "$1 ")
    .trim();
}

function buildTelHref(value: string | null | undefined): string | null {
  if (!value) return null;
  // Strip everything except digits and the leading +. Most German phone
  // numbers are stored with spaces and parentheses we need to drop.
  const cleaned = value.replace(/[^\d+]/g, "");
  return cleaned.length >= 3 ? `tel:${cleaned}` : null;
}

function buildMailtoHref(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed.includes("@")) return null;
  return `mailto:${trimmed}`;
}

function buildWebsiteHref(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  // Most stored URLs lack a scheme. Assume https://.
  return `https://${trimmed}`;
}

function buildMapsUrl(m: {
  strasse?: string | null;
  hausnummer?: string | null;
  plz?: string | null;
  ort?: string | null;
}): string | null {
  const street = `${m.strasse ?? ""} ${m.hausnummer ?? ""}`.trim();
  const city = `${m.plz ?? ""} ${m.ort ?? ""}`.trim();
  const query = [street, city].filter(Boolean).join(", ");
  if (!query) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

function formatBirthdayWithAge(value: string | Date | null | undefined): string {
  if (!value) return "";
  const formatted = formatDate(value);
  if (!formatted) return "";
  const d = typeof value === "string" ? new Date(value) : value;
  if (!Number.isFinite(d.getTime())) return formatted;
  const now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  const beforeBirthday =
    now.getMonth() < d.getMonth() ||
    (now.getMonth() === d.getMonth() && now.getDate() < d.getDate());
  if (beforeBirthday) age -= 1;
  return `${formatted} · ${age} Jahre`;
}

function MemberStatusBadge({
  member,
  hatAktiveAbteilung,
}: {
  member: {
    austritt?: string | Date | null;
    verstorbenAm?: string | Date | null;
    memberNo?: string | null;
  };
  hatAktiveAbteilung: boolean;
}) {
  // Kontakte (no member number) carry their own badge in the header; a
  // membership status would be misleading for them. Keyed on the app-owned
  // `memberNo`, which every member has (legacy imports were backfilled in
  // migration 0032); the legacy `mitgliedsnummer` is null for members created
  // in-app, which used to wrongly hide their badge.
  if (!member.memberNo) return null;
  // Date-aware: a future-dated Austritt reads "Kündigt zum …", not "Ausgetreten".
  // aktiv vs passiv is derived from the member's active Abteilungen.
  const view = memberStatusView({
    austritt: member.austritt,
    verstorbenAm: member.verstorbenAm,
    hatAktiveAbteilung,
  });
  return <Badge variant={view.variant}>{view.label}</Badge>;
}

function formatGeschlecht(value: string | null | undefined): string {
  switch (value) {
    case "m":
      return "Männlich";
    case "w":
      return "Weiblich";
    case "d":
      return "Divers";
    case "unbekannt":
      return "Unbekannt";
    default:
      return "";
  }
}

type SollstellungRow = {
  id: string;
  vertragNr: string;
  artName: string | null;
  billingYear: number;
  falligkeitsdatum: string | Date;
  amount: string;
  paidAmount: string;
  openAmount: string;
  status: string;
};

/** Manuelle Zielstatus für eine Sollstellung (deckt sich mit OVERRIDABLE_STATUSES). */
const SOLLSTELLUNG_STATUS_OPTIONS = [
  { value: "open", label: "Offen" },
  { value: "eingezogen", label: "Eingezogen" },
  { value: "paid", label: "Bezahlt" },
  { value: "cancelled", label: "Storniert" },
] as const;
type OverridableStatus = (typeof SOLLSTELLUNG_STATUS_OPTIONS)[number]["value"];

const STATUS_CHANGE_EFFECT: Record<OverridableStatus, string> = {
  open: "Der Posten gilt als offen und nicht bezahlt. Er erscheint in den Forderungen und kann gemahnt werden.",
  eingezogen: "Der Posten gilt als per Lastschrift eingezogen. Offener Betrag 0, nicht mahnbar.",
  paid: "Der Posten gilt als bezahlt. Offener Betrag 0.",
  cancelled:
    "Der Posten wird storniert. Weder offen noch bezahlt. Der Vertrag wird beim nächsten Beitragslauf wieder berücksichtigt.",
};

function SollstellungenCard({
  rows,
  memberId,
  mitgliedsnummer,
  canEdit,
}: {
  rows: SollstellungRow[];
  memberId: string;
  mitgliedsnummer: string;
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const hasOpen = rows.some((r) => r.status === "open");
  const rechnung = useMutation({
    mutationFn: () => orpc.invoices.renderForMember({ memberId }),
    onSuccess: (res) => {
      triggerDocumentDownload(res);
      toast.success(`Rechnung ${res.docRef} erzeugt`);
    },
    onError: (e: Error) => toast.error("Rechnung fehlgeschlagen", { description: e.message }),
  });
  const [statusChange, setStatusChange] = useState<{
    row: SollstellungRow;
    target: OverridableStatus;
  } | null>(null);

  const setStatus = useMutation({
    mutationFn: (vars: { id: string; status: OverridableStatus }) =>
      orpc.feeRuns.setSollstellungStatus({ sollStellungId: vars.id, status: vars.status }),
    onSuccess: (r) => {
      toast.success(r.changed ? "Status geändert." : "Status war bereits gesetzt.");
      setStatusChange(null);
      qc.invalidateQueries({ queryKey: ["members.get", mitgliedsnummer] });
      qc.invalidateQueries({ queryKey: ["dunning.open"] });
    },
    onError: (e: Error) => {
      setStatusChange(null);
      toast.error("Status konnte nicht geändert werden", { description: e.message });
    },
  });

  if (!rows || rows.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Sollstellung</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Keine Sollstellungen vorhanden. Werden beim nächsten Beitragslauf erzeugt.
          </p>
        </CardContent>
      </Card>
    );
  }
  const showActions = canEdit;
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle>Sollstellung</CardTitle>
        {canEdit && hasOpen ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => rechnung.mutate()}
            disabled={rechnung.isPending}
            title="Rechnung über die offenen Posten erzeugen"
          >
            {rechnung.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <FileText className="size-4" />
            )}
            Rechnung
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="bg-muted/60 text-left text-xs uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="px-4 py-2 font-medium">Jahr</th>
              <th className="px-4 py-2 font-medium">Vertrag</th>
              <th className="px-4 py-2 font-medium">Art</th>
              <th className="px-4 py-2 font-medium">Fällig</th>
              <th className="px-4 py-2 text-right font-medium">Betrag</th>
              <th className="px-4 py-2 text-right font-medium">Offen</th>
              <th className="px-4 py-2 font-medium">Status</th>
              {showActions ? <th className="px-4 py-2 text-right font-medium">Aktion</th> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.id} className="hover:bg-muted/30">
                <td className="px-4 py-2 tabular-nums">{r.billingYear}</td>
                <td className="px-4 py-2 tabular-nums text-muted-foreground">{r.vertragNr}</td>
                <td className="px-4 py-2">{r.artName ?? "—"}</td>
                <td className="px-4 py-2 tabular-nums text-muted-foreground">
                  {formatDate(r.falligkeitsdatum)}
                </td>
                <td className="px-4 py-2 text-right tabular-nums">{formatCurrency(r.amount)}</td>
                <td className="px-4 py-2 text-right tabular-nums">
                  {formatCurrency(r.openAmount)}
                </td>
                <td className="px-4 py-2">
                  <SollstellungStatusBadge status={r.status} />
                </td>
                {showActions ? (
                  <td className="px-4 py-2 text-right">
                    <select
                      aria-label={`Status für ${r.billingYear} ändern`}
                      className="rounded-md border border-input bg-background px-2 py-1 text-sm"
                      value=""
                      disabled={setStatus.isPending || r.status === "pending"}
                      onChange={(e) => {
                        const next = e.target.value as OverridableStatus | "";
                        e.currentTarget.selectedIndex = 0;
                        if (next && next !== r.status) setStatusChange({ row: r, target: next });
                      }}
                    >
                      <option value="">Status ändern…</option>
                      {SOLLSTELLUNG_STATUS_OPTIONS.filter((o) => o.value !== r.status).map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>

      <ConfirmDialog
        open={statusChange !== null}
        onOpenChange={(o) => {
          if (!o && !setStatus.isPending) setStatusChange(null);
        }}
        title="Status ändern"
        description={
          statusChange
            ? `Sollstellung ${statusChange.row.billingYear} (${formatCurrency(statusChange.row.amount)}) auf „${SOLLSTELLUNG_STATUS_OPTIONS.find((o) => o.value === statusChange.target)?.label}" setzen? ${STATUS_CHANGE_EFFECT[statusChange.target]}`
            : ""
        }
        confirmLabel="Status ändern"
        destructive={statusChange?.target === "cancelled"}
        loading={setStatus.isPending}
        onConfirm={() => {
          if (statusChange) {
            setStatus.mutate({ id: statusChange.row.id, status: statusChange.target });
          }
        }}
      />
    </Card>
  );
}

function SollstellungStatusBadge({ status }: { status: string }) {
  const variant: "outline" | "success" | "warning" | "secondary" | "info" =
    status === "paid"
      ? "success"
      : status === "eingezogen"
        ? "info"
        : status === "pending"
          ? "warning"
          : status === "open"
            ? "warning"
            : "secondary";
  const label =
    status === "paid"
      ? "Bezahlt"
      : status === "eingezogen"
        ? "Eingezogen"
        : status === "pending"
          ? "Noch nicht übermittelt"
          : status === "open"
            ? "Offen"
            : status === "returned"
              ? "Rückläufer"
              : status === "cancelled"
                ? "Storniert"
                : status;
  return <Badge variant={variant}>{label}</Badge>;
}

function Field({
  label,
  value,
  mono,
  copyValue,
  href,
}: {
  label: string;
  value: unknown;
  mono?: boolean;
  copyValue?: string | null;
  href?: string | null;
}) {
  const isEmpty = value == null || value === "";
  const display = isEmpty ? (
    <span className="text-muted-foreground">{EMPTY_VALUE}</span>
  ) : href ? (
    <a
      href={href}
      target={href.startsWith("http") ? "_blank" : undefined}
      rel={href.startsWith("http") ? "noreferrer noopener" : undefined}
      className="text-foreground underline-offset-4 hover:underline hover:text-primary"
    >
      {String(value)}
    </a>
  ) : (
    <span>{String(value)}</span>
  );
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs uppercase text-muted-foreground tracking-wide">{label}</span>
      <span
        className={`flex items-center gap-1 whitespace-pre-line ${mono ? "font-mono tabular-nums" : ""}`}
      >
        {display}
        {!isEmpty && copyValue ? <CopyButton value={copyValue} label={label} /> : null}
      </span>
    </div>
  );
}

type AuditEntryRow = {
  id: string;
  action: string;
  source: string;
  actorEmail: string | null;
  changes: Record<string, { before: unknown; after: unknown }> | null;
  createdAt: string | Date;
};

function AuditEntry({ entry }: { entry: AuditEntryRow }) {
  const [open, setOpen] = useState(false);
  const visibleChanges = Object.entries(entry.changes ?? {}).filter(([k]) => !isHiddenField(k));
  const summary = visibleChanges
    .slice(0, 3)
    .map(([k]) => fieldLabel(k))
    .join(", ");
  return (
    <li className="py-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-start justify-between gap-3 text-left hover:bg-muted/30 -mx-2 px-2 py-1 rounded"
      >
        <div className="flex flex-col">
          <div className="flex items-center gap-2">
            <Badge variant="outline">{actionLabel(entry.action)}</Badge>
            <span className="text-sm">
              {visibleChanges.length === 0
                ? "Keine sichtbaren Felder geändert"
                : `${visibleChanges.length} Feld${visibleChanges.length === 1 ? "" : "er"}: ${summary}${visibleChanges.length > 3 ? "…" : ""}`}
            </span>
          </div>
          {entry.actorEmail ? (
            <span className="text-xs text-muted-foreground">{entry.actorEmail}</span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatDateTime(entry.createdAt)}
          </span>
          <ChevronDown
            className={`size-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
          />
        </div>
      </button>
      {open && visibleChanges.length > 0 ? (
        <div className="mt-2 overflow-hidden rounded border border-border bg-muted/30">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="px-3 py-1.5 font-medium">Feld</th>
                  <th className="px-3 py-1.5 font-medium">Vorher</th>
                  <th className="px-3 py-1.5 font-medium">Nachher</th>
                </tr>
              </thead>
              <tbody>
                {visibleChanges.map(([k, change]) => (
                  <tr key={k} className="border-t border-border/60">
                    <td className="px-3 py-1.5 font-medium">{fieldLabel(k)}</td>
                    <td className="px-3 py-1.5 text-muted-foreground">
                      {formatAuditValue(k, change.before)}
                    </td>
                    <td className="px-3 py-1.5">{formatAuditValue(k, change.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </li>
  );
}

function PortalAccessButton({ memberId, email }: { memberId: string; email: string | null }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<
    | { ok: true; url: string; mailSent: boolean; mailReason: string | null; expiresAt: string }
    | { ok: false; message: string }
    | null
  >(null);
  const [overrideEmail, setOverrideEmail] = useState(email ?? "");
  const [ttlDays, setTtlDays] = useState(14);

  const tokens = useQuery({
    queryKey: ["portal.tokens", memberId],
    queryFn: () => orpc.portal.listTokensForMember({ memberId }),
    enabled: open,
  });

  const refreshTokens = () => qc.invalidateQueries({ queryKey: ["portal.tokens", memberId] });

  const issue = useMutation({
    mutationFn: (sendEmail: boolean) =>
      orpc.portal.issueToken({
        memberId,
        ttlDays,
        sendEmail,
        overrideEmail: overrideEmail.trim() || null,
      }),
    onSuccess: (r) => {
      setResult({
        ok: true,
        url: r.portalUrl,
        mailSent: r.emailSent,
        mailReason: r.emailReason,
        expiresAt:
          r.expiresAt instanceof Date ? r.expiresAt.toISOString() : (r.expiresAt as string),
      });
      if (r.emailSent) toast.success("Portal-Zugang per E-Mail versendet.");
      refreshTokens();
    },
    onError: (e: Error) => setResult({ ok: false, message: e.message }),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => orpc.portal.revokeToken({ id }),
    onSuccess: () => {
      toast.success("Zugang widerrufen.");
      refreshTokens();
    },
    onError: (e: Error) => toast.error("Widerrufen fehlgeschlagen", { description: e.message }),
  });

  const now = Date.now();
  function tokenState(t: {
    revokedAt: Date | string | null;
    consumedAt: Date | string | null;
    expiresAt: Date | string;
  }): { label: string; active: boolean } {
    if (t.revokedAt) return { label: "Widerrufen", active: false };
    if (new Date(t.expiresAt).getTime() < now && !t.consumedAt)
      return { label: "Abgelaufen", active: false };
    if (t.consumedAt) return { label: "Aktiv (eingelöst)", active: true };
    return { label: "Offen", active: true };
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <KeyRound className="size-4" /> Portal-Zugang
      </Button>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl border bg-card p-5 shadow-elevated">
            <h2 className="text-lg font-semibold tracking-tight">Portal-Zugang erstellen</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Erzeugt einen einmaligen Einladungslink. Beim ersten Aufruf wird ein 30-Tage-Cookie
              gesetzt.
            </p>
            <div className="mt-4 flex flex-col gap-3">
              <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                E-Mail
                <input
                  type="email"
                  value={overrideEmail}
                  onChange={(e) => setOverrideEmail(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-soft"
                  placeholder="mitglied@example.de"
                />
              </label>
              <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Gültigkeit (Tage)
                <input
                  type="number"
                  value={ttlDays}
                  onChange={(e) =>
                    setTtlDays(Math.min(60, Math.max(1, Number(e.target.value) || 14)))
                  }
                  min={1}
                  max={60}
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-soft"
                />
              </label>
            </div>

            {result?.ok ? (
              <div className="mt-4 rounded-lg border bg-accent/40 p-3 text-xs">
                <p className="font-semibold text-success">Link erstellt</p>
                <div className="mt-2 flex items-center gap-2">
                  <code className="flex-1 truncate rounded bg-background px-2 py-1.5 text-[11px]">
                    {result.url}
                  </code>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(result.url);
                        toast.success("Link kopiert.");
                      } catch {
                        toast.error("Kopieren fehlgeschlagen.");
                      }
                    }}
                  >
                    <Copy className="size-3.5" />
                  </Button>
                </div>
                <p className="mt-2 text-muted-foreground">
                  {result.mailSent
                    ? "Per E-Mail versendet."
                    : `Versand fehlgeschlagen oder ausgelassen: ${result.mailReason ?? "siehe SMTP-Konfiguration"}.`}
                </p>
              </div>
            ) : null}
            {result && !result.ok ? (
              <p className="mt-4 text-xs text-destructive">{result.message}</p>
            ) : null}

            <div className="mt-5 border-t pt-4">
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Ausgegebene Zugänge
              </p>
              {tokens.isLoading ? (
                <p className="mt-2 text-xs text-muted-foreground">Lade…</p>
              ) : tokens.data && tokens.data.length > 0 ? (
                <ul className="mt-2 flex flex-col divide-y divide-border">
                  {tokens.data.map((t) => {
                    const st = tokenState(t);
                    return (
                      <li key={t.id} className="flex items-center gap-3 py-2 text-xs">
                        <div className="flex flex-1 flex-col">
                          <span className="font-medium">{t.sentToEmail ?? EMPTY_VALUE}</span>
                          <span className="text-muted-foreground">
                            {st.label} · gültig bis {formatDate(t.expiresAt)}
                          </span>
                        </div>
                        {st.active ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                            disabled={revoke.isPending && revoke.variables === t.id}
                            onClick={() => revoke.mutate(t.id)}
                          >
                            {revoke.isPending && revoke.variables === t.id ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Ban className="size-3.5" />
                            )}
                            Widerrufen
                          </Button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">Noch keine Zugänge ausgegeben.</p>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setOpen(false);
                  setResult(null);
                }}
              >
                Schließen
              </Button>
              <Button
                variant="outline"
                disabled={issue.isPending}
                onClick={() => issue.mutate(false)}
              >
                Nur Link erzeugen
              </Button>
              <Button disabled={issue.isPending} onClick={() => issue.mutate(true)}>
                Link senden
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
