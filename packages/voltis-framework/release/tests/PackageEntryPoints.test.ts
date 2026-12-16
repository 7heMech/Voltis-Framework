import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { UnsupportedEntryPointError } from "../Errors/UnsupportedEntryPointError";
import { PackageEntryPoints } from "../PackageEntryPoints";

/**
 * How a package's entry points are mapped to declaration files. An
 * installed application's type-check reads a declaration only when the
 * import it follows is answered with one, so an entry point mapped to
 * the wrong file, or not mapped at all, sends that type-check back into
 * the framework's source. This file pins the mapping for each form an
 * import takes, each manifest shape the mapping refuses, and that every
 * entry point the framework declares today can be mapped.
 */

type FrameworkManifest = {
    readonly exports: Readonly<Record<string, string>>;
    readonly imports: Readonly<Record<string, string>>;
};

const FRAMEWORK_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DECLARATIONS_ROOT = joinPath("/work", "declarations");

function manifestWith(overrides: Record<string, unknown>): Record<string, unknown>
{
    return {
        name: "sample",
        imports: { "#sample/*": "./src/*.ts" },
        exports: { ".": "./src/main.ts", "./http": "./src/modules/Http/main.ts" },
        ...overrides,
    };
}

function refusalOf(manifest: unknown): UnsupportedEntryPointError
{
    try
    {
        PackageEntryPoints.fromManifest(manifest);
    }
    catch (refusal)
    {
        if (refusal instanceof UnsupportedEntryPointError)
        {
            return refusal;
        }

        throw refusal;
    }

    throw new Error("The manifest was accepted, where a refusal was expected.");
}

