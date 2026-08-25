# Database Module — Module-Scoped Rules

Deep rules for working inside `src/modules/Database/` (and code that builds on it — transactions, the query builder, the ORM land here). **Additive**: every root rule file still applies in full; this file carries the Database-only depth so the root rules stay lean. The user-facing contract lives in `docs/database/`.

## Layering — everything stands on the IR

```
Sql/        compilers (RawSqlCompiler, TaggedSqlCompiler, SqlLexer, dialects)
Drivers/    DatabaseDriver / DriverConnection contracts + Postgres implementation
Pool/       ConnectionPool, PooledConnection, AcquireQueue
(root)      DatabaseManager, DatabaseConnection, DB, Internal/ wiring
```

- **The `Sql/` layer is pure** — input → `CompiledStatement` (`{ text, parameters }`), no I/O, no framework state. `PendingQuery` executes only through the executor callback injected by `DatabaseConnection`; never give the Sql layer a pool or driver reference.
- **`CompiledStatement` is the seam every later phase builds on.** The query builder emits it; transactions run it; nothing bypasses it to hand raw strings to a driver (the one exception, `unsafeRaw`, goes through `executeRaw` deliberately and is named for it).
- Higher layers depend downward only: wiring → Pool → Drivers → Sql types. `Sql/` imports nothing from `Pool/` or `Drivers/`.
- **The `…Returning` append rule keys on the TOP-LEVEL returning token** — `SqlLexer` tracks parenthesis depth and only a depth-zero `returning` counts as the statement's own, so a CTE body's `returning` never suppresses the outer append (`with moved as (delete … returning *) insert …` gets its rows back). Pinned at lexer, compiler, integration, and live tiers; never regress this to an anywhere-in-the-text check.

## pg containment (the Luxon rule, second instance)

- `Drivers/Postgres/Internal/PgClientAdapter.ts` is the ONE file in the framework that imports `pg`. `tests/Unit/PgImportContainment.test.ts` enforces it anti-vacuously — extend the adapter rather than importing `pg` elsewhere, and never add the exemption list to.
- New driver-level behaviour goes through the `DatabaseDriver` / `DriverConnection` contracts, keeping the future-MySQL seam real.
- **`execute()` pins `queryMode: 'extended'` — never remove it.** pg's per-query heuristic (`requiresPreparation()` ends with `values.length > 0`) would route zero-parameter text down the SIMPLE protocol, where the server permits statement stacking and answers multi-statement text with an ARRAY of results. Under the pin the server itself rejects stacked text (SQLSTATE 42601, nothing executes) — single-statement enforcement is the SERVER's, by protocol; never add a client-side SQL-splitting guard to the real path. The fake mirrors the rejection via `SqlScanResult.hasStatementSeparator` (guard BEFORE script matching, same 42601 shape) so fake suites can't assert stacked behaviour that is impossible live. `executeRaw` is the one deliberate simple-protocol, multi-statement surface. Pinned at adapter-unit (outgoing query config), contract (both implementations, rejection + trailing-semicolon legitimacy) and live (SQLSTATE + the no-leak side-effect probe) tiers.

## Value domain and type map

