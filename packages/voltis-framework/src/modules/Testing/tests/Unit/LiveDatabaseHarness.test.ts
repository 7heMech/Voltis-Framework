import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";

/**
 * The harness behaviours that need NO server: the wrong-database
 * refusal (which must fire BEFORE any socket opens — the guard is what
 * makes the harness safe to point at shared infrastructure), the
 * file tag and the names derived from it, a table's name qualified by
 * the test file's schema, the refusal of a name Postgres would truncate, the
 * search path every connection carries,
 * the inert-when-never-started `stop()` contract that live files lean
 * on from `afterAll`, and the fail-loud admin surface. Everything that
 * genuinely talks to PostgreSQL lives in the live tier's own mechanics
 * file.
 */

const MODULES_DIRECTORY = fileURLToPath(new URL("../../../", import.meta.url));
const HARNESS_CONSTRUCTION = /new LiveDatabaseHarness\(\{ fileTag: "([^"]*)"/g;

/**
 * An import of something that opens a database connection: a harness, a
 * live app, a live manager or a database driver. The live gate only
 * reading whether it is open does not count. A live file with none of
 * these, such as the Mail tier's tests of its local mail server, talks to
 * no database, so it needs no harness and no schema of its own.
 */
const DATABASE_REACHING_IMPORT = /from "#voltis\/modules\/(?:Testing\/Internal\/Database\/(?!LiveDatabaseGate")[^"]+|Database\/Drivers\/[^"]+|Testing\/Internal\/[A-Za-z]+\/[A-Za-z]*LiveApp)"/;

function captureFailure(work: () => unknown): Error
{
    try
    {
        work();
    }
    catch (thrown)
    {
        if (thrown instanceof Error)
        {
            return thrown;
        }

        throw new Error("expected an Error to be thrown, but something else was");
    }

    throw new Error("expected the call to throw, but it returned");
}

/**
 * Every module's live test files, by their path from the modules directory:
 * every module's live tier shares `voltis_test`, and a test file's schema is
 * named by its tag alone, so a tag must be unique across every tier, not
 * only within one.
 */
function liveTestFiles(): readonly string[]
{
    return readdirSync(MODULES_DIRECTORY)
        .map((moduleName) => joinPath(moduleName, "tests", "Live"))
        .filter((liveDirectory) => existsSync(joinPath(MODULES_DIRECTORY, liveDirectory)))
        .flatMap((liveDirectory) => readdirSync(joinPath(MODULES_DIRECTORY, liveDirectory))
            .filter((fileName) => fileName.endsWith(".test.ts"))
            .map((fileName) => joinPath(liveDirectory, fileName)));
}

describe("LiveDatabaseHarness — the wrong-database guard", () => {
    test("start() refuses when the resolved target is not the guarded database — thrown by the static pre-connect check, so no socket is ever opened", async () => {
        // The harness's coordinates always target voltis_test, so
        // guarding a DIFFERENT name makes the static check the thing
        // that rejects — synchronously derived from config, before the
        // driver's connect is reached (which is why this case runs in
        // the default suite with no server available).
        const harness = new LiveDatabaseHarness({ fileTag: "unit", guardedDatabaseName: "voltis_dev" });

        await expect(harness.start()).rejects.toThrow(
            "refuses to run against database 'voltis_test'"
        );
        await expect(harness.start()).rejects.toThrow("'voltis_dev'");
    });

    test("the guarded name defaults to the suite-owned voltis_test", () => {
        expect(LiveDatabaseHarness.DATABASE_NAME).toBe("voltis_test");
    });
});

