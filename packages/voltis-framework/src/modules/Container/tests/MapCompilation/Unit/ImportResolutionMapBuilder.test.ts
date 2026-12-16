import { describe, expect, test } from "bun:test";
import { ImportResolutionMapBuilder } from "#voltis/modules/Container/MapCompilation/ImportResolutionMapBuilder";
import { ImportSpecifierResolver } from "#voltis/modules/Container/MapCompilation/ImportSpecifierResolver";
import { SourceFileParser } from "#voltis/modules/Container/MapCompilation/SourceFileParser";
import type { ParsedSourceFile } from "#voltis/modules/Container/MapCompilation/SourceFileParser";

function createResolver(): ImportSpecifierResolver
{
    return new ImportSpecifierResolver("/app", [], ["modules", "shared"]);
}

function parse(relativePath: string, sourceText: string): ParsedSourceFile
{
    const parser = new SourceFileParser();
    return parser.parse(`/app/${relativePath}`, relativePath, sourceText);
}

describe("ImportResolutionMapBuilder", () => {
    describe("local class declarations", () => {
        test("records each local class under its declared name as kind: local-class", () => {
            const builder = new ImportResolutionMapBuilder(createResolver());

            const map = builder.build([parse("modules/Foo/Service.ts", "export class Service {}")]);

            const origin = map.lookupSymbol("modules/Foo/Service.ts", "Service");
            expect(origin?.kind).toBe("local-class");
            if (origin?.kind === "local-class")
            {
                expect(origin.local.declaringFileRelativePath).toBe("modules/Foo/Service.ts");
                expect(origin.local.originalClassName).toBe("Service");
            }
        });
    });

    describe("named imports", () => {
        test("records a plain named import pointing at the origin file and original export name", () => {
            const builder = new ImportResolutionMapBuilder(createResolver());

            const map = builder.build([
                parse(
                    "modules/Foo/Consumer.ts",
                    "import { Service } from \"./Service\";\nexport class Consumer {}"
                ),
                parse("modules/Foo/Service.ts", "export class Service {}"),
            ]);

            const origin = map.lookupSymbol("modules/Foo/Consumer.ts", "Service");
            expect(origin?.kind).toBe("imported");
            if (origin?.kind === "imported")
            {
                expect(origin.imported.targetFileRelativePath).toBe("modules/Foo/Service.ts");
                expect(origin.imported.originalExportName).toBe("Service");
            }
        });

        test("records an aliased import mapping the local alias to the original export name", () => {
            const builder = new ImportResolutionMapBuilder(createResolver());

            const map = builder.build([
                parse(
                    "modules/Foo/Consumer.ts",
                    "import { Service as Alias } from \"./Service\";\nexport class Consumer {}"
                ),
                parse("modules/Foo/Service.ts", "export class Service {}"),
            ]);

            const origin = map.lookupSymbol("modules/Foo/Consumer.ts", "Alias");
            expect(origin?.kind).toBe("imported");
            if (origin?.kind === "imported")
            {
                expect(origin.imported.originalExportName).toBe("Service");
            }
        });
    });

    describe("re-exports", () => {
        test("records a named re-export as kind: re-exported with the original export name preserved", () => {
            const builder = new ImportResolutionMapBuilder(createResolver());

            const map = builder.build([
                parse(
                    "modules/Foo/index.ts",
                    "export { Service as ReExported } from \"./Service\";"
                ),
                parse("modules/Foo/Service.ts", "export class Service {}"),
            ]);

            const origin = map.lookupSymbol("modules/Foo/index.ts", "ReExported");
            expect(origin?.kind).toBe("re-exported");
            if (origin?.kind === "re-exported")
            {
                expect(origin.imported.targetFileRelativePath).toBe("modules/Foo/Service.ts");
                expect(origin.imported.originalExportName).toBe("Service");
            }
        });
    });

    describe("ignored import shapes", () => {
        test("skips namespace imports (import * as)", () => {
            const builder = new ImportResolutionMapBuilder(createResolver());

            const map = builder.build([
                parse(
                    "modules/Foo/Consumer.ts",
                    "import * as Everything from \"./Service\";\nexport class Consumer {}"
                ),
                parse("modules/Foo/Service.ts", "export class Service {}"),
            ]);

            expect(map.lookupSymbol("modules/Foo/Consumer.ts", "Everything")).toBeNull();
        });

        test("skips imports whose target is out-of-scope (bare package imports)", () => {
            const builder = new ImportResolutionMapBuilder(createResolver());

            const map = builder.build([
                parse(
                    "modules/Foo/Consumer.ts",
                    "import { something } from \"typescript\";\nexport class Consumer {}"
                ),
            ]);

            expect(map.lookupSymbol("modules/Foo/Consumer.ts", "something")).toBeNull();
        });
    });
});
