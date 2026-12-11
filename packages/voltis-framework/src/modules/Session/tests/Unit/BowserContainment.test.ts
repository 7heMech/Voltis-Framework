import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { RuntimeImportGraph } from "#voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The library a session's device is read with is an internal detail.
 * One file imports it, `Session/Devices/UserAgentDescriber`, and nothing
 * of it leaves that file: the describer hands back the module's own
 * `SessionDevice`, and is itself kept off the barrel, which
 * `ExportSurface.test.ts` pins. So the library can be replaced without
 * an application noticing. These scans read the real source.
 */

const graph = RuntimeImportGraph.ofFramework();
const DESCRIBER_PATH = join(graph.modulesRoot, "Session", "Devices", "UserAgentDescriber.ts");

function importsBowser(filePath: string): boolean
{
    return graph.importsOf(filePath).some((statement) => statement.specifier === "bowser" || statement.specifier.startsWith("bowser/"));
}

describe("the device library's containment", () =>
{
    test("UserAgentDescriber is the only file in the framework that imports it, not even for a type", () =>
    {
        const everyFile = graph.sourceFilesUnder(graph.modulesRoot);

        // The scan must see the describer, or it would pass for the wrong reason.
        expect(everyFile).toContain(DESCRIBER_PATH);
        expect(everyFile.filter(importsBowser).map((filePath) => graph.relativeToModules(filePath))).toEqual(["Session/Devices/UserAgentDescriber.ts"]);
    });

    test("the describer's public methods take text or the module's own reading, and hand back the module's own type, naming nothing of the library", () =>
    {
        const describerSource = readFileSync(DESCRIBER_PATH, "utf-8");
        const publicSignatures = describerSource.split("\n").filter((line) => /^\s+public static (?!readonly)/u.test(line));

        expect(publicSignatures.map((line) => line.trim())).toEqual([
            "public static describe(userAgent: string | null): SessionDevice | null",
            "public static deviceFrom(reading: UserAgentReading): SessionDevice | null",
        ]);
    });

    test("no type the Session module exports is declared in the describer", () =>
    {
        const barrelSource = readFileSync(join(graph.modulesRoot, "Session", "main.ts"), "utf-8");

        expect(barrelSource).not.toContain("Devices/UserAgentDescriber");
        expect(barrelSource).not.toContain("bowser");
    });
});