describe("LiveDatabaseHarness — the file tag and the names it gives", () => {
    test("the test file's schema, its extra schemas and its fallback application name all come from the tag", () => {
        const harness = new LiveDatabaseHarness({ fileTag: "pool_reaper" });

        expect(harness.schemaName).toBe("voltis_live_pool_reaper");
        expect(harness.extraSchemaName("tenant")).toBe("voltis_live_pool_reaper__tenant");
        expect(harness.fallbackApplicationName).toBe("voltis-live-pool_reaper");
    });

    test.each([
        ["uppercase letters", "Pool"],
        ["a hyphen", "pool-reaper"],
        ["a double underscore, which separates extra schemas", "pool__reaper"],
        ["a leading underscore", "_pool"],
        ["a trailing underscore", "pool_"],
        ["nothing at all", ""],
    ])("a tag with %s is refused, naming the shape a tag takes", (_shape, fileTag) => {
        const failure = captureFailure(() => new LiveDatabaseHarness({ fileTag: fileTag }));

        expect(failure.message).toContain(`file tag '${fileTag}' is not lowercase letters and digits in words joined by single underscores`);
    });

    test("a tag over its byte budget is refused, since an extra schema's suffix must still fit in a 63-byte name", () => {
        const longestTag = "a".repeat(LiveDatabaseHarness.MAX_FILE_TAG_BYTES);

        expect(new LiveDatabaseHarness({ fileTag: longestTag }).schemaName).toBe(`voltis_live_${longestTag}`);
        expect(captureFailure(() => new LiveDatabaseHarness({ fileTag: `${longestTag}a` })).message)
            .toContain(`is longer than ${LiveDatabaseHarness.MAX_FILE_TAG_BYTES} bytes`);
    });

    test("an extra schema needs a suffix, and one Postgres would truncate is refused", () => {
        const harness = new LiveDatabaseHarness({ fileTag: "unit" });
        const roomForSuffix = LiveDatabaseHarness.MAX_NAME_BYTES - `${harness.schemaName}__`.length;

        expect(captureFailure(() => harness.extraSchemaName("")).message).toContain("needs a suffix");
        expect(harness.extraSchemaName("s".repeat(roomForSuffix))).toHaveLength(LiveDatabaseHarness.MAX_NAME_BYTES);
        expect(captureFailure(() => harness.extraSchemaName("s".repeat(roomForSuffix + 1))).message)
            .toContain("refuses the schema name");
    });
});

describe("LiveDatabaseHarness — a table named for a hand-written statement", () => {
    const harness = new LiveDatabaseHarness({ fileTag: "unit" });

    test("a table is named in the test file's own schema when no schema is given, each name in double quotes", () => {
        expect(harness.qualifiedName("failed_jobs")).toBe('"voltis_live_unit"."failed_jobs"');
    });

    test("a table in one of the test file's extra schemas is named in that schema", () => {
        expect(harness.qualifiedName("jobs", harness.extraSchemaName("app"))).toBe('"voltis_live_unit__app"."jobs"');
    });

    // A dot or a space inside a quoted name is part of the name, and a
    // double quote inside one is doubled, so the name cannot end early
    // and let the rest of it be read as SQL.
    test("a table name holding a dot, a space or a double quote stays one quoted name", () => {
        expect(harness.qualifiedName("app.jobs")).toBe('"voltis_live_unit"."app.jobs"');
        expect(harness.qualifiedName("job queue")).toBe('"voltis_live_unit"."job queue"');
        expect(harness.qualifiedName('jobs"; drop table jobs; --')).toBe('"voltis_live_unit"."jobs""; drop table jobs; --"');
    });
});

describe("LiveDatabaseHarness — names Postgres would truncate", () => {
    const harness = new LiveDatabaseHarness({ fileTag: "unit" });

    test("an application_name of exactly 63 bytes is kept, and one byte more is refused, naming the limit", () => {
        const longestName = "n".repeat(LiveDatabaseHarness.MAX_NAME_BYTES);

        expect(harness.connectionTarget({ applicationName: longestName }).applicationName).toBe(longestName);

        const failure = captureFailure(() => harness.connectionTarget({ applicationName: `${longestName}n` }));

        expect(failure.message).toContain("refuses the application_name");
        expect(failure.message).toContain("it is 64 bytes, and Postgres keeps only 63");
    });

    test("the limit counts UTF-8 bytes, never UTF-16 code units", () => {
        // "€" is one UTF-16 code unit and three UTF-8 bytes: 22 of them
        // are 22 code units, well under the limit, but 66 bytes.
        const withinLimit = "€".repeat(21);
        const overLimit = "€".repeat(22);

        expect(overLimit.length).toBe(22);
        expect(harness.connectionTarget({ applicationName: withinLimit }).applicationName).toBe(withinLimit);
        expect(captureFailure(() => harness.connectionTarget({ applicationName: overLimit })).message).toContain("it is 66 bytes");
    });

    test("every way the harness hands out a name refuses it: a target, a connection (before any socket), and a config entry's sides", async () => {
        const overlongName = "n".repeat(LiveDatabaseHarness.MAX_NAME_BYTES + 1);

        await expect(harness.openConnection({ applicationName: overlongName })).rejects.toThrow("refuses the application_name");
        expect(captureFailure(() => harness.connectionConfigEntry({ applicationName: overlongName })).message)
            .toContain("refuses the application_name");
        expect(captureFailure(() => harness.connectionConfigEntry({ read: { applicationName: overlongName } })).message)
            .toContain("refuses the application_name");
        expect(captureFailure(() => harness.connectionConfigEntry({ write: { applicationName: overlongName } })).message)
            .toContain("refuses the application_name");
    });
});