describe("PackageEntryPoints", () =>
{
    describe("the compiler paths that send an import of the package to its declarations", () =>
    {
        const compilerPaths = PackageEntryPoints.fromManifest(manifestWith({})).compilerPathsInto(DECLARATIONS_ROOT);

        test("the package's own name leads to the declaration of the file its '.' export names", () =>
        {
            expect(compilerPaths["sample"]).toEqual([joinPath(DECLARATIONS_ROOT, "main.d.ts")]);
        });

        test("a subpath export is written as the package's name and the subpath, and leads to its own file's declaration", () =>
        {
            expect(compilerPaths["sample/http"]).toEqual([joinPath(DECLARATIONS_ROOT, "modules", "Http", "main.d.ts")]);
        });

        test("a private '#' pattern keeps its wildcard and names no extension, which the compiler adds", () =>
        {
            expect(compilerPaths["#sample/*"]).toEqual([joinPath(DECLARATIONS_ROOT, "*")]);
        });

        test("every entry point of the manifest has a path, and nothing else does", () =>
        {
            expect(Object.keys(compilerPaths).sort()).toEqual(["#sample/*", "sample", "sample/http"]);
        });
    });

    describe("a manifest it cannot map is refused, naming the entry point", () =>
    {
        test("an export whose target is a set of conditions, not one path", () =>
        {
            const refusal = refusalOf(manifestWith({
                exports: { "./http": { types: "./dist/types/modules/Http/main.d.ts", default: "./src/modules/Http/main.ts" } },
            }));

            expect(refusal.entryPoint).toBe("./http");
            expect(refusal.message).toContain("its target is not a plain path");
        });

        test("a target outside src/", () =>
        {
            const refusal = refusalOf(manifestWith({ exports: { "./http": "./dist/http.ts" } }));

            expect(refusal.entryPoint).toBe("./http");
            expect(refusal.message).toContain("is not a .ts file under src/");
        });

        test("a target that is not a TypeScript source file", () =>
        {
            expect(refusalOf(manifestWith({ exports: { "./http": "./src/http.js" } })).message)
                .toContain("is not a .ts file under src/");
        });

        test("a target that is already a declaration file", () =>
        {
            expect(refusalOf(manifestWith({ exports: { "./http": "./src/http.d.ts" } })).message)
                .toContain("is not a .ts file under src/");
        });

        test("a target that starts under src/ and climbs out of it", () =>
        {
            const refusal = refusalOf(manifestWith({ exports: { "./http": "./src/../release/http.ts" } }));

            expect(refusal.entryPoint).toBe("./http");
            expect(refusal.message).toContain("leaves src/");
        });

        test("a pattern whose target holds no wildcard", () =>
        {
            const refusal = refusalOf(manifestWith({ imports: { "#sample/*": "./src/main.ts" } }));

            expect(refusal.entryPoint).toBe("#sample/*");
            expect(refusal.message).toContain("must both hold a wildcard, or neither");
        });

        test("a target with a wildcard under a path that holds none", () =>
        {
            expect(refusalOf(manifestWith({ exports: { "./http": "./src/*.ts" } })).message)
                .toContain("must both hold a wildcard, or neither");
        });

        test("an 'exports' path that is neither '.' nor a './' subpath", () =>
        {
            const refusal = refusalOf(manifestWith({ exports: { http: "./src/http.ts" } }));

            expect(refusal.entryPoint).toBe("http");
            expect(refusal.message).toContain("an 'exports' path is '.' or starts with './'");
        });

        test("an 'imports' path that does not start with '#'", () =>
        {
            const refusal = refusalOf(manifestWith({ imports: { "sample/*": "./src/*.ts" } }));

            expect(refusal.entryPoint).toBe("sample/*");
            expect(refusal.message).toContain("an 'imports' path starts with '#'");
        });

        test("a manifest with no 'exports' object", () =>
        {
            expect(refusalOf(manifestWith({ exports: undefined })).message).toContain("the manifest has no 'exports' object");
        });

        test("a manifest with no 'imports' object", () =>
        {
            expect(refusalOf(manifestWith({ imports: ["./src/main.ts"] })).message)
                .toContain("the manifest has no 'imports' object");
        });

        test("a manifest with no package name, whose imports could not be written", () =>
        {
            expect(refusalOf(manifestWith({ name: "" })).message).toContain("the manifest has no package name");
        });

        test("a manifest that is not an object", () =>
        {
            expect(refusalOf(null).message).toContain("the manifest is not an object");
            expect(refusalOf(["sample"]).message).toContain("the manifest is not an object");
        });
    });

    describe("the framework's own manifest", () =>
    {
        const frameworkManifest = JSON.parse(
            readFileSync(joinPath(FRAMEWORK_ROOT, "package.json"), "utf-8")
        ) as FrameworkManifest;

        test("every entry point it declares is mapped, each export to the declaration of a source file that exists", async () =>
        {
            const compilerPaths = (await PackageEntryPoints.read(FRAMEWORK_ROOT)).compilerPathsInto(DECLARATIONS_ROOT);
            const exportedSubpaths = Object.keys(frameworkManifest.exports);

            // The framework exports its modules by subpath, so a manifest
            // read as holding none has stopped being read.
            expect(exportedSubpaths).toContain("./http");
            expect(Object.keys(compilerPaths)).toHaveLength(
                exportedSubpaths.length + Object.keys(frameworkManifest.imports).length
            );

            const declarationsWithoutSource = exportedSubpaths.filter((exportedSubpath) =>
            {
                const importSpecifier = exportedSubpath === "." ? "voltis" : `voltis/${exportedSubpath.slice("./".length)}`;
                const declarationPath = compilerPaths[importSpecifier]?.[0] ?? "";
                const sourcePath = joinPath(
                    FRAMEWORK_ROOT,
                    "src",
                    declarationPath.slice(DECLARATIONS_ROOT.length + 1).replace(/\.d\.ts$/u, ".ts")
                );

                return declarationPath.endsWith(".d.ts") === false || existsSync(sourcePath) === false;
            });

            expect(declarationsWithoutSource).toEqual([]);
        });

        test("its private import path, which every framework file imports through, leads into the declarations", async () =>
        {
            const compilerPaths = (await PackageEntryPoints.read(FRAMEWORK_ROOT)).compilerPathsInto(DECLARATIONS_ROOT);

            expect(compilerPaths["#voltis/*"]).toEqual([joinPath(DECLARATIONS_ROOT, "*")]);
        });
    });
});
