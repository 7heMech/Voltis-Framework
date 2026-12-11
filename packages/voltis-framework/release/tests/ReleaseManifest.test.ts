import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { InvalidPackageManifestError } from "../Errors/InvalidPackageManifestError";
import { UnsupportedEntryPointError } from "../Errors/UnsupportedEntryPointError";
import { ReleaseManifest } from "../ReleaseManifest";

/**
 * The published `package.json`, made from the committed one. It is what
 * sends an installed application's type-check to the declaration files
 * while Bun and a bundler keep loading the source, so a wrong entry here
 * either breaks an application's types or sends its type-check back into
 * the framework's source. This file pins each field the published
 * manifest changes, that it changes no other, and each committed
 * manifest it refuses to publish from.
 */

type ConditionalEntry = {
    readonly types: string;
    readonly default: string;
};

const FRAMEWORK_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function committedManifestWith(overrides: Record<string, unknown>): Record<string, unknown>
{
    return {
        name: "sample",
        version: "1.2.3",
        type: "module",
        files: ["src", "bin", "!src/**/tests/**"],
        imports: { "#sample/*": "./src/*.ts" },
        exports: { ".": "./src/main.ts", "./http": "./src/modules/Http/main.ts" },
        scripts: { test: "bun test" },
        dependencies: { luxon: "3.7.2" },
        ...overrides,
    };
}

function refusalOf(committedManifest: unknown): Error
{
    try
    {
        ReleaseManifest.fromCommitted(committedManifest);
    }
    catch (refusal)
    {
        if (refusal instanceof Error)
        {
            return refusal;
        }

        throw refusal;
    }

    throw new Error("The manifest was accepted, where a refusal was expected.");
}

