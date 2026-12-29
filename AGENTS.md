# Repository guidance

> Production runs on Vertex RKE2 via Fleet, with PostgreSQL and Redis on Longhorn and private S3-compatible object storage in Garage. The source image is verified in PR CI and copied to GHCR after merge. Railway-specific material is historical.

`AGENTS.md` is the canonical instruction file for Kontor2. Claude Code loads it
through `CLAUDE.md`. These repository-specific rules supplement the agent's
general working guidance. Read them before changing code.

## What this is

Vereinsverwaltung for SV Untereuerheim. It mirrors a legacy "Linear Webverein"
database (the `adresse` table has 200+ columns) and adds member management,
SEPA direct debit (pain.008), a dunning workflow (Mahnwesen), a member portal
with magic-link login, DSGVO tooling, reports, and snapshots.

Stack in one line: TanStack Start (Vite) + React 19, oRPC procedures, Drizzle
on Postgres, better-auth, Tailwind v4 + shadcn-style components, Bun. The
Docker image runs on Vertex through Fleet.

## Layout you actually need

- `src/routes/` -- file-based routes. `app/` is the authed app, `routeTree.gen.ts`
  is generated (never edit; run `bun run routes:regen`).
- `src/server/orpc/procedures/` -- all API logic, one file per domain. Auth is
  enforced per-procedure with `authedProc` / `vorstandProc` / `adminProc`, not
  by route guards.
- `src/server/db/schema/` -- Drizzle tables. Columns are snake_case mirroring
  Linear; exported table objects are camelCase. Secrets (IBANs, SMTP password)
  use the `encryptedText` type (`src/server/db/types.ts`) which encrypts on
  write and decrypts on read transparently, so a selected row already holds
  plaintext.
- `src/server/pdf/` -- `@react-pdf/renderer` documents (Mahnung, DSGVO-Auskunft,
  Bestandserhebung) and the `renderer.ts` wrapper.
- `src/components/forms/` -- the big member editing surface.
- `src/server/importer/` vs `src/server/archive/` -- two separate paths for the
  same Linear `.sql` dump. The importer normalises a few known tables into the
  live domain schema. The archive (`sql-analyzer.ts` + `ingest-archive.ts`,
  procedures in `procedures/archive.ts`, tables `linear_archive_*`) ingests the
  WHOLE dump generically and versioned, isolated from live data, for search and
  reverse-engineering. Both reuse the tokenizer's `parseValues`. Archive analysis
  is also exposed as `archive_*` MCP tools; archive upload is admin-only.

## Domain notes that save time

- The standalone svums app is retired. Membership entry is native only:
  `/antrag` (public), `/app/antraege` (review), approval onboards the member.
  The `svums_push` values in the `audit_source` and `import_source` enums are
  kept for historical rows; nothing writes them and no code should read them
  as an active path.
- Application approval supports per-person `personLinks` (`primary`, `partner`,
  `child:N`, `guardian`). Duplicate candidates are grouped by that same inventory.
  Keep linked records and new records in application order for references and
  notifications. Reuse a compatible active family; conflicting families, roles
  or representatives must abort the whole transaction instead of moving people.
  Linked contacts who join become members on the same record; a contact used only
  as guardian/payer stays a contact. Approval adopts the signed application's bank
  details on the payer. A changed IBAN supersedes active mandates with status
  `Ersetzt` and creates the application's signed mandate; retain previous rows.
  Audit bank changes through `diff` so only masked IBANs enter the log.
- Approval rechecks exact name and reliable birth date matches under lock.
  Shared bank accounts or email addresses never establish identity. A family
  transition needs the reviewed revision, settled current fees and unbilled
  successors in the same series. Keep superseded future rows with an exclusive
  end at their start and preserve all previous postings.
- A "member" row can be a real member (`mitglnr` set) or a legacy payer/contact
  with only an `adrNr`. Code paths fall back from `mitglnr` to `adrNr`.
- Money is summed in integer cents (`sumDecimal`) to avoid float drift. Keep it
  that way.
- Soft-delete is two flags: legacy `geloscht` and the app's `deletedAt`. Both
  must be excluded from dunning, reports, and Bestandserhebung.
- Dunning escalates per Sollstellung via `mahnstufe` (0 = not yet dunned). A run
  at level N targets postings currently at N-1. `mahnSperre` blocks a member.
