import { describe, expect, test } from "bun:test";
import { ImportSpecifierResolver } from "#voltis/modules/Container/MapCompilation/ImportSpecifierResolver";
import type { PathAliasMapping } from "#voltis/modules/Container/MapCompilation/ImportSpecifierResolver";

const exampleBasePath = "/app";

const exampleAliasMappings: readonly PathAliasMapping[] = [
    { aliasPrefix: "@modules/*", targetBaseRelativePath: "modules" },
    { aliasPrefix: "@shared/*", targetBaseRelativePath: "shared" },
    { aliasPrefix: "@app", targetBaseRelativePath: "." },
];

const exampleInScopePrefixes: readonly string[] = ["modules", "shared"];

function createResolver(): ImportSpecifierResolver
{
    return new ImportSpecifierResolver(exampleBasePath, exampleAliasMappings, exampleInScopePrefixes);
}

describe("ImportSpecifierResolver", () => {
    describe("relative imports", () => {
        test("resolves ./foo to a sibling file in-scope", () => {
            const resolver = createResolver();

            const resolution = resolver.resolve("modules/Billing/Service.ts", "./Other");

            expect(resolution.kind).toBe("in-scope");
            if (resolution.kind === "in-scope")
            {
                expect(resolution.targetRelativePath).toBe("modules/Billing/Other.ts");
            }
        });

        test("resolves ../ parent-directory imports in-scope", () => {
            const resolver = createResolver();

            const resolution = resolver.resolve(
                "modules/Billing/Application/Foo.ts",
                "../OtherService"
            );

            expect(resolution.kind).toBe("in-scope");
            if (resolution.kind === "in-scope")
            {
                expect(resolution.targetRelativePath).toBe("modules/Billing/OtherService.ts");
            }
        });

        test("marks a relative import escaping basePath as out-of-scope", () => {
            const resolver = createResolver();

            const resolution = resolver.resolve("modules/Foo.ts", "../../outside/File");

            expect(resolution.kind).toBe("out-of-scope");
        });
    });

    describe("path aliases", () => {
        test("resolves a wildcard alias import to the aliased directory", () => {
            const resolver = createResolver();

            const resolution = resolver.resolve("modules/X/Y.ts", "@modules/Billing/Service");

            expect(resolution.kind).toBe("in-scope");
            if (resolution.kind === "in-scope")
            {
                expect(resolution.targetRelativePath).toBe("modules/Billing/Service.ts");
            }
        });

        test("resolves an exact alias to the base path", () => {
            const resolver = createResolver();

            const resolution = resolver.resolve("modules/Foo.ts", "@app");

            expect(resolution.kind).toBe("out-of-scope");
        });
    });

    describe("out-of-scope imports", () => {
        test("bare npm package imports (no path prefix, no alias) are out-of-scope", () => {
            const resolver = createResolver();

            const resolution = resolver.resolve("modules/Foo.ts", "typescript");

            expect(resolution.kind).toBe("out-of-scope");
        });

        test("voltis/* package imports are out-of-scope (no alias match)", () => {
            const resolver = createResolver();

            const resolution = resolver.resolve("modules/Foo.ts", "voltis/http");

            expect(resolution.kind).toBe("out-of-scope");
        });

        test("targets that resolve outside the modules/shared scan roots are out-of-scope", () => {
            const resolver = createResolver();

            const resolution = resolver.resolve("modules/Foo.ts", "./../config/app");

            expect(resolution.kind).toBe("out-of-scope");
        });
    });

    describe("file extension canonicalisation", () => {
        test("appends .ts when the resolved path has no extension", () => {
            const resolver = createResolver();

            const resolution = resolver.resolve("modules/Foo.ts", "./Bar");

            expect(resolution.kind).toBe("in-scope");
            if (resolution.kind === "in-scope")
            {
                expect(resolution.targetRelativePath.endsWith(".ts")).toBe(true);
            }
        });

        test("leaves an explicit .ts extension intact", () => {
            const resolver = createResolver();

            const resolution = resolver.resolve("modules/Foo.ts", "./Bar.ts");

            expect(resolution.kind).toBe("in-scope");
            if (resolution.kind === "in-scope")
            {
                expect(resolution.targetRelativePath).toBe("modules/Bar.ts");
            }
        });

        test("leaves an explicit .tsx extension intact", () => {
            const resolver = createResolver();

            const resolution = resolver.resolve("modules/Foo.ts", "./Bar.tsx");

            expect(resolution.kind).toBe("in-scope");
            if (resolution.kind === "in-scope")
            {
                expect(resolution.targetRelativePath).toBe("modules/Bar.tsx");
            }
        });
    });
});
