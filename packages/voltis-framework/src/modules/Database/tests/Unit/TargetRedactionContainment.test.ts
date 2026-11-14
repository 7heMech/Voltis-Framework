import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * This file pins the **credential-containment invariant** declared on
 * `ConnectionTargetDescriber`: a `ResolvedConnectionTarget` carries a
 * LIVE password, so exactly one place may render one, and it renders
 * it redacted (`postgres://user:***@host:port/db`). Every other
 * surface — error messages, log entries, boot output — quotes that
 * redacted string or says nothing.
 *
 * The behavioural half (secret in, `***` out) lives in
 * `Internal/ConnectionTargetDescriber.test.ts`. What behaviour cannot
 * see is DRIFT: a future `log().debug("…", { target })`, a
 * `JSON.stringify(target)`, or a second hand-rolled `postgres://…`
 * template leaks the password without failing one behavioural
 * assertion, because nothing ever routed it through the describer.
 *
 * The three scans below turn each way a target can reach an output
 * into an allowlisted decision — the same shape of guard
 * `PgImportContainment.test.ts` applies to the pg import. A scan
 * fails loud on any NEW file, which is the point: the fix is to route
 * the rendering through `ConnectionTargetDescriber`, never to append
 * a path to an allowlist.
 */

const MODULES_ROOT = new URL("../../../", import.meta.url).pathname;

const DESCRIBER_RELATIVE_PATH = join("Database", "Internal", "ConnectionTargetDescriber.ts");

/**
 * Every file permitted to HOLD a resolved target. Holding one is the
 * precondition for leaking one, so the list is deliberately short and
 * framework-wide: a module outside Database that starts handling
 * targets must be a considered decision, not an import nobody saw.
 */
const TARGET_HOLDER_ALLOWLIST: readonly string[] = [
    join("Database", "Types", "ResolvedConnectionTarget.ts"),           // the definition itself
    join("Database", "Drivers", "DatabaseDriver.ts"),                   // the driver contract
    join("Database", "Drivers", "Postgres", "PostgresDriver.ts"),       // resolves config into a target
    join("Database", "Drivers", "Postgres", "Internal", "PgClientAdapter.ts"), // hands it to pg
    join("Database", "Internal", "ConnectionTargetDescriber.ts"),       // the ONE redacted rendering
    join("Database", "Internal", "DatabaseBootChecker.ts"),             // probes one target per side
    // Carries a target, as plain data, to a queue worker's lease thread,
    // which opens a StandaloneConnection from it and never renders it.
    join("Database", "Types", "StandaloneConnectionTarget.ts"),
    join("Testing", "Internal", "Database", "FakeDriver.ts"),           // mirrors the real driver
    join("Testing", "Internal", "Database", "LiveDatabaseHarness.ts"),  // owns the live suite's coordinates
];

/**
 * Roots where a `.password` property read can only mean a database
 * credential. Scoped rather than framework-wide on purpose: elsewhere
 * `.password` is `Bun.password` (Hashing) or a prompt method
 * (Console), and folding unrelated modules into this allowlist would
 * make the guard noisy instead of load-bearing.
 */
const CREDENTIAL_SCAN_ROOTS: readonly string[] = [
    "Database",
    join("Testing", "Internal", "Database"),
];

/** Every file permitted to READ the credential off a target or a config entry. */
const CREDENTIAL_READER_ALLOWLIST: readonly string[] = [
    join("Database", "Drivers", "Postgres", "PostgresDriver.ts"),               // decodes it from URL / fields
    join("Database", "Drivers", "Postgres", "Internal", "PgClientAdapter.ts"),  // sends it to the server
    join("Database", "Internal", "ConnectionTargetDescriber.ts"),               // replaces it with ***
    join("Testing", "Internal", "Database", "FakeDriver.ts"),                   // mirrors the real driver
];

const CREDENTIAL_READ_MARKER = ".password";
const TARGET_TYPE_NAME = "ResolvedConnectionTarget";