- Austritt has two entry points, both writing the same cascade through
  `executeAustritt` (`src/server/domain/austritt.ts`): `cancellations.record`
  is the evidence-backed Kündigung (scan of the Austrittserklärung, receipt row
  in `member_cancellations`), `members.austritt` is the quick administrative
  entry (death, backdated correction). Never duplicate the cascade; extend the
  shared function.
- The Austrittstermin is derived, not typed: `computeCancellationDate`
  (`src/server/lib/cancellation-frist.ts`) counts the Kündigungsfrist from the
  day the written notice arrived, then rounds forward to the configured period
  end. Counting from "today" would silently push a letter recorded late into
  the next period. A deviating date is allowed but needs a reason and is
  recorded as `overridden`.
- The cancellation rule is tenant configuration, never hardcoded. SV
  Untereuerheim, § 3 Abs. 2: Kündigungsfrist aktiv, 42 Tage, Zulässiger
  Austrittstermin "Nur zum Jahresende". `tenantPolicy.cancellationDateMode`
  applies on its own; the legacy `kuendigungZumMonatsende` boolean only while
  `kuendigungsfristAktiv` is on, matching how the settings form nests it.
- Workflow evidence uploads (`attachment_kind` other than `general`) are
  validated against their magic bytes, referenced by an append-only receipt
  row, undeletable as a normal attachment and hidden from readonly users. Add
  a new kind to `EVIDENCE_ATTACHMENT_KINDS` and the rest follows.
- The public Beitritts-Antrag (`src/routes/antrag/index.tsx`) must not shift
  while typing. Build its inputs with `Field` from
  `src/components/antrag/field.tsx` (reserved helper line, validity shown as a
  green or red border via `data-field-state`, never an icon next to the label)
  and wrap anything that appears mid-form in `Reveal` (animated height; pass
  the negative gap margin as `collapsedClassName` inside `gap` containers).
  Street suggestions are a real combobox (`address-fields.tsx`) whose pure
  keyboard and highlight helpers live in `src/lib/antrag-combobox.ts`.
- Direct-debit detection: a blank `lastschrift` counts as direct debit (that is
  how Linear stored it); only `aufRechnung = 'J'` is a true invoice payer.
- Member notifications have two equal channels, not a channel and a fallback:
  `canReachByEmail` decides, and `notify-by-post.ts` renders the same
  `MailBlock[]` into a DIN 5008 letter (`templates/mitteilung.tsx`). Both land
  in `email_log`, distinguished by `channel`; a letter is `printed`, never
  `sent`, because posting it stays a human act. A workflow with its own letter
  (the Austrittsbestätigung) keeps it and records that letter as its postal
  channel instead of generating a second one.
- A new member triggers a Vorstand notice through the single
  `notifyVorstandNewMember` (`src/server/mail/send-new-member-notification.ts`),
  called post-commit by `applications.approve` and by `members.onboard` (real
  members only, never a Kontakt). It is best-effort and never throws: an
  onboarding must not fail on SMTP. `neumitgliedBenachrichtigungAktiv` switches
  it off entirely (nothing is logged then); the recipient falls back
  `neumitgliedVorstandEmail` -> `antragVorstandEmail` -> `mitgliedschaftEmail`
  -> `kontaktEmail`, and a missing one is logged as `skipped`.
- Every outbound email uses the shared `renderMail` / `sendBrandedMail` design.
  Persist the returned `bodyText`, `bodyHtml`, `messageId` and attachment names
  in `email_log`; do not rebuild a shorter archive body beside the sent one.
- `letters.review` renders a single member's contact details, active department names
  and `iban1Last4` from the tenant database. Keep the field list explicit.
  Use the printed Berlin date for departments. Entry is inclusive, exit exclusive.
  Exclude inactive departments and resolve member country codes with `formatLand`.
  Never select the full IBAN, resolve a payer or guardian, allocate a document
  number or log a delivery for this download.
- Manual letters (`letters.create`, `BriefDialog`) accept per-letter sender,
  function, contact, return-address, date and signature-space overrides through
  `manualLetterOptionsSchema`. These never update organization settings.
  `notifyByPost` preserves the resolved details in the postal history. A null
  closing suppresses the entire signature block, including personal details.
