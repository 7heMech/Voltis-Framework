import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { RuntimeImportGraph } from "@voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The View module renders HTML for any channel, mail among them, so it
 * imports nothing from the HTTP, Session or Mail modules, not even a
 * type: what it needs from a request it declares as contracts that Http
 * supplies, and what a mail's render needs it declares itself, for Mail
 * to use. And a template, trusted HTML, a view of either kind and the
 * declarations a style attribute takes are recognised by a registry
 * symbol, never `instanceof`, since two copies of the module in one
 * process would each have their own classes. These scans read the real
 * source.
 */
const graph = RuntimeImportGraph.ofFramework();
const VIEW_ROOT = join(graph.modulesRoot, "View");
const HTTP_VIEW_ROOT = join(graph.modulesRoot, "Http", "View");
const MAIL_ROOT = join(graph.modulesRoot, "Mail");

/** The modules View must never import, as an internal path and as a public entry point. */
const BOUNDARY_SPECIFIER_PREFIXES: readonly string[] = ["@voltis/modules/Http/", "@voltis/modules/Session/", "@voltis/modules/Mail/", "@voltis/modules/Auth/"];
const BOUNDARY_ENTRY_POINTS: readonly string[] = ["voltis/http", "voltis/session", "voltis/mail", "voltis/auth"];

/** The files of a folder the scan covers: source only, not its tests. */
function sourceFilesOf(folder: string): readonly string[]
{
    return graph.sourceFilesUnder(folder).filter((filePath) => filePath.includes("/tests/") === false);
}

describe("the View module's boundaries", () =>
{
    test("no file in View/ imports from Http/, Session/ or Mail/, type-only imports included", () =>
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

                if (BOUNDARY_SPECIFIER_PREFIXES.some((prefix) => target.startsWith(prefix)) || BOUNDARY_ENTRY_POINTS.includes(target))
                {
                    crossings.push(`${graph.relativeToModules(filePath)} imports ${target}`);
                }
            }
        }

        expect(crossings).toEqual([]);
    });

    test("no file in View/, Http/View/ or Mail/ tests a template, trusted HTML, a set of attributes, style declarations or a view of either kind with instanceof", () =>
    {
        const files = [...sourceFilesOf(VIEW_ROOT), ...sourceFilesOf(HTTP_VIEW_ROOT), ...sourceFilesOf(MAIL_ROOT)];
        const brandedClasses = /instanceof\s+(Template|TrustedHtml|AttributeSet|StackOutlet|StyleDeclarations|RenderableView|View|MailView|MailViewRenderContext)\b/u;

        // The scan must see the Mail module too, or it would pass for the wrong reason.
        expect(sourceFilesOf(MAIL_ROOT).length).toBeGreaterThan(20);

        const offenders = files.filter((filePath) => brandedClasses.test(readFileSync(filePath, "utf-8")));

        expect(offenders.map((filePath) => graph.relativeToModules(filePath))).toEqual([]);
    });
});