- `DatabaseValue` deliberately excludes `undefined` — `null` is SQL NULL. Every path (named values, positional elements incl. holes, tagged interpolations) rejects `undefined` loudly with `SqlCompilationError`. Never soften this.
- **Precision pins are contract**: `int8` and `numeric` arrive as strings; the pinned OID table in `PgTypeParsers` exists so a pg upgrade cannot silently change shapes. Temporal/bytea/array types deliberately delegate to pg's parsers — do not "complete" the pinned table without that trade-off in mind. Changes here must update `docs/database/values-and-types.md` and the type-map tests (unit + live).
- **Every JSON path into a row is prototype-safe — never weaken it.** Scalar `json` / `jsonb` parse through `PrototypeSafeJson` (`voltis/utilities` — the framework's ONE pollution guard; new JSON boundaries adopt it, never bare `JSON.parse`) with the STRIP action, and the delegated `json[]` / `jsonb[]` parses are wrapped by the adapter via `PgTypeParsers.JSON_ARRAY_OIDS` + `sanitiseParsedJson`. Strip, not reject, is deliberate: a planted document must not make its row unreadable, and with the own `__proto__` / `constructor.prototype` keys removed there is nothing for a later userland merge to detonate. Pinned at utility, parser-unit, adapter-wiring, and live tiers.
- Row generics are a typed lens, never validation — do not add runtime shape checking to the read path.

## Routing and sticky — the invariants

- Priority is fixed: **explicit pin > operation's write nature > sticky > read**. New operations slot into this list; they do not reorder it.
- **Tagged templates are never parsed to guess intent** — every tagged statement is write-natured, zero interpolations included, and being write-natured it also FLAGS sticky when it routes to the write side: one unpinned `` sql`select …` `` moves the invocation's later plain reads onto the primary. Deliberate, documented (read-write-splitting.md + tagged-templates.md) and pinned in the routing integration suite — never "fix" it by not flagging templates. The `read` pin is the sanctioned opt-down and opts out of the flag too. Do not add SQL-text sniffing to routing, ever.
- Sticky flags **at routing time, on the write attempt** — and only when `naturalSide === Write && chosenSide === Write` (a write pinned to read does not flag; a failing write still does — the safe direction). Per connection name, per request-scope frame; frameless is a designed no-op. State lives in `DatabaseRequestState` resolved through the active frame's store — never on the singleton connection objects.
- Pinned views (`read` / `write`) are memoised and share pools/router/state with their parent — a view is a pin, never a second connection.

## Honest results

- `insert` / `update` / `delete` return `affectedCount ?? 0` (their contract is numeric); `statement()` and `affected()` are the honest `number | null` surfaces. `DriverQueryResult.affectedCount` stays `number | null` — absence never encodes meaning.
- `scalar()` / `value()` throw `EmptyResultError` on zero rows AND on a zero-column row; a genuine SQL NULL is a value and returns `null`. "First column" is read via `DriverQueryResult.columnNames[0]` — the driver-reported projection order — NEVER `Object.values(row)[0]` (object keys reorder integer-like names). `columnNames` is contract on every driver result (the contract suite pins order fidelity on fake and Postgres alike).
- Duplicate column names collapse in row objects (last occurrence wins). For ROW reads that is a **documented edge** — `select a.*, b.*` is everyday join SQL; never bolt a guard, a warning, or key-renaming onto it. The SINGLE-VALUE reads **enforce** it: a first column whose name recurs in the projection throws `AmbiguousColumnError` (the collapsed cell is unrecoverable; answering would deliver the wrong column), and duplicates elsewhere never trip the guard. Both `scalar()` and `value()` read through `Internal/SingleValueExtractor` — the one owner of these rules; never reimplement the first-cell read at a call site.
- `PendingQuery` is lazy, single-flight, and memoises its outcome **including rejection** — a failed write is never re-run by a second consumption. Consumption failures are always async rejections, never sync throws.

## Redaction — security invariants (never weaken)

- **VOLTIS never adds parameter VALUES** to any error message, log message, or log context — statement text + parameter COUNT only. The one documented, pinned exception is not Voltis's conduct: the server's PRIMARY message is embedded verbatim in `QueryExecutionError`, and for the 22xxx input-syntax family Postgres quotes the offending bound value in it (docs, both docblocks and the `(values withheld by Voltis)` suffix are scoped to this — do not "restore" the old absolute claim, and do not try to sanitise server text: it is localised and quoting patterns are not parseable).
- **A slow `unsafeRaw` withholds its statement text from the slow-query log** (`UNSAFE_RAW_SLOW_LOG_TEXT`) — its text IS its values. Every other verb logs text + count.
- **Error classification never reads message text when a code exists** (`PgErrorTranslator`'s evidence ladder): a bound value can BE a connection phrase, so the phrase fallback is reachable only for pg's genuinely code-less socket-loss errors. A present SQLSTATE terminates classification by family alone.
- **Connection targets render redacted** (`postgres://user:***@host:port/db`) via `ConnectionTargetDescriber` — the only sanctioned way to print a target. `ResolvedConnectionTarget` holds the live password: never log or stringify one directly.
- The raw driver error rides `cause` for programmatic inspection; log serialisation reads the redacted fields, never `cause` internals.
- URL-resolution errors name the component (`username` / `password` / `database name`), never echo its value.

## Pool invariants

- **Heal at the boundaries, never mid-flight**: dead/expired connections are destroyed at acquire and release; an in-flight query is never interrupted by pool housekeeping.
- **Ownership is total, and leaving a container is the claim.** Every owned connection is in exactly one of `idleConnections` / `inUseConnections` / `checkingOutConnections` at all times; `currentSize()` counts all three, so no path may read the pool's size across an `await` it hasn't accounted for. Whichever path REMOVES a connection from its container (a boolean-returning `removeFromIdle`, a `Set.delete` that returned `true`) owns its teardown or hand-off — a failed removal means someone else claimed it: `continue`, never destroy. Every loop that awaits per element re-checks `hasBeenDrained` per iteration. New pool code follows this rule before any other.
- **`acquireTimeoutMs` is the real ceiling on one acquire** — queue waits are timer-bounded, creations race the caller's (or served waiter's REMAINING) window via `createConnectionWithinBudget`, and the driver-level `connectTimeoutMs` on the resolved target is defence in depth beneath it. A creation outliving its caller settles in the background (`absorbCreationSettlingLate`): served to the next waiter, parked idle, or closed after a drain — never leaked, never floated unhandled.
- `min` is a maintained floor **after first use** — never a boot-time warm-up. Idle reuse is LIFO; waiting is FIFO; replacement creations are attributed to the head waiter (its failure rejects that waiter, never vanishes into a log).
- The reaper is ONE unref'd interval per pool — it must never hold the process open (the one-shot natural-exit story depends on it). Maintenance failures go through the required `reportMaintenanceFailure` callback (wired to `Database`-channel warns) — never swallowed.
- Drain closes are shutdown, not eviction — they do not increment `evictedTotal`. The drain's grace is ONE shared window over `inUse + checkingOut` collectively — and ONE window fleet-wide: `DatabaseManager.shutdown()` drains every instantiated pool CONCURRENTLY under `database.shutdownDrainGraceMs` (default via `DEFAULT_DRAIN_IN_USE_GRACE_MS`), clamped to the `ShutdownBudget` the shutdown hook receives minus `DRAIN_BUDGET_MARGIN_MS` (warn when the clamp bites). The drain must never be the step the shutdown watchdog names. `shutdown()` is idempotent and touches instantiated pools only; after it, `connection()` refuses EVERY name at the door with `DatabaseClosedError` — late work must never build fresh, never-drained pools.
- `PoolStats.size` is always exactly `idle + inUse + checkingOut`; `creating` claims capacity against `max` without counting into `size`. Keep that arithmetic honest in any stats change.

## Config and validation

- The three required keys (`database.default`, `database.connections`, `database.bootCheck`) fail loud in order; `bootCheck` has NO framework default — the template's `'warn'` is the file's choice, not a fallback. Never add a code fallback.
- `shutdownDrainGraceMs` is validated twice, on purpose: the validator bounds its domain (non-negative safe integer; 0 legal), and the module's `boot()` hook rejects an EXPLICIT value ≥ the resolved `app.shutdown.timeoutMs` (cross-namespace, so it needs the merged tree). The framework DEFAULT never fails that check — a default must not brick a boot because another namespace was legally tuned down; the drain-time clamp owns that combination.
- Shape errors are `DatabaseConfigInvalidError` with the exact `configKeyPath`; pool numbers are validated **post-merge, per side** (paths like `…pool (read side).max`); every configured side is dry-run through `resolveTarget` at boot (socket-free). Reachability is `bootCheck` policy, never a validator concern.
- The side merge is field-for-field; `ssl` is one field (a side's block replaces the base's whole block). `url` wins WHOLE for identity fields only — `applicationName` / `searchPath` / `statementTimeoutMs` stay discrete. `sslmode` is the only legal URL query parameter.
- **A SIDE-declared identity field never combines with a winning url.** `read.hosts`, and every identity override (`host` / `port` / `database` / `username` / `password`) declared on a read or write side, is rejected at boot when that side's MERGED view still resolves from a url (`validateSideIdentityAgainstUrl` / the hosts check — both judge via `mergeForSide`, exactly where the resolver reads): the url would win resolution and the override would be a silently defeated intent. `<side>: { url: null, ... }` is the sanctioned clear. **Deliberately side-only**: ENTRY-level url beside entry-level discrete fields stays legal — that is the template's documented `DB_URL` fallback pattern (url wins when set, discrete serves when not); never creep this rejection to the entry level.
- **The `DB_SSL_*` env wiring is framework-owned**: `Database/Config/DatabaseSsl.fromEnv(variablePrefix = "DB_SSL")` is the template's one-line `ssl:` value — userland config files never carry the mapping or validation logic themselves. It runs in the config-load phase (`env()` is gated there) and throws `DatabaseEnvInvalidError` for the two combinations the config tree cannot express (certificate material under an unset/`disable` mode; both forms of one material — no-mode outranks both-forms), naming the PREFIXED variables. A malformed prefix fails at the call site with `DatabaseConfigInvalidError` (a bad prefix reads variables nobody can set — the silent no-op family again); a custom prefix's variables must be declared in the app's `env.schema.ts` or they are invisible to `env()` — undetectable at this layer, documented instead. The helper is convention, never a mandate: a hand-written `ssl` block is first-class, and structural `ssl` rules stay in `DatabaseConfigValidator` on the returned value either way. `ShippedConfigParity.test.ts` pins template ↔ example-app byte-parity and that neither regresses to a hardcoded `ssl: false`; the schema's material vars carry `allowEmpty: false` so a blank value fails at the env layer naming the var.

## Session establishment

- `client_encoding=UTF8` is pinned via the startup `options` parameter (pg's pure-JS path omits it from the startup packet) — explicit, never defaulted. `application_name` / `statement_timeout` travel in the startup packet; `search_path` is one escaped `SET` after connect. A failure at any step closes the half-established session — never hand the pool a partial session.
- The startup packet is NUL-terminated C-strings: `database` / `username` / `applicationName` reject `\0` at target resolution on BOTH paths (`rejectNulInStartupField`, mirroring `validateSearchPath`) — an embedded NUL splits a value into injected startup parameters. Any new value that reaches the packet gets the same check.

## Adding an error class

Every new class: extends `DatabaseError` (the family base extends `Error` — mechanism failures, per the Result rules), `public static override readonly displayName`, `this.name` in the constructor, a stable kebab-case `code` literal, `{ cause }` support, and the redaction invariants above. It must then join: the table-driven `tests/Unit/Errors/DatabaseErrors.test.ts` (its count-completeness pin fails until you do), the `main.ts` barrel + `tests/Unit/ExportSurface.test.ts` pin (if userland-facing), and `docs/database/errors.md` (metadata table, literal message, codes table).

## Changing the public surface

`main.ts` is pinned by `tests/Unit/ExportSurface.test.ts` to an exact value-export list — an addition is a deliberate API decision: update the pin, the docs page-set, and keep internals (drivers, pool, compilers, accessors, the framework module) out of the barrel. `DB` and `DatabaseConnection` mirror each other's query surface — `tests/Unit/DBFacade.test.ts` has a two-way completeness sweep that fails when either drifts.

## Testing this module

- **Two suites**: Unit/Integration ride `FakeDriver` (seam = the `DatabaseManager` constructor; `DatabaseFrameworkModule` deliberately constructs `PostgresDriver` internally — module-level boot tests use the real driver against refused-port targets, `127.0.0.1:1`). The live tier (`tests/Live/`, `bun run test:database:live`) owns `voltis_test` — full contract in the *Live database tests* section of `voltis-internal-testing.md`; `voltis_dev` is never touched by tests.
- `DriverConnectionContract` is the fake-fidelity guarantee: new `DriverConnection` semantics land as contract cases run against BOTH implementations. SQLSTATE / `pg_*` catalogue / SQL-text assertions are never contract material — they belong to the Postgres-specific files.
- Live cases needing a whole app boot compose the `tests/fixtures/live-app` fixture; its `config/database.ts` is always generated from `harness.connectionConfigEntry(...)` so coordinates never fork. Spawned-process cases use the file's own local helper — feature-tier `Support/` is never imported across tiers.

## TLS and the Bun-on-Linux tripwire

- TLS mapping semantics: `require` → encrypt without verification, UNLESS a `ca` is configured — a present trust anchor upgrades it to verify-ca semantics (libpq's `sslmode=require` + `sslrootcert` behaviour; a configured `ca` is never a silent no-op); `verify-ca` → chain verified, `checkServerIdentity` disarmed; `verify-full` → chain + hostname; a missing `ca` on the verify modes legally uses the system trust store; `cert`+`key` travel together — validated as a pair at BOOT by `DatabaseConfigValidator`, with the mapper's connect-time check kept as defence in depth. Certificate files are read per physical connection (rotation without restart) — keep it that way.
- **VOLT-448**: Bun ≤ 1.3.14 on Linux does not enforce verification on socket upgrades (upstream oven-sh/bun#33846). Three things exist only while the gap does, and are deleted TOGETHER when a Bun upgrade closes it: the two platform-forked live cases (`verify-full` + wrong ca, and `require` + wrong ca — see `TODO(VOLT-448)` in `tests/Live/PostgresDriverSession.test.ts`; on Linux they expect the un-verified success and will FAIL on a verifying runtime — never "fix" the forks to keep passing) and `Internal/TlsVerifyGapDetector` with its boot-warning wiring in `DatabaseFrameworkModule.boot()` (the `Database`-channel advisory naming every side whose mode promises verification). Public docs cite only the upstream issue, never the internal ticket.

## Docs upkeep

`docs/database/` is the user-facing contract — API changes update the owning page (compile-check standalone snippets via the `__doc_check__.ts` protocol in the documentation rules). Future features (transactions, query builder, ORM, migrations) land as **sibling pages at the established cluster seams — never a refactor** of the existing ten; the routing-priority list and error groups are written to absorb new rows.
