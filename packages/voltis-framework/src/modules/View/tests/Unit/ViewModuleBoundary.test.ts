import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { RuntimeImportGraph } from "@voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The View module renders HTML for any channel, mail among them, so it
 * imports nothing from the HTTP or Session modules, not even a type:
 * what it needs from a request it declares as contracts that Http
 * supplies. And a template, trusted HTML and a view are recognised by a
 * registry symbol, never `instanceof`, since two copies of the module in
 * one process would each have their own classes. These scans read the
 * real source.
 */
const graph = RuntimeImportGraph.ofFramework();
const VIEW_ROOT = join(graph.modulesRoot, "View");
const HTTP_VIEW_ROOT = join(graph.modulesRoot, "Http", "View");

/** The files of a folder the scan covers: source only, not its tests. */
function sourceFilesOf(folder: string): readonly string[]
{
    return graph.sourceFilesUnder(folder).filter((filePath) => filePath.includes("/tests/") === false);
}

describe("the View module's boundaries", () =>
{
    test("no file in View/ imports from Http/ or Session/, type-only imports included", () =>
    {
        const files = sourceFilesOf(VIEW_ROOT);
        const crossings: string[] = [];

        // The scan must see the module, or it would pass for the wrong reason.
        expect(files.length).toBeGreaterThan(50);

        for (const filePath of files)
        {
            for (const statement of graph.importsOf(filePath))
            {
                const target = statement.specifier;

                if (target.startsWith("@voltis/modules/Http/") || target.startsWith("@voltis/modules/Session/") || target === "voltis/http" || target === "voltis/session")
                {
                    crossings.push(`${graph.relativeToModules(filePath)} imports ${target}`);
                }
            }
        }

        expect(crossings).toEqual([]);
    });

    test("no file in View/ or Http/View/ tests a template, trusted HTML, a set of attributes or a view with instanceof", () =>
    {
        const files = [...sourceFilesOf(VIEW_ROOT), ...sourceFilesOf(HTTP_VIEW_ROOT)];
        const brandedClasses = /instanceof\s+(Template|TrustedHtml|AttributeSet|StackOutlet|View)\b/u;
        const offenders = files.filter((filePath) => brandedClasses.test(readFileSync(filePath, "utf-8")));

        expect(offenders.map((filePath) => graph.relativeToModules(filePath))).toEqual([]);
    });
});
