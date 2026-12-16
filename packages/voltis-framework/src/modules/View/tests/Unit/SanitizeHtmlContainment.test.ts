import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { RuntimeImportGraph } from "#voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The library the sanitiser cleans HTML with is an internal detail. One
 * file imports it, `View/Sanitisation/HtmlSanitiser`, and nothing of it
 * leaves that file: a policy is the module's own `SanitisationPolicy`,
 * and the sanitiser hands back the module's own `TrustedHtml`. So the
 * library can be replaced without an application noticing. These scans
 * read the real source.
 */
const graph = RuntimeImportGraph.ofFramework();
const SANITISER_PATH = join(graph.modulesRoot, "View", "Sanitisation", "HtmlSanitiser.ts");

function importsLibrary(filePath: string): boolean
{
    return graph.importsOf(filePath).some((statement) => statement.specifier === "sanitize-html" || statement.specifier.startsWith("sanitize-html/"));
}

describe("the sanitising library's containment", () =>
{
    test("HtmlSanitiser is the only file in the framework that imports it, not even for a type", () =>
    {
        const everyFile = graph.sourceFilesUnder(graph.modulesRoot).filter((filePath) => filePath.includes("/tests/") === false);

        expect(everyFile).toContain(SANITISER_PATH);
        expect(everyFile.filter(importsLibrary).map((filePath) => graph.relativeToModules(filePath))).toEqual(["View/Sanitisation/HtmlSanitiser.ts"]);
    });

    test("the sanitiser's public method takes text and the module's policy, and hands back the module's own type", () =>
    {
        const sanitiserSource = readFileSync(SANITISER_PATH, "utf-8");
        const publicSignatures = sanitiserSource.split("\n").filter((line) => /^\s+public (?!static readonly)/u.test(line));

        expect(publicSignatures.map((line) => line.trim())).toEqual([
            "public sanitise(untrustedHtml: string, policy: SanitisationPolicy = SanitisationPolicy.standard()): TrustedHtml",
        ]);
    });

    test("no type voltis/view exports is declared in a file that imports the library, but the sanitiser itself", () =>
    {
        const barrelSource = readFileSync(join(graph.modulesRoot, "View", "main.ts"), "utf-8");

        expect(barrelSource).not.toContain("sanitize-html");
        expect([...barrelSource.matchAll(/from "#voltis\/modules\/([^"]+)"/gu)].map((match) => match[1])
            .filter((modulePath) => importsLibrary(join(graph.modulesRoot, `${modulePath}.ts`)))).toEqual(["View/Sanitisation/HtmlSanitiser"]);
    });
});
