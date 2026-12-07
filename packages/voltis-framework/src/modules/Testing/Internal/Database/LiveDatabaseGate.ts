/**
 * Opt-in gates for the LIVE database test tiers — the cases under
 * `Database/tests/Live/` and `Queue/tests/Live/` that talk to a real
 * PostgreSQL server (the suite-owned `voltis_test` database) instead of
 * the fake driver.
 *
 * The live tiers are deliberately OUTSIDE the default suites: they are
 * not part of `test:all`, they never ride the `VOLTIS_TEST_SLOW` gate,
 * and they do not run in CI (a CI Postgres service is a recorded
 * follow-up). They run when a developer opens the gate explicitly:
 *
 *     bun run test:database:live         # gate open, cleanup on
 *     bun run test:database:live:keep    # gate open, leftovers kept
 *     bun run test:queue:live            # the Queue module's tier, the same gate
 *
 * `keepLiveDatabaseState()` reads the keep flag: when true, the
 * harness skips its end-of-run cleanup so the schema each test file used
 * stays inspectable in `voltis_test`. The NEXT gated run self-heals
 * regardless — every harness start clears its own test file's schemas
 * before touching them — so keeping state can never fail a later run.
 *
 * Pattern of use inside a live test file (BOTH layers are required —
 * Bun runs a test file's hooks even when every case in it is skip-marked):
 *
 * ```ts
 * const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
 * const harness = new LiveDatabaseHarness({ fileTag: "pool" });   // unique per file: its schema is voltis_live_pool
 *
 * beforeAll(async () => {
 *     if (liveDatabaseTestsEnabled() === false) { return; }
 *     await harness.start();
 * });
 *
 * afterAll(async () => {
 *     await harness.stop();   // guaranteed no-op when never started
 * });
 * ```
 *
 * Direct `process.env` access here is intentional — this lives in the
 * test scaffolding layer, which sits outside the framework's
 * validated-env contract (`env.schema.ts` / `env()` / `config()`
 * govern *application* env access, not test infrastructure).
 */
export function liveDatabaseTestsEnabled(): boolean
{
    return process.env["VOLTIS_TEST_DATABASE_LIVE"] === "true";
}

/**
 * Whether the harness should keep this run's tables and schemas for
 * inspection instead of cleaning `voltis_test` up on `stop()`.
 */
export function keepLiveDatabaseState(): boolean
{
    return process.env["VOLTIS_TEST_DATABASE_KEEP"] === "true";
}