- `email_log.status = sent` only means the MTA accepted the message. A bounce
  arrives asynchronously in the configured mailbox; `emailLog.scanBounces` reads
  those DSNs (RFC 3464, parsed in `src/server/mail/dsn.ts`), flips the row to
  `bounced` and, for a permanent 5.x.x failure, stamps
  `members.emailUndeliverableAt` and raises a Wiedervorlage. Matching prefers
  the stored `messageId`; the recipient plus time window is a bounded fallback.
  A changed address clears the flag.

## Mitglieder- und Familienabläufe ab Version 5

- `memberIsCurrent` und `memberHasNumber` sind die gemeinsame Quelle für echte
  aktuelle Mitglieder. Kontakte gehören nicht in Mitgliederkennzahlen. Die
  Listenansicht startet mit `aktuell`; `alle` bedeutet alle Datensätze.
- Familien führen Zahler und Sorgeberechtigte. `isGuardian` ist unabhängig von
  der Hauptrolle; `guardianMemberId` bestimmt den Hauptempfänger für Kinder.
  Altbeziehungen bleiben Herkunftsnachweise, ihre normalen Schreibwege sind
  deaktiviert. Die bestätigte Bestandsübernahme unter Familien prüft einen
  Hash und überspringt widersprüchliche Fälle. Siehe `docs/membership-workflows.md`.
- Tarifwechsel laufen über `contractSwitch.preview` und `.commit`. Ein
  `seriesId` verbindet Vorgänger und Nachfolger. Das Vertragsende beim Wechsel
  ist exklusiv, der Nachfolger beginnt am selben Tag. Ein bereits gestellter
  Jahresbeitrag eines Vorgängers blockiert eine zweite Sollstellung im Verlauf.
- `memberConversion` korrigiert nur unbelastete Fehlanlagen. Austritts-,
  Vertrags-, Abteilungs- und Finanzhistorie blockieren die Konvertierung.
  `previousMemberNo` hält die alte Referenz suchbar; Portalzugänge werden beendet.
- Geburtstagserinnerungen starten deaktiviert und laufen montags nach
  Europe/Berlin. Reservierung je Woche und Empfänger verhindert Mehrfachversand
  auch über mehrere Instanzen. Keine automatische Wiederholung nach unklarem
  SMTP-Ausgang; Details und Grenzen stehen in `docs/membership-workflows.md`.

## Ehrungsstufen

`STANDARD_JUBILAEEN` in `src/lib/ehrungen.ts` ist die gemeinsame Quelle für
Oberfläche und Standardbericht: ab 25 Jahren alle fünf Jahre bis zur
bestehenden API-Grenze von 150 Jahren. Keine zweite Standardliste pflegen.
Eine leere Filterauswahl in der Oberfläche zeigt keine Ergebnisse und sperrt
den CSV-Export; die API behält ihre Standardwerte bei weggelassenen Filtern.

Für den SVU erzeugt die Ehrungsliste Jubiläumsurkunden vor der Verleihung ohne
Ehrungsvermerk. Der Druck verwendet dieselben Auswahlregeln wie der Bericht.
Die Vorlage enthält nur Wappen und Schmuckband, keine eingescannte Unterschrift.

## Readiness

- `/api/live` checks only that the HTTP server can respond. Keep it independent
  of database, Redis and PDF readiness so dependency outages do not restart the app.
- `/api/health` returns 200 only when the primary and control databases, Redis
  and PDF renderer pass; otherwise 503. Dependency checks repeat on every run,
  concurrent requests share one run, and probes have a five-second deadline.
  Only a successful PDF runtime probe is cached. Responses contain booleans,
  never connection details, and use `Cache-Control: no-store`.
- S3 reachability remains a startup preflight check. Readiness does not validate
  every tenant database, schema compatibility, authenticated workflows or mail delivery.
- Better Auth secondary storage requires atomic `getAndDelete` and `increment`.
  Counter expiry is set only at creation. Keep all Better Auth packages aligned.
  ioredis uses explicit RESP2 in runtime and startup probes.

LFIO is retired. Do not restore its telemetry reporter or per-request sample
buffer. Readiness, startup S3 checks, snapshots, and application logs operate
independently of the former external telemetry service.

## MCP setup

- Codex setup text lives in `src/lib/mcp-setup.ts`. Use native Streamable HTTP
  with `http_headers["x-api-key"]` in user-level Codex config, respecting
  `CODEX_HOME`. Server names include the host to keep tenant connections apart.
