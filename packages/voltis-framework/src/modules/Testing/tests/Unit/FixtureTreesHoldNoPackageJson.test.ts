import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * No committed fixture tree holds a file named `package.json`. The
 * framework's own files import each other through the names its
 * `package.json` declares, and a file resolves those names through the
 * nearest `package.json` above it. A `package.json` inside a fixture
 * tree would be that nearest one for every file under it, so a fixture
 * file loaded where it sits would fail to resolve the framework's
 * imports. An app root still needs the file, so a fixture commits it as
 * `overrides/app-root-package.json` and each composition adds it under
 * its real name. This file scans both tiers' fixtures for the real name,
 * and pins where each fixture keeps its own.
 */

const PACKAGE_ROOT_PATH = fileURLToPath(new URL("../../../../../", import.meta.url));

/** The directories every committed fixture tree lives under: each module's tests, and the feature tier. */
const FIXTURE_SCAN_ROOTS: readonly string[] = [
    joinPath(PACKAGE_ROOT_PATH, "src", "modules"),
    joinPath(PACKAGE_ROOT_PATH, "tests", "Feature"),
];

/**
 * Every file named `fileName` inside a `fixtures/` directory under
 * `scanRoots`, as a path from its scan root, in a stable order. An
 * installed dependency's own `package.json` is left out.
 */
function fixtureFilesNamed(fileName: string, scanRoots: readonly string[]): string[]
{
    return scanRoots
        .flatMap((scanRoot) => [...new Bun.Glob(`**/fixtures/**/${fileName}`).scanSync({ cwd: scanRoot })])
        .filter((relativeFilePath) => relativeFilePath.split("/").includes("node_modules") === false)
        .sort();
}

describe("fixture trees hold no package.json", () => {
    let temporaryRoot: string | null = null;

    afterEach(() => {
        if (temporaryRoot !== null)
        {
            rmSync(temporaryRoot, { recursive: true, force: true });
            temporaryRoot = null;
        }
    });

    test("no committed fixture tree, in a module's tests or the feature tier, holds a file named package.json", () => {
        expect(fixtureFilesNamed("package.json", FIXTURE_SCAN_ROOTS)).toEqual([]);
    });

    test("each fixture that is an app root commits its package.json as overrides/app-root-package.json, which the same scan finds", () => {
        // The same walk, asked for the name the fixtures do use: it proves the
        // scan reaches both tiers' fixture trees, so the empty result above
        // is not the result of a scan that sees nothing.
        expect(fixtureFilesNamed("app-root-package.json", FIXTURE_SCAN_ROOTS)).toEqual([
            "Queue/tests/fixtures/queue-live-app/overrides/app-root-package.json",
            "fixtures/detached-server-app/overrides/app-root-package.json",
            "fixtures/uncaught-failures-app/overrides/app-root-package.json",
        ]);
    });

    test("a package.json planted in a fixture tree is reported, at any depth, and one under node_modules is not", () => {
        temporaryRoot = mkdtempSync(joinPath(tmpdir(), "voltis-fixture-package-json-"));

        const plantedFiles = [
            "Widgets/tests/fixtures/widget-app/package.json",
            "Widgets/tests/fixtures/widget-app/overrides/package.json",
            "Widgets/tests/fixtures/widget-app/node_modules/some-dependency/package.json",
            "Widgets/package.json",
        ];

        for (const plantedFile of plantedFiles)
        {
            mkdirSync(dirnamePath(joinPath(temporaryRoot, plantedFile)), { recursive: true });
            writeFileSync(joinPath(temporaryRoot, plantedFile), "{}\n", "utf-8");
        }

        expect(fixtureFilesNamed("package.json", [temporaryRoot])).toEqual([
            "Widgets/tests/fixtures/widget-app/overrides/package.json",
            "Widgets/tests/fixtures/widget-app/package.json",
        ]);
    });
});
