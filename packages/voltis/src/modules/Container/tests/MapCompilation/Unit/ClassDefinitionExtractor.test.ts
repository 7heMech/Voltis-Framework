import { describe, expect, test } from "bun:test";
import ts from "typescript";
import { ClassDefinitionExtractor } from "@voltis/modules/Container/MapCompilation/ClassDefinitionExtractor";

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
            expect(extracted[0]?.isExported).toBe(true);
        });

        test("returns one entry per class in file order", () => {
            const extractor = new ClassDefinitionExtractor();
            const sourceFile = parseSource(
                "export class Alpha {}\nclass Beta {}\nexport class Gamma {}"
            );

            const extracted = extractor.extract(sourceFile);

            expect(extracted.map((c) => c.className)).toEqual(["Alpha", "Beta", "Gamma"]);
            expect(extracted.map((c) => c.isExported)).toEqual([true, false, true]);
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
