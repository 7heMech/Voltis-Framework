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
