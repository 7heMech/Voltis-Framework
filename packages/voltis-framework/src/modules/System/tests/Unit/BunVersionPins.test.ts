import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join as joinPath, resolve as resolvePath } from "node:path";

/**
 * Drift guard over every place this repository names its Bun version.
 *
 * The framework is developed, tested and released against one exact Bun,
 * the one `.bun-version` names, and that number is copied into the dev
 * container's build, the type packages, and the supported range each
 * `package.json` declares, the starter template's included. A copy left behind
 * by an upgrade, or a suite run on another Bun than the pinned one,
 * means the suites no longer say anything about the version the files
 * name. So this file fails when the running Bun is not the pinned one,
 * and when any copy disagrees with it.
 */

const REPOSITORY_ROOT = resolvePath(new URL("../../../../../../../", import.meta.url).pathname);

const EXACT_VERSION_PATTERN = /^\d+\.\d+\.\d+$/u;

function readRepositoryFile(relativePath: string): string
{
    return readFileSync(joinPath(REPOSITORY_ROOT, relativePath), "utf-8");
}

type PackageManifest = {
    readonly engines?: { readonly bun?: string };
    readonly devDependencies?: Readonly<Record<string, string>>;
};

function readManifest(packagePath: string): PackageManifest
{
    return JSON.parse(readRepositoryFile(`${packagePath}/package.json`)) as PackageManifest;
}

/** The one capture `pattern` finds in the file, or a marker that reads clearly in a failed assertion. */
function captureFrom(relativePath: string, pattern: RegExp): string
{
    return pattern.exec(readRepositoryFile(relativePath))?.[1]?.trim() ?? `no match for ${String(pattern)} in ${relativePath}`;
}

const pinnedVersion = readRepositoryFile(".bun-version").trim();

/** The range a release tested on the pinned version supports: from it, up to the next minor release line. */
function supportedRangeFor(version: string): string
{
    const [major, minor] = version.split(".").map(Number);

    return `>=${version} <${major}.${(minor ?? 0) + 1}.0`;
}

describe("the pinned Bun version", () =>
{
    test(".bun-version holds one exact version, not a range", () =>
    {
        expect(pinnedVersion).toMatch(EXACT_VERSION_PATTERN);
    });

    test("the Bun running this suite is the version .bun-version pins", () =>
    {
        // A failure here means the installed Bun and the repository's pin have
        // drifted apart: install the pinned version, or bump every pin together.
        expect(Bun.version).toBe(pinnedVersion);
    });

    test.each([
        ["docker/Dockerfile", /^ARG BUN_VERSION=(.+)$/mu],
        ["docker-compose.yml", /BUN_VERSION: \$\{BUN_VERSION:-([^}]+)\}/u],
        [".env.example.docker", /^BUN_VERSION=(.+)$/mu],
    ] as const)("%s installs the pinned version in the dev container", (relativePath, pattern) =>
    {
        expect(captureFrom(relativePath, pattern)).toBe(pinnedVersion);
    });

    test("the starter template ships no .bun-version: the file is this repository's, and an application's Bun is its developer's to manage", () =>
    {
        expect(existsSync(joinPath(REPOSITORY_ROOT, "packages/create-voltis/template/.bun-version"))).toBe(false);
    });

    test.each([
        "packages/voltis-framework",
        "apps/example-app",
        "packages/create-voltis/template",
    ])("%s pins @types/bun to exactly the pinned version", (packagePath) =>
    {
        expect(readManifest(packagePath).devDependencies?.["@types/bun"]).toBe(pinnedVersion);
    });

    test.each([
        "packages/voltis-framework",
        "packages/create-voltis",
        "packages/create-voltis/template",
        "apps/example-app",
    ])("%s declares the supported range in engines.bun: from the pinned version, up to the next minor release line", (packagePath) =>
    {
        expect(readManifest(packagePath).engines?.bun).toBe(supportedRangeFor(pinnedVersion));
    });
});
