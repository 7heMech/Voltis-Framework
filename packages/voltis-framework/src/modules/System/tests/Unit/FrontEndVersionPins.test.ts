import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join as joinPath, resolve as resolvePath } from "node:path";

/**
 * Drift guard over the front-end versions Voltis supports. The docs page
 * on the front end lists, under *Supported versions*, the exact Vue and
 * Vite packages each release is tested with, and TypeScript, which
 * `vue-tsc` runs on, and a new app's `package.json` pins those versions,
 * so a developer who keeps the starter's pins runs what was tested, and
 * one who changes them knows where to look first. This file fails when
 * the list names a range or leaves a package out, when the starter or
 * the example app pins a version the list does not name (each app is
 * held to the list, never to the other app), and when the framework's
 * own TypeScript, which builds the declarations an app's type-check
 * reads, is not the listed one.
 */

const REPOSITORY_ROOT = resolvePath(new URL("../../../../../../../", import.meta.url).pathname);

const SUPPORTED_VERSIONS_PAGE = "packages/voltis-framework/docs/frontend/index.md";

const FRONT_END_PACKAGES = ["vue", "vue-router", "vite", "@vitejs/plugin-vue", "vue-tsc", "typescript"] as const;

const EXACT_VERSION_PATTERN = /^\d+\.\d+\.\d+$/u;

/** A row of the list: a package's name in backticks, then its version. */
const LISTED_VERSION_PATTERN = /^\| `([^`]+)` \| ([^|]+?) \|$/gmu;

type PackageManifest = {
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly devDependencies?: Readonly<Record<string, string>>;
};

function readRepositoryFile(relativePath: string): string
{
    return readFileSync(joinPath(REPOSITORY_ROOT, relativePath), "utf-8");
}

/** The versions the *Supported versions* section lists, by package. */
function listedVersions(): ReadonlyMap<string, string>
{
    const page = readRepositoryFile(SUPPORTED_VERSIONS_PAGE);
    const sectionStart = page.indexOf("## Supported versions");
    const sectionEnd = page.indexOf("\n## ", sectionStart + 1);
    const section = sectionStart === -1 ? "" : page.slice(sectionStart, sectionEnd === -1 ? undefined : sectionEnd);

    return new Map([...section.matchAll(LISTED_VERSION_PATTERN)].map((row) => [row[1] ?? "", row[2] ?? ""]));
}

/** What `package.json` at `packagePath` declares for each front-end package, from either dependency list. */
function declaredVersions(packagePath: string): Readonly<Record<string, string | null>>
{
    const manifest = JSON.parse(readRepositoryFile(`${packagePath}/package.json`)) as PackageManifest;

    return Object.fromEntries(FRONT_END_PACKAGES.map((packageName) =>
    {
        return [packageName, manifest.dependencies?.[packageName] ?? manifest.devDependencies?.[packageName] ?? null];
    }));
}

describe("the supported front-end versions", () =>
{
    test("the docs list every front-end package of a new app, each at one exact version", () =>
    {
        const listed = listedVersions();

        expect([...listed.keys()].sort()).toEqual([...FRONT_END_PACKAGES].sort());

        for (const listedVersion of listed.values())
        {
            expect(listedVersion).toMatch(EXACT_VERSION_PATTERN);
        }
    });

    test.each([
        ["the starter", "packages/create-voltis/template"],
        ["the example app", "apps/example-app"],
    ] as const)("%s pins each front-end package at the version the docs list", (_appName, packagePath) =>
    {
        const listed = listedVersions();
        const expectedVersions = Object.fromEntries(FRONT_END_PACKAGES.map((packageName) => [packageName, listed.get(packageName) ?? null]));

        expect(declaredVersions(packagePath)).toEqual(expectedVersions);
    });

    test("the framework's own TypeScript, which builds the declarations an app's type-check reads, is the version the docs list", () =>
    {
        expect(declaredVersions("packages/voltis-framework")["typescript"]).toBe(listedVersions().get("typescript") ?? null);
    });
});
