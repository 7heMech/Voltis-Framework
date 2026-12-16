import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join as joinPath, relative as relativePath } from "node:path";
import { fileURLToPath } from "node:url";

import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { GeneratedStubTypeChecker } from "#voltis/modules/Testing/Internal/TypeScript/GeneratedStubTypeChecker";

/**
 * The template a new app is scaffolded from compiles: every TypeScript
 * file of its server under `packages/create-voltis/template/` — its
 * bootstrap, config, env schema, shared bases and the `Welcome` module —
 * type-checked in one run of the real compiler, under the compiler
 * settings the template ships, with `voltis/*` resolving to the
 * framework's public entry points. The generator suite compiles only the
 * shared bases its stubs extend, so without this a framework change that
 * broke the rest of the template would reach a new app first.
 *
 * The template's front end is left out, as its server type-check,
 * `tsconfig.server.json`, leaves it out: the `resources/` folders, which hold browser code, and
 * `vite.config.ts`. They import Vue, Vite and the browser's types, none
 * of which the server's program has.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

const TEMPLATE_ROOT = fileURLToPath(new URL("../../../../../../create-voltis/template/", import.meta.url));

/** The template's Vite config, which its front-end type-check owns. */
const VITE_CONFIG_FILE = "vite.config.ts";

/**
 * Whether a folder, by its path from the template's root, holds browser
 * code: `shared/resources`, or `modules/<Name>/resources`.
 */
function isBrowserCodeFolder(relativeFolderPath: string): boolean
{
    const segments = relativeFolderPath.split("/");

    return relativeFolderPath === "shared/resources"
        || (segments.length === 3 && segments[0] === "modules" && segments[2] === "resources");
}

/** Every TypeScript file of the template's server under `directory`, by its path from the template's root. */
function collectSources(directory: string, sourcesByRelativePath: Record<string, string>): Record<string, string>
{
    for (const entry of readdirSync(directory, { withFileTypes: true }))
    {
        const entryPath = joinPath(directory, entry.name);
        const entryRelativePath = relativePath(TEMPLATE_ROOT, entryPath);

        if (entry.isDirectory())
        {
            if (entry.name !== "node_modules" && isBrowserCodeFolder(entryRelativePath) === false)
            {
                collectSources(entryPath, sourcesByRelativePath);
            }
        }
        else if (entry.name.endsWith(".ts") && entryRelativePath !== VITE_CONFIG_FILE)
        {
            sourcesByRelativePath[entryRelativePath] = readFileSync(entryPath, "utf-8");
        }
    }

    return sourcesByRelativePath;
}

describe("the create-voltis template", () => {
    test("the scan reads the real template: its entry point, bootstrap, config, shared bases, the shell and the Welcome module", () => {
        // Without this, a wrong root would hand the compiler nothing, and
        // the type check below would pass over an empty project.
        const relativePaths = Object.keys(collectSources(TEMPLATE_ROOT, {}));

        expect(relativePaths).toEqual(expect.arrayContaining([
            "main.ts",
            "env.schema.ts",
            "bootstrap/App.ts",
            "config/database.ts",
            "shared/SharedModule.ts",
            "shared/Application/Handlers/Handler.ts",
            "shared/Infrastructure/Persistence/TableRepository.ts",
            "shared/Interface/Views/AppShellView.ts",
            "shared/Interface/Controllers/AppShellController.ts",
            "shared/Interface/Routes/shell.routes.ts",
            "modules/Welcome/WelcomeModule.ts",
            "modules/Welcome/Interface/Controllers/WelcomeController.ts",
            "modules/Welcome/Interface/Routes/welcome.routes.ts",
            "modules/Welcome/Interface/Routes/welcome.pages.ts",
        ]));
    });

    test("the scan leaves the front end out: no file under a resources/ folder, and not the Vite config", () => {
        // The browser's code and the Vite config import Vue, Vite and the
        // browser's types. Handed to the server's program they would fail
        // the type check below for a reason that is no fault of the template.
        const relativePaths = Object.keys(collectSources(TEMPLATE_ROOT, {}));

        expect(relativePaths.filter((path) => path.split("/").includes("resources"))).toEqual([]);
        expect(relativePaths).not.toContain("vite.config.ts");
    });

    slowTest("type-checks clean, every file in one run, against the framework's public entry points", async () => {
        const result = await new GeneratedStubTypeChecker().check(collectSources(TEMPLATE_ROOT, {}));

        expect(result).toEqual({ outcome: "clean" });
    }, 60_000);
});