describe("LiveDatabaseHarness — the search path its connections carry", () => {
    const harness = new LiveDatabaseHarness({ fileTag: "unit" });

    test("a target and a config entry put the test file's schema first, then public", () => {
        expect(harness.connectionTarget().searchPath).toEqual(["voltis_live_unit", "public"]);
        expect(harness.connectionConfigEntry().searchPath).toEqual(["voltis_live_unit", "public"]);
    });

    test("an override replaces it, and null opts a connection out of it", () => {
        expect(harness.connectionTarget({ searchPath: ["public"] }).searchPath).toEqual(["public"]);
        expect(harness.connectionTarget({ searchPath: null }).searchPath).toBeNull();
        expect(harness.connectionConfigEntry({ searchPath: null }).searchPath).toBeNull();
    });

    test("a connection that names no application takes the test file's fallback name", () => {
        expect(harness.connectionTarget().applicationName).toBe("voltis-live-unit");
    });
});

describe("LiveDatabaseHarness — lifecycle without a start", () => {
    test("stop() before start() is a guaranteed no-op — live files call it unconditionally from afterAll while the gate is closed", async () => {
        const harness = new LiveDatabaseHarness({ fileTag: "unit" });

        await harness.stop();
        // A second call stays a no-op too — stop() is safe to repeat.
        await harness.stop();
    });

    test("using the admin surface before start() fails loud naming the missing call — never a silent undefined traversal", async () => {
        const harness = new LiveDatabaseHarness({ fileTag: "unit" });

        await expect(harness.adminExecute("select 1")).rejects.toThrow("call start() before using the harness");
        await expect(harness.adminExecuteRaw("select 1")).rejects.toThrow("call start() before using the harness");
        await expect(harness.resetOwnSchemas()).rejects.toThrow("call start() before using the harness");
    });
});

describe("the live tiers' file tags", () => {
    test("every live file in every module that reaches the database builds its harness with a tag, and no two harnesses across the tiers share one", () => {
        const liveFiles = liveTestFiles();
        const tagsByFile = liveFiles.map((filePath) =>
        {
            const source = readFileSync(joinPath(MODULES_DIRECTORY, filePath), "utf-8");

            return {
                filePath: filePath,
                tags: [...source.matchAll(HARNESS_CONSTRUCTION)].map((match) => match[1]),
                reachesTheDatabase: DATABASE_REACHING_IMPORT.test(source),
            };
        });
        const everyTag = tagsByFile.flatMap((file) => file.tags);

        // Anti-vacuous: the scan reaches every tier and finds their harnesses.
        expect(liveFiles.filter((filePath) => filePath.startsWith(joinPath("Database", "tests", "Live"))).length).toBeGreaterThan(20);
        expect(liveFiles.filter((filePath) => filePath.startsWith(joinPath("Queue", "tests", "Live"))).length).toBeGreaterThan(0);
        expect(liveFiles.filter((filePath) => filePath.startsWith(joinPath("Session", "tests", "Live"))).length).toBeGreaterThan(0);
        expect(liveFiles.filter((filePath) => filePath.startsWith(joinPath("Mail", "tests", "Live"))).length).toBeGreaterThan(0);
        expect(liveFiles.filter((filePath) => filePath.startsWith(joinPath("Auth", "tests", "Live"))).length).toBeGreaterThan(0);
        expect(tagsByFile.filter((file) => file.tags.length === 0 && file.reachesTheDatabase).map((file) => file.filePath)).toEqual([]);
        // A file that builds a harness reaches the database by definition,
        // so the import pattern must see it: if it did not, the line above
        // would excuse a file that forgot its harness.
        expect(tagsByFile.filter((file) => file.tags.length > 0 && file.reachesTheDatabase === false).map((file) => file.filePath)).toEqual([]);
        expect(everyTag.filter((tag, position) => everyTag.indexOf(tag) !== position)).toEqual([]);
    });
});