- Complete API keys for setup stay in component state only. Never persist them
  in browser storage or query caches. A saved key cannot be retrieved again.
- Official Codex config reference: https://learn.chatgpt.com/docs/extend/mcp?surface=cli

## Local service versions

- Development, integration CI and production-image smoke tests use PostgreSQL 18
  and Redis 8. PostgreSQL 18 mounts `/var/lib/postgresql`, with its default
  versioned PGDATA underneath, including tmpfs mounts in CI and tests.
- Development uses `pgdata18`; the old `pgdata` volume is deliberately preserved.
  Existing development data needs dump/restore, never an in-place image swap.
  See `docs/local-dev.md`. Production database services are managed separately.

- Host development PostgreSQL uses `127.0.0.1:5434`, tests use 5433, and the
  machine's PostgreSQL on 5432 is independent. `scripts/dev.ts` waits for services
  and bucket setup, then migrates with the local environment from `dev-env.ts`.
  `dev` and `dev:serve` use the same local connections; `PORT` also determines its auth
  origin. These helpers preserve APP_SECRET and do not rewrite `.env`.

## Commands

- `bun run verify` -- typecheck + biome ci + tests + build. Run before pushing.
- `bun run test` runs Vitest. Unit tests live in `tests/` (mirroring `src/`);
  the config only globs `tests/**`, so a test placed next to its source under
  `src/` will NOT run in CI. Put unit tests in `tests/`.
- `bun run test:int` -- integration tests against a real Postgres + Redis.
  Needs Docker: brings up `docker-compose.test.yml` (tmpfs, ports 5433/6380),
  applies migrations, runs `tests/integration/**` with the test env wired in
  (`scripts/test-db.ts`). `test:db:up` / `test:db:down` manage the stack by
  hand. Integration tests are excluded from the fast suite and self-skip unless
  `DATABASE_URL` points at `svuwv_test`; CI runs them as a separate job with
  service containers.
- `bun run test:browser` runs isolated shared-UI regressions in Chromium without
  a database or app server. Install the browser with `bunx playwright install chromium`.
  Modal focus setup belongs in `useModalFocus`; inline callbacks and loading
  updates must not restart initial focus or restore focus while the dialog is open.
- `bun run typecheck`, `bun run check` (biome autofix).
- `bun run db:generate` -- generate a migration from schema changes. Commit the
  SQL file; never hand-edit generated migrations. `db:migrate` applies them.
- `bun run routes:regen` -- regenerate the route tree after adding routes.

## Version release protocol (do not skip)

This app ships its own in-app changelog. The single source of truth is
`src/lib/release-notes.ts`; the sidebar chip, the login/setup footer, and the
"Versionshinweise" dialog all read from it, and `CURRENT_VERSION` is derived
from `RELEASES[0].version`.

If your change is observable by a user, in the SAME PR you must:

1. Add an entry to the TOP of `RELEASES` (newest first), or add a `change` to
   the current top entry if it is still unreleased. Write `description` in
   German UI tone: short, direct, no marketing words, no em-dashes or en-dashes.
2. Bump the version with semver: `patch` for fixes, `minor` for non-breaking
   features, `major` for anything needing operator action (env, migration,
   re-import).
3. Keep `package.json` `version` equal to `RELEASES[0].version`. They must match.

Pure internal refactors may fold into a `patch` entry with category `internal`,
but the version should still move so the change stays traceable. Do not let a
feature PR merge without a release entry. That is the mistake that left the
changelog stuck at 0.4.0 while many features shipped.

## House style reminders (from the global file, worth repeating)

- No em-dashes or en-dashes anywhere in UI copy. Use a period or two sentences.
- Empty/unknown values in display contexts render as the `EMPTY_VALUE` glyph
  (`—`) from `~/lib/format` (the one deliberate dash exception). Never use
  `k.A.`, `-`, `?`, `n/a`, or a blank string for a rendered missing value. Use
  `orEmpty()` for plain strings. Form input defaults (`?? ""`) are fine; this
  rule is about rendered output.
- Use the typographic ellipsis `…`, not three dots `...`, in UI copy.
- PostgreSQL `numeric` values arrive as fixed-scale strings such as
  `96.00000000`. Use `formatCurrency` for money displays and
  `formatDecimalInput` when hydrating editable fields or hints. Do not trim
  precision in storage, calculations, APIs, or exports.
