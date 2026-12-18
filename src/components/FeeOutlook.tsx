import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Card, CardTitle } from "~/components/ui/card";
import { QueryError } from "~/components/ui/query-error";
import { Skeleton } from "~/components/ui/skeleton";
import { formatCurrency } from "~/lib/format";
import { orpc } from "~/lib/orpc";

const money = (value: number) => formatCurrency(value / 100);
const delta = (value: number) => (value > 0 ? "+" : "") + money(value);

export function FeeOutlook() {
  const [selection, setSelection] = useState<number>();
  const { data, error, refetch } = useQuery({
    queryKey: ["dashboard.feeOutlook"],
    queryFn: () => orpc.dashboard.feeOutlook(),
  });
  if (error)
    return (
      <QueryError
        title="Beiträge konnten nicht geladen werden"
        error={error}
        onRetry={() => refetch()}
      />
    );
  if (!data) return <Skeleton className="h-64" />;
  const { current, years } = data;
  const selected = years.find((y) => y.year === (selection ?? current)) ?? years[years.length - 2]!;
  const prior = years.find((y) => y.year === selected.year - 1);
  const compare =
    prior?.groups.length && !prior.warning && !selected.warning && selected.groups.length
      ? prior
      : null;
  const groups = [
    ...selected.groups,
    ...(compare?.groups ?? [])
      .filter((g) => !selected.groups.some((s) => s.art === g.art))
      .map((g) => ({ ...g, total: 0, count: 0 })),
  ];
  const max = Math.max(1, ...groups.map((g) => g.total));
  const forecast = !selected.settled;
  const peak = Math.max(1, ...years.slice(-2).map((y) => y.total));
  return (
    <Card className="min-w-0 p-4 sm:p-6 tabular-nums" role="region" aria-label="Mitgliedsbeiträge">
      <div className="flex items-center justify-between gap-2">
        <CardTitle>Mitgliedsbeiträge</CardTitle>
        <select
          aria-label="Beitragsjahr"
          className="rounded-md border bg-background px-2 py-1 text-sm"
          value={selected.year}
          onChange={(e) => setSelection(Number(e.target.value))}
        >
          {years
            .slice(1)
            .reverse()
            .map((y) => (
              <option key={y.year} value={y.year}>
                {y.year}
              </option>
            ))}
        </select>
      </div>
      <div className="my-4 grid gap-2 sm:grid-cols-2">
        {years.slice(-2).map((y) => {
          const before = years.find((b) => b.year === y.year - 1);
          return (
            <button
              key={y.year}
              type="button"
              aria-pressed={selected.year === y.year}
              onClick={() => setSelection(y.year)}
              className="rounded-lg border p-3 text-left hover:bg-muted aria-pressed:border-brand aria-pressed:bg-brand/5"
            >
              <span className="text-sm">
                {y.settled ? "Abgerechnet" : y.warning ? "Nur Soll" : "Prognose"} {y.year}
              </span>
              <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <strong className="text-xl sm:text-2xl">{money(y.total)}</strong>
                {!y.warning && !before?.warning && before?.groups.length ? (
                  <span className="text-xs">
                    {delta(y.total - before.total)} zu {y.year - 1}
                  </span>
                ) : null}
              </span>
              <span className="mt-2 flex h-2 overflow-hidden rounded bg-muted" aria-hidden="true">
                <span className="bg-brand" style={{ width: `${(100 * y.billed) / peak}%` }} />
                <span
                  className="bg-sky-500"
                  style={{ width: `${(y.settled ? 0 : 100 * y.planned) / peak}%` }}
                />
                <span
                  className="bg-amber-500"
                  style={{ width: `${(y.settled ? 0 : 100 * y.unresolvedAmount) / peak}%` }}
                />
              </span>
              {!y.settled && y.unresolvedCount > 0 && (
                <span className="text-xs">
                  Davon {money(y.unresolvedAmount)} mit ungeklärtem Zahler
                </span>
              )}
              {!y.settled && y.warning && <span className="text-xs">Prognose nicht verfügbar</span>}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <span>
          <span className="inline-block size-2.5 rounded-sm bg-brand" /> Soll {selected.year}{" "}
          <b>{money(selected.billed)}</b>
        </span>
        {forecast && !selected.warning && (
          <span>
            <span className="inline-block size-2.5 rounded-sm bg-sky-500" /> Noch abrechenbar{" "}
            <b>{money(selected.planned)}</b>
          </span>
        )}
      </div>
      {selected.settled &&
        selected.year === current &&
        !selected.warning &&
        selected.planned + selected.unresolvedAmount > 0 && (
          <details className="mt-3 rounded-md bg-muted/50 p-3 text-sm">
            <summary className="cursor-pointer font-medium">
              Mögliche Nachberechnungen: {money(selected.planned + selected.unresolvedAmount)}
            </summary>
            <p className="mt-2">
              Nach dem Jahreseinzug bleiben {money(selected.planned)} laut Vorschau prüfbar.
              Darunter können stornierte Beiträge sein. Diese Beträge sind weder im Jahresbetrag
              noch in den offenen Forderungen enthalten.
            </p>
            {selected.unresolvedCount > 0 && (
              <p>
                Weitere {money(selected.unresolvedAmount)} haben einen{" "}
                <Link to="/app/familien" className="underline">
                  ungeklärten Zahler
                </Link>
                .
              </p>
            )}
          </details>
        )}
      {forecast && selected.unresolvedCount > 0 && (
        <p className="mt-3 rounded-md bg-amber-500/10 p-3 text-sm">
          <span className="inline-block size-2.5 rounded-sm bg-amber-500" /> Die Prognose enthält{" "}
          {money(selected.unresolvedAmount)} für{" "}
          {selected.unresolvedCount === 1
            ? "einen Vertrag"
            : `${selected.unresolvedCount} Verträge`}{" "}
          mit ungeklärtem Zahler. Vor dem Beitragslauf bitte die{" "}
          <Link to="/app/familien" className="underline">
            Familienzuordnung prüfen
          </Link>
          .
        </p>
      )}
      {selected.uncertainFees > 0 && (
        <p className="mt-2 text-sm">
          Die Laufvorschau enthält {money(selected.uncertainFees)} Aufnahmegebühren für bereits
          früher abgerechnete Verträge. Die Prognose lässt sie vorsorglich weg. Bitte vor dem
          Beitragslauf prüfen.
        </p>
      )}
      {selected.warning && <p className="mt-2 text-sm text-destructive">{selected.warning}</p>}
      <dl className="my-4 grid grid-cols-2 gap-3 border-y py-3 text-sm lg:grid-cols-4">
        {(
          [
            ["Als bezahlt gebucht", selected.paid],
            ["Offene Forderungen", selected.open],
            ["SEPA vorbereitet", selected.pending],
            ["SEPA eingereicht", selected.submitted],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-semibold">{money(value)}</dd>
          </div>
        ))}
      </dl>
      {selected.returned > 0 && (
        <p className="mb-3 text-sm">
          Nach Rücklastschrift sind noch {money(selected.returned)} offen.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Zahlungen umfassen auch manuelle Buchungen und Teilzahlungen. Eingereichte Lastschriften
        sind kein bestätigter Geldeingang.
      </p>
      {compare ? (
        <div className="mt-4 text-sm">
          <strong>
            {delta(selected.total - compare.total)} gegenüber {compare.year}
          </strong>
          <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-muted-foreground">
            <span>
              Tarifwechsel ({selected.switchCount}) {delta(selected.switched)}
            </span>
            <span>Hinzugekommen {delta(selected.added)}</span>
            <span>Entfallen {delta(selected.removed)}</span>
            <span>Betragsänderungen {delta(selected.changed)}</span>
          </div>
        </div>
      ) : (
        <p className="mt-4 text-sm">Kein vollständiger Vorjahresvergleich verfügbar.</p>
      )}
      {forecast && !selected.warning && (selected.excluded > 0 || selected.conflicts > 0) && (
        <p className="mt-3 text-sm text-muted-foreground">
          Nicht berücksichtigt sind {selected.excluded} Verträge. Bei {selected.conflicts} Verträgen
          stehen mehrere Mandate zur Wahl.
        </p>
      )}
      <div className="mt-3 divide-y text-sm">
        <div className="grid grid-cols-[1fr_auto_auto] gap-3 py-2 text-xs text-muted-foreground">
          <span>Beitragsart</span>
          <span>Verträge</span>
          <span className="w-24 text-right">
            Betrag {selected.year}
            {compare && <span className="block">zu {compare.year}</span>}
          </span>
        </div>
        {groups.map((g) => {
          const prev = compare?.groups.find((b) => b.art === g.art);
          return (
            <div
              key={g.art}
              className="grid grid-cols-[minmax(0,1fr)_3rem_auto] items-start gap-3 py-2"
            >
              <div className="wrap-anywhere">
                {g.name}
                <div
                  aria-hidden="true"
                  className="mt-1 h-1 rounded bg-brand/70"
                  style={{ width: `${(100 * g.total) / max}%` }}
                />
              </div>
              <div className="text-right">{g.count}</div>
              <div className="min-w-24 text-right font-medium">
                {money(g.total)}
                {compare && (
                  <div className="text-xs font-normal text-muted-foreground">
                    {delta(g.total - (prev?.total ?? 0))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {!groups.length && <p className="py-2">Keine Beiträge für {selected.year} erfasst.</p>}
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer font-medium">Berechnung und Datenstand</summary>
        <div className="mt-2 space-y-2 text-muted-foreground">
          <p>
            Nach dem Jahreseinzug und für vergangene Jahre zählt nur das gebuchte Soll ohne Stornos.
            Bis zum Einzug und für das Folgejahr ergänzen wir die Vorschau zum 31. Dezember. Bei
            Tarifwechseln gilt der Vertrag an diesem Tag, sofern der Jahresbeitrag noch nicht
            gestellt wurde.
          </p>
          <p>
            Es gelten die heutigen Familienzuordnungen, Mandate und Abrechnungsregeln.
            Aufnahmegebühren zählen einmal. Die Prognose berücksichtigt keine künftigen Anträge oder
            Zahlungsausfälle.
          </p>
          <p>
            Der Vergleich folgt den Vertragsverläufen. Auch Sperren oder fehlende Buchungen können
            Unterschiede erklären. Die zweite Zahl je Beitragsart zeigt die Änderung zum Vorjahr.
          </p>
          {forecast && !selected.warning && (
            <p>
              Für {selected.year} berücksichtigt die Vorschau {selected.otherPayer} Verträge mit
              abweichendem Zahler. Befreiungen, Sperren oder fehlende Bankdaten können Verträge
              ausschließen.
            </p>
          )}
        </div>
      </details>
    </Card>
  );
}
