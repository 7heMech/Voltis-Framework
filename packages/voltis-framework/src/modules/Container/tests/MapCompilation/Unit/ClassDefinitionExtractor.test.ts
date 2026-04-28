import { describe, expect, test } from "bun:test";
import ts from "typescript";
import { ClassDefinitionExtractor } from "@voltis/modules/Container/MapCompilation/ClassDefinitionExtractor";
import { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";

function parseSource(sourceText: string): ts.SourceFile
{
    return ts.createSourceFile(
        "test.ts",
        sourceText,
        ts.ScriptTarget.ESNext,
        true,
        ts.ScriptKind.TS
    );
}

describe("ClassDefinitionExtractor", () => {
    describe("extract", () => {
        test("returns a single entry for a file with one class declaration", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource("export class Foo {}");

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.className).toBe("Foo");
            expect(extracted[0]?.exportKind).toBe(ClassExportKind.NAMED);
            expect(extracted[0]?.registryNamedExportIdentifier).toBe("Foo");
        });

        test("returns one entry per class in file order, regardless of export status", () => {
            // Non-exported classes are included because framework patterns such as
            // `bindController` declare a non-exported definition class and rely on the
            // container holding its metadata so it can be resolved via direct
            // constructor reference captured at bindController() call time.
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource(
                "export class Alpha {}\nclass Beta {}\nexport class Gamma {}"
            );

            const extracted = extractor.extract(sourceFile);

            expect(extracted.map((c) => c.className)).toEqual(["Alpha", "Beta", "Gamma"]);
            expect(extracted.map((c) => c.exportKind)).toEqual([
                ClassExportKind.NAMED,
                ClassExportKind.NONE,
                ClassExportKind.NAMED,
            ]);
            expect(extracted.map((c) => c.registryNamedExportIdentifier)).toEqual([
                "Alpha",
                "Beta",
                "Gamma",
            ]);
        });

        test("marks export default class as default export kind", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource("export default class DefaultThing {}");

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.className).toBe("DefaultThing");
            expect(extracted[0]?.exportKind).toBe(ClassExportKind.DEFAULT);
            expect(extracted[0]?.registryNamedExportIdentifier).toBe("DefaultThing");
        });

        test("detects a class exported later via export { ClassName }", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource("class Foo {}\nexport { Foo };");

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.exportKind).toBe(ClassExportKind.NAMED);
            expect(extracted[0]?.registryNamedExportIdentifier).toBe("Foo");
        });

        test("detects a class exported later via export default ClassName", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource("class Foo {}\nexport default Foo;");

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.exportKind).toBe(ClassExportKind.DEFAULT);
            expect(extracted[0]?.registryNamedExportIdentifier).toBe("Foo");
        });

        test("uses the exported alias for export { Local as Public }", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource("class Foo {}\nexport { Foo as PublicFoo };");

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.className).toBe("Foo");
            expect(extracted[0]?.exportKind).toBe(ClassExportKind.NAMED);
            expect(extracted[0]?.registryNamedExportIdentifier).toBe("PublicFoo");
        });

        test("does not treat export { Foo } from \"./other\" as exporting the local class", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource('class Foo {}\nexport { Foo } from "./other";');

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.exportKind).toBe(ClassExportKind.NONE);
            expect(extracted[0]?.registryNamedExportIdentifier).toBe("Foo");
        });

        test("classifies a class as NAMED-via-alias when reached through `export const Alias = Class`", () => {
            // This is the prod-safe equivalent of the `bindController` fixture pattern:
            // the class itself stays unexported, but a bare-identifier const alias
            // gives the bundler a static export path the class registry can follow.
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource("class Foo {}\nexport const fooHandle = Foo;");

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.className).toBe("Foo");
            expect(extracted[0]?.exportKind).toBe(ClassExportKind.NAMED);
            expect(extracted[0]?.registryNamedExportIdentifier).toBe("fooHandle");
        });

        test("recognises the alias even inside a multi-declarator export const", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource("class Foo {}\nexport const noise = 1, fooHandle = Foo;");

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.exportKind).toBe(ClassExportKind.NAMED);
            expect(extracted[0]?.registryNamedExportIdentifier).toBe("fooHandle");
        });

        test("does NOT treat `export const x = wrap(Foo)` as a static export path of Foo", () => {
            // A function call between the alias and the class breaks the bundler's
            // static export chain — the value the bundler will export is whatever
            // `wrap(Foo)` returns, not the class itself. Honouring this AST shape
            // would silently bind the wrong runtime value into the class registry.
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource("class Foo {}\nexport const fooHandle = wrap(Foo);");

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.exportKind).toBe(ClassExportKind.NONE);
            expect(extracted[0]?.registryNamedExportIdentifier).toBe("Foo");
        });

        test("does NOT treat `export const x = Foo.SomeStatic` as a static export path of Foo", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource("class Foo {}\nexport const fooStatic = Foo.something;");

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.exportKind).toBe(ClassExportKind.NONE);
        });

        test("declaration-export wins over an alias when both forms are present", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource("export class Foo {}\nexport const fooHandle = Foo;");

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.exportKind).toBe(ClassExportKind.NAMED);
            expect(extracted[0]?.registryNamedExportIdentifier).toBe("Foo");
        });

        test("skips non-class statements (imports, functions, variables, interfaces)", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource(`
                import ts from "typescript";
                export function helper(): void {}
                export const value = 1;
                export interface ISomething {}
                export class Real {}
            `);

            const extracted = extractor.extract(sourceFile);

            expect(extracted).toHaveLength(1);
            expect(extracted[0]?.className).toBe("Real");
        });

        test("returns an empty array for a file with no class declarations", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource("export const x = 1;\nexport function helper() {}");

            expect(extractor.extract(sourceFile)).toEqual([]);
        });
    });
});