describe("ReleaseManifest", () =>
{
    describe("what the published manifest changes", () =>
    {
        const publishedManifest = ReleaseManifest.fromCommitted(committedManifestWith({}));
        const publishedExports = publishedManifest["exports"] as Record<string, ConditionalEntry>;
        const publishedImports = publishedManifest["imports"] as Record<string, ConditionalEntry>;

        test("each exported path names the declaration of its own source file, and keeps that source file as its default", () =>
        {
            expect(publishedExports).toEqual({
                ".": { types: "./dist/types/main.d.ts", default: "./src/main.ts" },
                "./http": { types: "./dist/types/modules/Http/main.d.ts", default: "./src/modules/Http/main.ts" },
            });
        });

        test("types is written before default in every entry, since a resolver takes the first condition that fits", () =>
        {
            const keyOrders = [...Object.values(publishedExports), ...Object.values(publishedImports)]
                .map((conditionalEntry) => Object.keys(conditionalEntry));

            expect(keyOrders).toEqual([["types", "default"], ["types", "default"], ["types", "default"]]);
        });

        test("the private import pattern leads to the declarations too, keeping its wildcard and naming the declaration extension", () =>
        {
            expect(publishedImports).toEqual({
                "#sample/*": { types: "./dist/types/*.d.ts", default: "./src/*.ts" },
            });
        });

        test("the types field names the declaration of the package's '.' export", () =>
        {
            expect(publishedManifest["types"]).toBe("./dist/types/main.d.ts");
        });

        test("the files list gains the declarations folder, after the committed entries in their order", () =>
        {
            expect(publishedManifest["files"]).toEqual(["src", "bin", "!src/**/tests/**", "dist/types"]);
        });

        test("every other field is published as committed", () =>
        {
            const committedManifest = committedManifestWith({});
            const changedFields = ["exports", "imports", "types", "files"];
            const otherPublishedFields = Object.fromEntries(
                Object.entries(publishedManifest).filter(([fieldName]) => changedFields.includes(fieldName) === false)
            );
            const otherCommittedFields = Object.fromEntries(
                Object.entries(committedManifest).filter(([fieldName]) => changedFields.includes(fieldName) === false)
            );

            expect(otherPublishedFields).toEqual(otherCommittedFields);
        });

        test("the committed manifest it was given is left as it was", () =>
        {
            const committedManifest = committedManifestWith({});

            ReleaseManifest.fromCommitted(committedManifest);

            expect(committedManifest).toEqual(committedManifestWith({}));
        });
    });

    describe("a committed manifest it does not publish from", () =>
    {
        test("one that already has a types field: the committed manifest never names declarations", () =>
        {
            const refusal = refusalOf(committedManifestWith({ types: "./dist/types/main.d.ts" }));

            expect(refusal).toBeInstanceOf(InvalidPackageManifestError);
            expect(refusal.message).toContain("the committed manifest must not name declarations");
        });

        test("one whose exports already hold conditions", () =>
        {
            const refusal = refusalOf(committedManifestWith({
                exports: { ".": { types: "./dist/types/main.d.ts", default: "./src/main.ts" } },
            }));

            expect(refusal).toBeInstanceOf(UnsupportedEntryPointError);
            expect(refusal.message).toContain("its target is not a plain path");
        });

        test("one with no files list, which would leave what is published unsaid", () =>
        {
            const refusal = refusalOf(committedManifestWith({ files: undefined }));

            expect(refusal).toBeInstanceOf(InvalidPackageManifestError);
            expect(refusal.message).toContain("the committed manifest has no 'files' list");
        });

        test("one whose files list is empty, or holds something that is not a path", () =>
        {
            expect(refusalOf(committedManifestWith({ files: [] })).message).toContain("the committed manifest has no 'files' list");
            expect(refusalOf(committedManifestWith({ files: ["src", 7] })).message).toContain("the committed manifest has no 'files' list");
        });

        test("one whose files list already holds the declarations folder", () =>
        {
            const refusal = refusalOf(committedManifestWith({ files: ["src", "dist/types"] }));

            expect(refusal).toBeInstanceOf(InvalidPackageManifestError);
            expect(refusal.message).toContain("the committed list already holds 'dist/types'");
        });

        test("one that exports no '.' path, so its types field would name nothing", () =>
        {
            const refusal = refusalOf(committedManifestWith({ exports: { "./http": "./src/modules/Http/main.ts" } }));

            expect(refusal).toBeInstanceOf(UnsupportedEntryPointError);
            expect(refusal.message).toContain("the manifest exports no '.' path");
        });

        test("one with an entry point outside src/, which has no declaration", () =>
        {
            const refusal = refusalOf(committedManifestWith({ exports: { ".": "./bin/main.ts" } }));

            expect(refusal).toBeInstanceOf(UnsupportedEntryPointError);
            expect(refusal.message).toContain("is not a .ts file under src/");
        });

        test("something that is not a manifest at all", () =>
        {
            expect(refusalOf(null)).toBeInstanceOf(InvalidPackageManifestError);
            expect(refusalOf(["sample"]).message).toContain("the manifest is not an object");
        });
    });

    describe("the framework's own committed manifest", () =>
    {
        const committedManifest = JSON.parse(readFileSync(joinPath(FRAMEWORK_ROOT, "package.json"), "utf-8")) as {
            readonly exports: Readonly<Record<string, string>>;
            readonly files: readonly string[];
        };

        test("is one it publishes from: every exported path keeps its source file and gains a declaration under dist/types", () =>
        {
            const publishedExports = ReleaseManifest.fromCommitted(committedManifest)["exports"] as Record<string, ConditionalEntry>;

            // The framework exports its modules by subpath, so a manifest
            // read as holding none has stopped being read.
            expect(Object.keys(committedManifest.exports)).toContain("./http");
            expect(Object.keys(publishedExports)).toEqual(Object.keys(committedManifest.exports));

            for (const [exportedPath, sourceFile] of Object.entries(committedManifest.exports))
            {
                expect(publishedExports[exportedPath]?.default).toBe(sourceFile);
                expect(publishedExports[exportedPath]?.types).toBe(
                    sourceFile.replace("./src/", "./dist/types/").replace(/\.ts$/u, ".d.ts")
                );
            }
        });

        test("names what is published, and leaves the declarations folder to the published manifest", () =>
        {
            expect(committedManifest.files).toContain("src");
            expect(committedManifest.files).not.toContain(ReleaseManifest.DECLARATIONS_FOLDER_NAME);
        });
    });
});
