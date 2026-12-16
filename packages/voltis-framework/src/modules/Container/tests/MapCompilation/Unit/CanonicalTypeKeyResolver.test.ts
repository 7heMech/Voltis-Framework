import { describe, expect, test } from "bun:test";
import { CanonicalTypeKeyResolver } from "#voltis/modules/Container/MapCompilation/CanonicalTypeKeyResolver";
import { ImportResolutionMapBuilder } from "#voltis/modules/Container/MapCompilation/ImportResolutionMapBuilder";
import { ImportSpecifierResolver } from "#voltis/modules/Container/MapCompilation/ImportSpecifierResolver";
import { SourceFileParser } from "#voltis/modules/Container/MapCompilation/SourceFileParser";
import type { ParsedSourceFile } from "#voltis/modules/Container/MapCompilation/SourceFileParser";

function parse(relativePath: string, sourceText: string): ParsedSourceFile
{
    const parser = new SourceFileParser();
    return parser.parse(`/app/${relativePath}`, relativePath, sourceText);
}

function buildResolverFromSources(sources: readonly ParsedSourceFile[]): CanonicalTypeKeyResolver
{
    const importSpecifierResolver = new ImportSpecifierResolver("/app", [], ["modules", "shared"]);
    const importResolutionMap = new ImportResolutionMapBuilder(importSpecifierResolver).build(sources);

    return new CanonicalTypeKeyResolver(importResolutionMap);
}

describe("CanonicalTypeKeyResolver", () => {
    describe("resolve", () => {
        test("returns the canonical key for a locally-declared class referenced by the same file", () => {
            const resolver = buildResolverFromSources([
                parse("modules/Foo/Service.ts", "export class Service {}"),
            ]);

            const canonicalKey = resolver.resolve("modules/Foo/Service.ts", "Service");

            expect(canonicalKey).toBe("modules/Foo/Service.ts#Service");
        });

        test("traces a directly-imported class to its origin canonical key", () => {
            const resolver = buildResolverFromSources([
                parse(
                    "modules/Foo/Consumer.ts",
                    "import { Service } from \"./Service\";\nexport class Consumer {}"
                ),
                parse("modules/Foo/Service.ts", "export class Service {}"),
            ]);

            const canonicalKey = resolver.resolve("modules/Foo/Consumer.ts", "Service");

            expect(canonicalKey).toBe("modules/Foo/Service.ts#Service");
        });

        test("traces an aliased import (import { Service as Alias }) back to the original export name", () => {
            const resolver = buildResolverFromSources([
                parse(
                    "modules/Foo/Consumer.ts",
                    "import { Service as Alias } from \"./Service\";\nexport class Consumer {}"
                ),
                parse("modules/Foo/Service.ts", "export class Service {}"),
            ]);

            const canonicalKey = resolver.resolve("modules/Foo/Consumer.ts", "Alias");

            expect(canonicalKey).toBe("modules/Foo/Service.ts#Service");
        });

        test("traces a re-export chain (barrel file) to the origin class key", () => {
            const resolver = buildResolverFromSources([
                parse(
                    "modules/Foo/index.ts",
                    "export { Service as ReExported } from \"./Service\";"
                ),
                parse(
                    "modules/Foo/Consumer.ts",
                    "import { ReExported } from \"./index\";\nexport class Consumer {}"
                ),
                parse("modules/Foo/Service.ts", "export class Service {}"),
            ]);

            const canonicalKey = resolver.resolve("modules/Foo/Consumer.ts", "ReExported");

            expect(canonicalKey).toBe("modules/Foo/Service.ts#Service");
        });

        test("returns null when the declared type is not a known symbol in the file", () => {
            const resolver = buildResolverFromSources([
                parse("modules/Foo/Service.ts", "export class Service {}"),
            ]);

            expect(resolver.resolve("modules/Foo/Service.ts", "UnknownType")).toBeNull();
        });

        test("buildLocalClassKey produces the same format as the instance resolve for local classes", () => {
            expect(
                CanonicalTypeKeyResolver.buildLocalClassKey("modules/Foo/Service.ts", "Service")
            ).toBe("modules/Foo/Service.ts#Service");
        });
    });
});
