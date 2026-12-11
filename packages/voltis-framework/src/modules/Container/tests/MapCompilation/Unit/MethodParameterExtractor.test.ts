import { describe, expect, test } from "bun:test";
import ts from "typescript";
import { MethodParameterExtractor } from "#voltis/modules/Container/MapCompilation/MethodParameterExtractor";
import { TypeReferenceNormaliser } from "#voltis/modules/Container/MapCompilation/TypeReferenceNormaliser";

function parseClassDeclaration(sourceText: string): ts.ClassDeclaration
{
    const sourceFile = ts.createSourceFile(
        "test.ts",
        sourceText,
        ts.ScriptTarget.ESNext,
        true,
        ts.ScriptKind.TS
    );

    for (const statement of sourceFile.statements)
    {
        if (ts.isClassDeclaration(statement))
        {
            return statement;
        }
    }

    throw new Error("Test source did not contain a class declaration.");
}

function createExtractor(): MethodParameterExtractor
{
    return new MethodParameterExtractor(new TypeReferenceNormaliser());
}

describe("MethodParameterExtractor", () => {
    describe("extract", () => {
        test("extracts implicitly-public methods (no access keyword)", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration(
                "class Foo { handle(context: Context): void {} }"
            );

            const methodParameterMap = extractor.extract(classDeclaration);

            expect(methodParameterMap.has("handle")).toBe(true);
            expect(methodParameterMap.get("handle")).toEqual([
                { name: "context", declaredTypeName: "Context", isOptional: false, isPrimitive: false },
            ]);
        });

        test("extracts methods with an explicit public access modifier", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration(
                "class Foo { public handle(context: Context): void {} }"
            );

            expect(extractor.extract(classDeclaration).has("handle")).toBe(true);
        });

        test("skips private, protected, and static methods", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration(`
                class Foo {
                    public handle(): void {}
                    private internal(): void {}
                    protected hidden(): void {}
                    static factory(): void {}
                }
            `);

            const methodParameterMap = extractor.extract(classDeclaration);

            expect([...methodParameterMap.keys()].sort()).toEqual(["handle"]);
        });

        test("returns an empty parameter list for methods with no parameters", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration("class Foo { handle(): void {} }");

            expect(extractor.extract(classDeclaration).get("handle")).toEqual([]);
        });

        test("returns a map keyed by method name with correct parameter metadata per method", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration(`
                class Foo {
                    index(context: Context): void {}
                    show(context: Context, id: string): void {}
                }
            `);

            const methodParameterMap = extractor.extract(classDeclaration);

            expect(methodParameterMap.get("index")).toEqual([
                { name: "context", declaredTypeName: "Context", isOptional: false, isPrimitive: false },
            ]);
            expect(methodParameterMap.get("show")).toEqual([
                { name: "context", declaredTypeName: "Context", isOptional: false, isPrimitive: false },
                { name: "id", declaredTypeName: "string", isOptional: false, isPrimitive: true },
            ]);
        });

        test("records destructured method parameters as <destructured> with null declared type", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration(
                "class Foo { handle({ a }: { a: string }): void {} }"
            );

            expect(extractor.extract(classDeclaration).get("handle")).toEqual([
                { name: "<destructured>", declaredTypeName: null, isOptional: false, isPrimitive: false },
            ]);
        });
    });
});