- Icons via `lucide-react`, never emojis.
- Icon-only buttons need an `aria-label` (a `title` tooltip is not an
  accessible name).
- German UI copy: short, direct, human. No "leverage", "seamless", "robust".
- Mail copy has two audiences and must address the right one. Member-facing
  mail (Bankbestätigung, Portal, Antrag, Mahnung, Rundschreiben) is the club
  writing to a person: never call the admin system "Ihre Vereinsverwaltung"
  there, and name the topic in the `subline` ("Bankverbindung", "Offene
  Beiträge"). Verwaltungs-facing mail (Benutzer-Einladung, Passwort-Reset,
  Test-Mail) may talk about the Vereinsverwaltung, because the recipient works
  in it. A notice the club sends to itself passes `closing: null` so it does
  not sign off to itself.
- Errors from procedures use `ORPCError` with uppercase codes, never plain
  `Error`.

## Maintaining this file

Public screenshots belong in `docs/screenshots/` and must use an isolated
demo instance with synthetic members and financial data. Label them as demo
data in the README; never publish production records or credentials.

Update this file when verified repository behavior changes. Keep it concise and
move detailed explanations to `docs/`. Keep `CLAUDE.md` as the compatibility
import unless Claude-specific guidance is genuinely required.

## Analytics privacy

public/analytics-consent.js gates both Umami scripts behind an explicit choice.
Keep it consistent with the same asset in the other managed websites. Reject
and withdraw must stop requests, including beacon/keepalive sends. The loader
honors DNT/GPC, excludes query-bearing and authenticated routes, and strips
individual event data and titles. Server-side strict masking and replay limits
are managed by the active Vertex Umami configuration. Never rely on recorder
data-mask-level attributes. Keep the site's privacy notice and providers aligned.

API route modules enter the client route tree. Wrap exported handlers with
createServerOnlyFn and load server dependencies inside that boundary. A static
readiness import previously pulled postgres into the browser and prevented
hydration. The analytics browser suite imports the actual built client graph
to catch this class of regression, so build before running that suite.

## Runtime memory mode

Production server commands pass `bun --smol` explicitly. Keep this scoped to
the long-lived server process; do not set global `BUN_OPTIONS` for builds,
installs or migrations. Preserve readiness and background work when measuring
memory savings. Removing the runtime flag is the rollback.

## Scoped dependency compatibility

The `@esbuild-kit/core-utils>esbuild` override is parent-scoped. Its regression
test checks both synchronous CommonJS and asynchronous ESM transforms used by
Drizzle Kit. Keep the override scoped and validate schema loading and migrations
when changing it. Nested overrides require a Bun version that supports lockfile
version 3; CI and production must use a compatible runtime.
`exceljs>uuid` preserves the CommonJS UUID v4 call used by ExcelJS. Its test
generates UUID-backed conditional formatting and reopens the actual XLSX file.
`bunx drizzle-kit export --sql` validates loading the actual TypeScript schema
without connecting to a database; run it alongside the transform regression
tests after changing this loader override.

## Membership draft privacy

Browser drafts exclude account holder, IBAN, BIC, bank name and signature.
Remove the old v1 draft on mount. Restored drafts stop at the SEPA step so bank
details and signature are entered again before submission. Keep bank data in
component state only until the explicit application submission.

## Main-only branch lifecycle and security reporting

`main` is the only retained local and remote branch for this active
repository. Temporary PR branches are allowed only while work is in progress.
Keep required checks and branch protections; never bypass them to avoid a branch.
Before finishing, merge validated work, delete the remote and local task branches,
remove clean worktrees created for the task, and verify that only `main` remains
with `git ls-remote --heads origin` and `git for-each-ref refs/heads`.

If a task cannot safely merge, preserve commits in a verified Git bundle outside
the checkout and save staged, unstaged and untracked changes. Detach any retained
worktree before deleting its task branch, and report the unfinished work and
recovery location. Never discard unrelated changes, retain an `archive/` branch,
or modify an archived repository to satisfy cleanup. A later explicit owner
instruction can retain a branch.

Follow `SECURITY.md` for vulnerability reports. Keep reports private and omit
credentials, production records and personal data from public issues and commits.

## Production security gates