/**
 * An INTERPOLATED connection string — the shape that renders a live
 * target. A bare `postgres://` in a comment or a scheme-validation
 * message carries no value and is deliberately not matched.
 */
const CONNECTION_STRING_RENDER_MARKER = "postgres://${";

function collectTypeScriptFiles(directory: string): string[]
{
    const files: string[] = [];

    for (const entry of readdirSync(directory))
    {
        const fullPath = join(directory, entry);

        if (statSync(fullPath).isDirectory())
        {
            // Test directories legitimately build targets with fake
            // credentials and assert on redacted renderings; the
            // invariant governs shipping code.
            if (entry === "tests")
            {
                continue;
            }

            files.push(...collectTypeScriptFiles(fullPath));
            continue;
        }

        if (entry.endsWith(".ts"))
        {
            files.push(fullPath);
        }
    }

    return files;
}

function findOffenders(
    scanRoots: readonly string[],
    marker: string,
    allowlist: readonly string[]
): string[]
{
    const offenders: string[] = [];

    for (const scanRoot of scanRoots)
    {
        for (const filePath of collectTypeScriptFiles(join(MODULES_ROOT, scanRoot)))
        {
            const relativePath = relative(MODULES_ROOT, filePath);

            if (allowlist.includes(relativePath))
            {
                continue;
            }

            if (readFileSync(filePath, "utf8").includes(marker))
            {
                offenders.push(relativePath);
            }
        }
    }

    return offenders;
}

describe("connection-target redaction containment", () =>
{
    describe("the scans reach real source and the describer genuinely carries what is guarded", () =>
    {
        // Anti-vacuous: an allowlist-shaped guard passes trivially if
        // the walk finds nothing, or if the guarded marker no longer
        // exists anywhere. Both directions are pinned before the
        // containment assertions below are allowed to mean anything.
        test("the walk reaches the framework tree and the describer sits inside it", () =>
        {
            const frameworkFiles = collectTypeScriptFiles(MODULES_ROOT);

            expect(frameworkFiles.length).toBeGreaterThan(100);
            expect(frameworkFiles.some((path) => path.endsWith(DESCRIBER_RELATIVE_PATH))).toBe(true);
        });

        test("the describer still holds a target, reads the credential, and renders the connection string", () =>
        {
            // If any of these three stops being true the describer has
            // been rewritten, and these guards need revisiting rather
            // than passing as an accident.
            const describerSource = readFileSync(join(MODULES_ROOT, DESCRIBER_RELATIVE_PATH), "utf8");

            expect(describerSource).toContain(TARGET_TYPE_NAME);
            expect(describerSource).toContain(CREDENTIAL_READ_MARKER);
            expect(describerSource).toContain(CONNECTION_STRING_RENDER_MARKER);
        });
    });

    test("only allowlisted files hold a ResolvedConnectionTarget — anywhere in the framework source", () =>
    {
        // A file that never holds a target cannot leak one. Keeping
        // this list short is what keeps the other two scans small
        // enough to stay meaningful.
        expect(findOffenders(["."], TARGET_TYPE_NAME, TARGET_HOLDER_ALLOWLIST)).toEqual([]);
    });

    test("only allowlisted files read the credential off a target or a connection entry", () =>
    {
        // The password is the one field the describer exists to hide.
        // A new reader is either sending it to a server or leaking it;
        // the former belongs in the adapter.
        expect(findOffenders(CREDENTIAL_SCAN_ROOTS, CREDENTIAL_READ_MARKER, CREDENTIAL_READER_ALLOWLIST))
            .toEqual([]);
    });

    test("only ConnectionTargetDescriber renders a connection string from a live target", () =>
    {
        // A second hand-rolled `postgres://${…}` template is the exact
        // drift the invariant forbids: it would render whatever the
        // author interpolated, redaction included or not.
        expect(findOffenders(["."], CONNECTION_STRING_RENDER_MARKER, [DESCRIBER_RELATIVE_PATH])).toEqual([]);
    });
});
