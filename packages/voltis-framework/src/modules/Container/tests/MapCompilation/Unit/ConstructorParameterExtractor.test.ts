import { describe, expect, test } from "bun:test";
import ts from "typescript";
import { ConstructorParameterExtractor } from "#voltis/modules/Container/MapCompilation/ConstructorParameterExtractor";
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

function createExtractor(): ConstructorParameterExtractor
{
    return new ConstructorParameterExtractor(new TypeReferenceNormaliser());
}

describe("ConstructorParameterExtractor", () => {
    describe("extract", () => {
        test("returns an empty array for a class with no constructor", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration("class Foo { public hello(): void {} }");

            expect(extractor.extract(classDeclaration)).toEqual([]);
        });

        test("returns an empty array for a class with an empty constructor", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration("class Foo { constructor() {} }");

            expect(extractor.extract(classDeclaration)).toEqual([]);
        });

        test("extracts a simple user-defined type parameter", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration(
                "class Foo { constructor(private readonly userRepository: UserRepository) {} }"
            );

            const parameters = extractor.extract(classDeclaration);

            expect(parameters).toEqual([
                {
                    name: "userRepository",
                    declaredTypeName: "UserRepository",
                    isOptional: false,
                    isPrimitive: false,
                },
            ]);
        });

        test("marks primitive type parameters with isPrimitive true", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration(
                "class Foo { constructor(id: string, count: number) {} }"
            );

            const parameters = extractor.extract(classDeclaration);

            expect(parameters).toEqual([
                { name: "id", declaredTypeName: "string", isOptional: false, isPrimitive: true },
                { name: "count", declaredTypeName: "number", isOptional: false, isPrimitive: true },
            ]);
        });

        test("marks parameters declared with a question token as optional", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration(
                "class Foo { constructor(tag?: string) {} }"
            );

            expect(extractor.extract(classDeclaration)).toEqual([
                { name: "tag", declaredTypeName: "string", isOptional: true, isPrimitive: true },
            ]);
        });

        test("marks parameters with a default initialiser as optional", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration(
                "class Foo { constructor(retries: number = 3) {} }"
            );

            expect(extractor.extract(classDeclaration)).toEqual([
                { name: "retries", declaredTypeName: "number", isOptional: true, isPrimitive: true },
            ]);
        });

        test("records a destructured parameter as <destructured> with null declared type", () => {
            const extractor = createExtractor();
            const classDeclaration = parseClassDeclaration(
                "class Foo { constructor({ alpha }: { alpha: string }) {} }"
            );

            expect(extractor.extract(classDeclaration)).toEqual([
                { name: "<destructured>", declaredTypeName: null, isOptional: false, isPrimitive: false },
            ]);
        });
    });
});
