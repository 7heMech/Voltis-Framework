/**
 * Opt-in gate for "slow" test cases — cases that take seconds rather
 * than milliseconds and that don't need to run on every dev iteration.
 *
 * The current set of slow tests is dominated by real password-hashing
 * work: Argon2id calibration loops, multiple consecutive Argon2id
 * hashes at production-realistic parameters, scrypt with high `N`.
 * Each individual case is correct and worth running — but bundled
 * into the default `bun test` they push the suite from ~2s to ~12s,
 * which is exactly the kind of feedback-loop friction that erodes
 * the "run tests on every save" habit.
 *
 * The compromise: tests marked with `test.skipIf(slowTestsEnabled() === false)`
 * are silently skipped unless the developer opts in by setting
 * `VOLTIS_TEST_SLOW=true`. The included `test:all:slow` package
 * script does that. CI / pre-release runs SHOULD execute the slow
 * variant; pre-commit hooks and the default dev loop run the fast
 * variant.
 *
 * Pattern of use inside a test file:
 *
 * ```ts
 * import { test } from "bun:test";
 * import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
 *
 * const slowTest = test.skipIf(slowTestsEnabled() === false);
 *
 * slowTest("an expensive case that runs a real Argon2id calibration loop", async () => {
 *     // ...
 * });
 * ```
 *
 * Direct `process.env` access here is intentional — this lives in
 * the test scaffolding layer, which sits outside the framework's
 * validated-env contract (`env.schema.ts` / `env()` / `config()`
 * govern *application* env access, not test infrastructure).
 */
export function slowTestsEnabled(): boolean
{
    return process.env["VOLTIS_TEST_SLOW"] === "true";
}
