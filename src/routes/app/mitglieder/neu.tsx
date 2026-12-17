import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Check, Loader2 } from "lucide-react";
import { useState } from "react";
import {
  buildPatch,
  EMPTY_STAMM,
  MemberStammdatenForm,
  type StammdatenValues,
} from "~/components/forms/MemberStammdatenForm";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { toast } from "~/components/ui/toaster";
import { cn } from "~/lib/cn";
import { formatDate, formatDecimalInput } from "~/lib/format";
import { orpc } from "~/lib/orpc";

export const Route = createFileRoute("/app/mitglieder/neu")({
  component: NewMemberPage,
});

type Step = "stamm" | "verein";

function NewMemberPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [kind, setKind] = useState<"member" | "kontakt">("member");
  const isKontakt = kind === "kontakt";
  const [step, setStep] = useState<Step>("stamm");
  const [stamm, setStamm] = useState<StammdatenValues>(EMPTY_STAMM);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Step 2 state.
  const [selectedAbt, setSelectedAbt] = useState<string[]>([]);
  const [beitragOn, setBeitragOn] = useState(false);
  const [art, setArt] = useState<number | "">("");
  const [betrag, setBetrag] = useState("");
  const [sepaOn, setSepaOn] = useState(false);

  const abteilungen = useQuery({
    queryKey: ["members.abteilungenList"],
    queryFn: () => orpc.members.abteilungenList(),
  });
  const feeTypes = useQuery({
    queryKey: ["feeTypes.list"],
    queryFn: () => orpc.feeTypes.list(),
  });

  const terms = useQuery({
    queryKey: ["members.admissionTerms"],
    queryFn: () => orpc.members.admissionTerms(),
    enabled: beitragOn,
  });
  const upcoming =
    terms.data &&
    (!stamm.eintritt ||
      Number(stamm.eintritt.slice(0, 4)) === Number(terms.data.start.slice(0, 4)) - 1)
      ? terms.data
      : null;
  const mut = useMutation({
    mutationFn: () => {
      const eintritt = stamm.eintritt.trim() || null;
      const beitragArt = beitragOn && art !== "" ? Number(art) : null;
      const beitragArtName =
        beitragArt != null
          ? (feeTypes.data?.find((f) => f.art === beitragArt)?.bezeichnung ?? null)
          : null;
      return orpc.members.onboard({
        kind,
        patch: buildPatch(stamm, "") as never,
        abteilungen: selectedAbt.map((id) => ({ abteilungId: id, eintrittsdatum: eintritt })),
        contract:
          beitragArt != null
            ? {
                art: beitragArt,
                artName: beitragArtName,
                betrag: betrag.trim() || null,
                vertragBegin: eintritt,
              }
            : null,
        sepa: sepaOn ? {} : null,
      });
    },
    onSuccess: async (result) => {
      await qc.invalidateQueries({ queryKey: ["members.list"] });
      toast.success(isKontakt ? "Kontakt angelegt." : "Mitglied angelegt.");
      navigate({
        to: "/app/mitglieder/$mitgliedsnummer",
        params: { mitgliedsnummer: result.ref },
      });
    },
    onError: (e: unknown) => {
      setErrorMessage(e instanceof Error ? e.message : "Anlage fehlgeschlagen.");
    },
  });

  // Ein Kontakt hat keine Vereinsdaten (kein Beitrag, keine Abteilung). Er wird
  // direkt aus den Stammdaten angelegt, ohne zweiten Schritt.
  const kontaktMut = useMutation({
    mutationFn: (values: StammdatenValues) =>
      orpc.members.onboard({
        kind: "kontakt",
        patch: buildPatch(values, "") as never,
        abteilungen: [],
        contract: null,
        sepa: null,
      }),
    onSuccess: async (result) => {
      await qc.invalidateQueries({ queryKey: ["members.list"] });
      toast.success("Kontakt angelegt.");
      navigate({
        to: "/app/mitglieder/$mitgliedsnummer",
        params: { mitgliedsnummer: result.ref },
      });
    },
    onError: (e: unknown) => {
      setErrorMessage(e instanceof Error ? e.message : "Anlage fehlgeschlagen.");
    },
  });

  function toggleAbt(id: string) {
    setSelectedAbt((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          to="/app/mitglieder"
          search={() => ({}) as never}
          className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> Zurück zur Liste
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">
          {isKontakt ? "Neuer Kontakt" : "Neues Mitglied"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {isKontakt
            ? "Ein Kontakt ist kein Mitglied (z. B. ein Zahler). Die Kontaktnummer wird automatisch vergeben."
            : "Die Mitgliedsnummer wird automatisch vergeben."}
        </p>
      </div>

      {step === "stamm" ? (
        <div className="flex items-center gap-1 self-start rounded-lg border border-border bg-card p-0.5 text-sm">
          {(
            [
              ["member", "Mitglied"],
              ["kontakt", "Kontakt"],
            ] as const
          ).map(([val, lbl]) => (
            <button
              key={val}
              type="button"
              onClick={() => setKind(val)}
              className={cn(
                "rounded-md px-3 py-1.5 font-medium transition-colors",
                kind === val
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {lbl}
            </button>
          ))}
        </div>
      ) : null}

      {isKontakt ? null : <StepIndicator step={step} />}

      {step === "stamm" ? (
        <MemberStammdatenForm
          initial={stamm}
          variant={kind}
          submitting={isKontakt ? kontaktMut.isPending : false}
          submitLabel={isKontakt ? "Kontakt anlegen" : "Weiter"}
          errorMessage={isKontakt ? errorMessage : null}
          onCancel={() => navigate({ to: "/app/mitglieder", search: () => ({}) as never })}
          onSubmit={(values) => {
            setStamm(values);
            if (isKontakt) {
              setErrorMessage(null);
              kontaktMut.mutate(values);
            } else {
              setStep("verein");
            }
          }}
        />
      ) : (
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Abteilungen</CardTitle>
            </CardHeader>
            <CardContent>
              {abteilungen.data && abteilungen.data.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {abteilungen.data.map((a) => {
                    const active = selectedAbt.includes(a.id);
                    return (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => toggleAbt(a.id)}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors",
                          active
                            ? "border-primary bg-primary/10 text-foreground"
                            : "border-border text-muted-foreground hover:border-ring/40",
                        )}
                      >
                        {active ? <Check className="size-3.5 text-primary" /> : null}
                        {a.name}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Keine Abteilungen vorhanden.</p>
              )}
              <p className="mt-3 text-xs text-muted-foreground">
                Eintrittsdatum entspricht dem Vereinseintritt aus Schritt 1.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Beitrag</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <Switch
                id="onboard-beitrag"
                checked={beitragOn}
                onChange={(e) => setBeitragOn(e.target.checked)}
                label="Beitrag/Vertrag anlegen"
                description="Optional. Kann auch später hinzugefügt werden."
              />
              {beitragOn ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    {upcoming && (
                      <p className="text-sm">Beitragsbeginn am {formatDate(upcoming.start)}</p>
                    )}
                    <Label htmlFor="onboard-art">Beitragsart</Label>
                    <select
                      id="onboard-art"
                      value={art}
                      onChange={(e) => {
                        const next = e.target.value === "" ? "" : Number(e.target.value);
                        setArt(next);
                        setBetrag(
                          formatDecimalInput(feeTypes.data?.find((f) => f.art === next)?.betrag1),
                        );
                      }}
                      className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                    >
                      <option value="">Bitte wählen</option>
                      {upcoming && (
                        <optgroup label="Tarife ab Jahresbeginn">
                          {feeTypes.data
                            ?.filter((f) => upcoming.arts.includes(f.art))
                            .map((f) => (
                              <option key={f.art} value={f.art}>
                                {f.bezeichnung ?? `Art ${f.art}`}
                              </option>
                            ))}
                        </optgroup>
                      )}
                      {feeTypes.data
                        ?.filter((f) => !upcoming?.arts.includes(f.art))
                        .map((f) => (
                          <option key={f.art} value={f.art}>
                            {f.bezeichnung ?? `Art ${f.art}`}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="onboard-betrag">Betrag (EUR)</Label>
                    <Input
                      id="onboard-betrag"
                      inputMode="decimal"
                      placeholder="z. B. 60,00"
                      value={betrag}
                      onChange={(e) => setBetrag(e.target.value)}
                    />
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>SEPA-Lastschrift</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <Switch
                id="onboard-sepa"
                checked={sepaOn}
                onChange={(e) => setSepaOn(e.target.checked)}
                label="SEPA-Mandat anlegen"
                description="Legt ein Mandat an. Die Bankverbindung stammt aus den Stammdaten in Schritt 1."
              />
            </CardContent>
          </Card>

          {errorMessage ? <p className="text-sm text-destructive">{errorMessage}</p> : null}

          <div className="flex justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setStep("stamm")}
              disabled={mut.isPending}
            >
              Zurück
            </Button>
            <Button
              type="button"
              onClick={() => {
                setErrorMessage(null);
                mut.mutate();
              }}
              disabled={mut.isPending}
            >
              {mut.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
              {isKontakt ? "Kontakt anlegen" : "Mitglied anlegen"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function StepIndicator({ step }: { step: Step }) {
  const steps: { key: Step; label: string }[] = [
    { key: "stamm", label: "Stammdaten" },
    { key: "verein", label: "Vereinsdaten" },
  ];
  const activeIndex = steps.findIndex((s) => s.key === step);
  return (
    <div className="flex items-center gap-3">
      {steps.map((s, i) => (
        <div key={s.key} className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "flex size-6 items-center justify-center rounded-full text-xs font-semibold",
                i <= activeIndex
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground",
              )}
            >
              {i < activeIndex ? <Check className="size-3.5" /> : i + 1}
            </span>
            <span
              className={cn(
                "text-sm",
                i === activeIndex ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {s.label}
            </span>
          </div>
          {i < steps.length - 1 ? <div className="h-px w-8 bg-border" /> : null}
        </div>
      ))}
    </div>
  );
}
