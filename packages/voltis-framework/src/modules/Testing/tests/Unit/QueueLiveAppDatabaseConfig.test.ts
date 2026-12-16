import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueueLiveApp } from "#voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * The database config the queue's live fixture is composed with, and the
 * override that gives an app a second connection beside it. A live case
 * about a transaction the queue cannot join needs a connection that is
 * not the one the queue writes through: if the override's `primary`
 * forked from the one `compose()` writes, or a second connection were
 * written over `primary`, such a case would test the wrong transaction.
 * No socket is opened: the harness only lends its coordinates.
 */

const harness = new LiveDatabaseHarness({ fileTag: "unit_queue_live_app" });

let temporaryDirectory: string;

/** The `databaseConfig` the generated source exports, loaded as a module, as the composed app loads it. */
async function databaseConfigExportedBy(source: string): Promise<unknown>
{
    const sourcePath = joinPath(temporaryDirectory, "database.ts");

    await writeFile(sourcePath, source, "utf-8");

    return (await import(sourcePath) as { readonly databaseConfig: unknown }).databaseConfig;
}

beforeEach(async () =>
{
    temporaryDirectory = await mkdtemp(joinPath(tmpdir(), "voltis-queue-live-app-config-"));
});

afterEach(async () =>
{
    await rm(temporaryDirectory, { recursive: true, force: true });
});

describe("QueueLiveApp.databaseConfigFor()", () =>
{
    test("with no other connection, it is the one connection compose() writes: primary, the default, on the harness's coordinates under the case's name", () =>
    {
        expect(QueueLiveApp.databaseConfigFor(harness, "voltis-live-case")).toEqual({
            default: "primary",
            bootCheck: "off",
            connections: { primary: harness.connectionConfigEntry({ applicationName: "voltis-live-case" }) },
        });
    });

    test("each other connection reaches the same database under the same schema, named after the case and itself, and primary stays the default", () =>
    {
        expect(QueueLiveApp.databaseConfigFor(harness, "voltis-live-case", ["secondary", "archive"])).toEqual({
            default: "primary",
            bootCheck: "off",
            connections: {
                primary: harness.connectionConfigEntry({ applicationName: "voltis-live-case" }),
                secondary: harness.connectionConfigEntry({ applicationName: "voltis-live-case-secondary" }),
                archive: harness.connectionConfigEntry({ applicationName: "voltis-live-case-archive" }),
            },
        });
    });

    test.each([
        ["the name of the connection the queue writes through", ["primary"], "primary"],
        ["a name given twice", ["secondary", "secondary"], "secondary"],
    ])("refuses %s, whose entry would replace another one, naming it", (_label, otherConnectionNames, refusedName) =>
    {
        expect(() => QueueLiveApp.databaseConfigFor(harness, "voltis-live-case", otherConnectionNames))
            .toThrow(`QueueLiveApp was asked for the database connection '${refusedName}' twice, or under the name of the one the queue writes through, 'primary'.`);
    });
});

describe("QueueLiveApp.databaseConfigOverride()", () =>
{
    test("overrides config/database.ts alone, with a source that opens with the line naming what it was composed over", () =>
    {
        const overrides = QueueLiveApp.databaseConfigOverride(harness, "voltis-live-case", ["secondary"]);
        const databaseOverride = overrides["config/database.ts"];

        expect(Object.keys(overrides)).toEqual(["config/database.ts"]);
        expect(databaseOverride !== undefined && "inlineSource" in databaseOverride ? databaseOverride.inlineSource.split("\n")[0] : null)
            .toBe("// Composed over `queue-live-app` as `config/database.ts` (generated from the live harness coordinates).");
    });

    test("the source, loaded as the app loads it, exports exactly the config databaseConfigFor() gives for the same names", async () =>
    {
        const databaseOverride = QueueLiveApp.databaseConfigOverride(harness, "voltis-live-case", ["secondary"])["config/database.ts"];

        if (databaseOverride === undefined || "inlineSource" in databaseOverride === false)
        {
            throw new Error("The override has no generated source for config/database.ts.");
        }

        expect(await databaseConfigExportedBy(databaseOverride.inlineSource))
            .toEqual(QueueLiveApp.databaseConfigFor(harness, "voltis-live-case", ["secondary"]));
    });
});