PR CI builds one linux/amd64 OCI archive from the merge ref. Smoke and Trivy
jobs load the same artifact by ID and verify the manifest and image config.
The vertex job name records the PR, base, tree, digest and artifact ID. Rerun
all jobs together for a new attempt. PR jobs have no publication permissions.
Only merged same-repository PRs may publish. Review fork contributions on a
same-repository branch. The publisher copies the exact OCI digest without
executing the candidate. A manual dispatch on main retries publication within
seven days. Fleet independently verifies the CI workflow blob, so stage its
new blob in vertex-fleet before merging CI edits. Keep strict PR protection,
CodeQL rules and scheduled scans. Do not add a main push build.
Container security builds the production image and scans OS and library packages.
Retain the complete report. Fixable HIGH/CRITICAL findings block delivery;
findings without a listed fixed package for the current distribution remain visible and require explicit review. Do not add
blanket scanner ignores or weaken these gates to make a release pass.

## Runtime package pruning

`scripts/prune-runtime-packages.sh` runs only during image construction, after
all native packages are installed. Its simulated purge accepts only an explicit
package allowlist and keeps dpkg dependencies valid. Do not add forced dependency
removal, delete package metadata or hide scanner findings. Keep shell/coreutils,
CA certificates and required C/C++ libraries. CI verifies the pruned image as its
non-root user; exercise the real PDF/image tools and startup workflows before
merging. Rebuild images for package updates, never mutate a running deployment.

## Geplante Beiträge im Online-Antrag

`organization_settings.application_fee_schedule` enthält optional Datum,
Beiträge, Altersgrenzen und explizite Beitragsarten je Antragsrolle. Auswahl
über `applicationFeeSettings` nach Europe/Berlin, ohne Cronjob. Ohne geplante
Zuordnung gilt die geplante Staffel, kein alter Rollen-Tarif. Vorschau und
Einreichung verwenden dieselbe Auswahl; gespeicherte Anträge behalten ihren
Betrag. Der Server prüft den vom Formular bestätigten Betrag erneut.
Nach einem fälligen, eingereichten regulären Lauf mit Positionen beginnt die
Beitragspflicht für Neuaufnahmen erst im Folgejahr. Der aktuelle Tarif gilt
ab Eintritt. Das Feld `contracts.firstBillingYear` begrenzt Beitragslauf
und Prognose unabhängig vom Vertragsbeginn. Null erhält das bisherige Verhalten.
Tarifwechsel übernehmen die Grenze und verwenden den geplanten Nachfolger.

## Beitragsprognose

`dashboard.feeOutlook` nutzt für Vorstand und Admin die schreibgeschützte
Beitragsvorschau im selben Datenbankstand wie die Sollstellungen. Vergleiche
folgen der Vertragsserie, nicht dem Zahler. Bei `eingezogen` enthält
`paidAmount` bereits den Einzugsbetrag. Im Dashboard zählt er einmal als bezahlt.
Für Rendant bleiben `paid` (übrige Zahlungen) und `submitted` (eingezogen)
überschneidungsfrei. Vorbereitete Einzüge zählen nicht als bezahlt.
Nur die Prognose darf Beiträge mit ungeklärtem Zahler als Schätzung ausweisen.
Sie zählen nach Prüfung der Sollstellungen und Sperren zum Jahresbetrag,
aber nie als abrechenbar. Beitragslauf und Mahnwesen bleiben strikt.

Nach dem fälligen regulären Einzug gilt für Jahresbetrag und Vergleich nur
das gebuchte Soll. Mögliche Nachberechnungen bleiben separat. Die Schnittstelle
`/api/rendant` liefert nur Jahressummen in Cent für `svu.kontor2.com`.
`SVU_REVENUE_KEY` ist ein eigener, mit Rendant geteilter Laufzeitschlüssel.

## Online application delivery

Keep the random submission ID across retries and draft reloads. A replay must
return the original receipt without issuing another token. The application,
file references, encrypted receipt and per-recipient jobs commit together.
Only new submissions enqueue mail. Never seed jobs from historical failures.
Run workers with the tenant keyring. Retry only proven pre-delivery failures
or explicit temporary rejections. An interrupted SMTP handoff needs review.
On Edge, mail.pdcd.net uses TCP 465 and 993 plus local DNAT to 10465 and
10993 on the three mail frontends. Verify with TLS and transporter.verify().
