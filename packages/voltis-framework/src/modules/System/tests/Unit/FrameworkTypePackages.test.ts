import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * The type packages an application needs come with the framework. The
 * package ships its TypeScript source, so an application's type-check
 * reads the framework's files and follows their imports of the
 * framework's dependencies. A dependency whose types come from an
 * `@types` package is typed in an application only when that package is
 * installed with the framework, which a development dependency is not:
 * left there, a new application's server type-check fails inside
 * `node_modules`. This file asks the compiler where each runtime
 * dependency's types come from, and holds every `@types` package it
 * names among the runtime dependencies, at an exact version.
 */

type FrameworkManifest = {
    readonly dependencies: Readonly<Record<string, string>>;
};

const FRAMEWORK_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const TYPE_PACKAGE_PREFIX = "@types/";
const EXACT_VERSION = /^\d+\.\d+\.\d+$/u;

function readFrameworkManifest(): FrameworkManifest
{
    return JSON.parse(readFileSync(joinPath(FRAMEWORK_ROOT, "package.json"), "utf-8")) as FrameworkManifest;
}

/**
 * The `@types` package the compiler takes `dependencyName`'s types from,
 * as one of the framework's own files imports it, or `null` when the
 * dependency ships its own types.
 */
function typePackageServing(dependencyName: string): string | null
{
    const resolution = ts.resolveModuleName(
        dependencyName,
        joinPath(FRAMEWORK_ROOT, "src", "main.ts"),
        { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext },
        ts.sys
    );
    const resolvedFile = (resolution.resolvedModule?.resolvedFileName ?? "").split("\\").join("/");

    return /node_modules\/(@types\/[^/]+)\//u.exec(resolvedFile)?.[1] ?? null;
}

describe("the framework's type packages", () =>
{
    test("every runtime dependency typed by an @types package has that package among the runtime dependencies", () =>
    {
        const dependencies = readFrameworkManifest().dependencies;
        const typePackagesNeeded = Object.keys(dependencies)
            .filter((dependencyName) => dependencyName.startsWith(TYPE_PACKAGE_PREFIX) === false)
            .map(typePackageServing)
            .filter((typePackage): typePackage is string => typePackage !== null);

        // The database driver's types come from such a package, so a scan
        // that names none has stopped seeing where types come from.
        expect(typePackagesNeeded).toContain("@types/pg");
        expect(typePackagesNeeded.filter((typePackage) => Object.hasOwn(dependencies, typePackage) === false)).toEqual([]);
    });

    test("each type package among the runtime dependencies is declared at an exact version", () =>
    {
        const typePackageVersions = Object.entries(readFrameworkManifest().dependencies)
            .filter(([dependencyName]) => dependencyName.startsWith(TYPE_PACKAGE_PREFIX));

        expect(typePackageVersions.length).toBeGreaterThan(0);
        expect(typePackageVersions.filter(([, version]) => EXACT_VERSION.test(version) === false)).toEqual([]);
    });
});
