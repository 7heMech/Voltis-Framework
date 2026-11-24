import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join as joinPath, resolve as resolvePath } from "node:path";

/**
 * Drift guard over the real shipped Vite configs: every file the
 * template's and the example app's `vite.config.ts` name as an entry is
 * a file that exists, under a `resources/` folder.
 *
 * An entry is what a view loads by name with `this.assets()`, and what
 * Vite builds. One that names a missing file fails the build, and one
 * outside a `resources/` folder would put server code, which the class
 * scan reads and the server's bundle holds, into the browser's build.
 */

const REPOSITORY_ROOT = resolvePath(new URL("../../../../../../../../", import.meta.url).pathname);

const SHIPPED_APPLICATIONS: string[] = [
    "packages/create-voltis/template",
    "apps/example-app",
];

/** Where a module's or the shared tree's browser code lives. */
const RESOURCES_FOLDER = /^(?:modules\/[A-Z][A-Za-z0-9]*\/resources|shared\/resources)\//u;

/** The files a shipped `vite.config.ts` names in its `entries` list, read from the list's text. */
function entriesOf(applicationPath: string): readonly string[]
{
    const viteConfig = readFileSync(joinPath(REPOSITORY_ROOT, applicationPath, "vite.config.ts"), "utf-8");
    const entriesList = /entries:\s*\[([\s\S]*?)\]/u.exec(viteConfig)?.[1] ?? "";

    return [...entriesList.replaceAll(/\/\/[^\n]*/gu, "").matchAll(/'([^']+)'/gu)].map((entryMatch) => entryMatch[1] ?? "");
}

describe("the shipped Vite entries", () =>
{
    test.each(SHIPPED_APPLICATIONS)("%s names at least one entry, so the guard reads a list and not nothing", (applicationPath) =>
    {
        expect(entriesOf(applicationPath)).toContain("shared/resources/main.ts");
    });

    test.each(SHIPPED_APPLICATIONS)("each entry %s names is a file that exists, under a resources/ folder", (applicationPath) =>
    {
        for (const entry of entriesOf(applicationPath))
        {
            const entryPath = joinPath(REPOSITORY_ROOT, applicationPath, entry);

            expect(`${entry}: ${RESOURCES_FOLDER.test(entry) ? "under a resources/ folder" : "outside every resources/ folder"}`).toBe(`${entry}: under a resources/ folder`);
            expect(`${entry}: ${existsSync(entryPath) && statSync(entryPath).isFile() ? "a file" : "missing"}`).toBe(`${entry}: a file`);
        }
    });
});
