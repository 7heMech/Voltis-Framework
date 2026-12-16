import { describe, expect, test } from "bun:test";
import ts from "typescript";
import { TypeReferenceNormaliser } from "#voltis/modules/Container/MapCompilation/TypeReferenceNormaliser";

function extractFirstConstructorParameterTypeNode(sourceText: string): ts.TypeNode | undefined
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
        if (!ts.isClassDeclaration(statement))
        {
            continue;
        }

        for (const member of statement.members)
        {
            if (!ts.isConstructorDeclaration(member))
            {
                continue;
            }

            return member.parameters[0]?.type;
        }
    }

    return undefined;
}

describe("TypeReferenceNormaliser", () => {
    describe("keyword / primitive types", () => {
        test.each<[string, string, boolean]>([
            ["class Foo { constructor(value: string) {} }", "string", true],
            ["class Foo { constructor(value: number) {} }", "number", true],
            ["class Foo { constructor(value: boolean) {} }", "boolean", true],
            ["class Foo { constructor(value: bigint) {} }", "bigint", true],
            ["class Foo { constructor(value: symbol) {} }", "symbol", true],
            ["class Foo { constructor(value: undefined) {} }", "undefined", true],
            ["class Foo { constructor(value: void) {} }", "void", true],
            ["class Foo { constructor(value: any) {} }", "any", true],
            ["class Foo { constructor(value: unknown) {} }", "unknown", true],
            ["class Foo { constructor(value: never) {} }", "never", true],
            ["class Foo { constructor(value: object) {} }", "object", true],
        ])("returns { baseTypeName: expectedName, isPrimitive: true } for %p", (source, expectedName, expectedIsPrimitive) => {
            const normaliser = new TypeReferenceNormaliser();
            const typeNode = extractFirstConstructorParameterTypeNode(source);

            const normalised = normaliser.normalise(typeNode);

            expect(normalised?.baseTypeName).toBe(expectedName);
            expect(normalised?.isPrimitive).toBe(expectedIsPrimitive);
        });
    });

    describe("type references", () => {
        test("returns the plain base type name with isPrimitive false for a user-defined type", () => {
            const normaliser = new TypeReferenceNormaliser();
            const typeNode = extractFirstConstructorParameterTypeNode(
                "class Foo { constructor(userRepository: UserRepository) {} }"
            );

            const normalised = normaliser.normalise(typeNode);

            expect(normalised?.baseTypeName).toBe("UserRepository");
            expect(normalised?.isPrimitive).toBe(false);
        });

        test("returns the leftmost identifier for a qualified type like Foo.Bar.Baz", () => {
            const normaliser = new TypeReferenceNormaliser();
            const typeNode = extractFirstConstructorParameterTypeNode(
                "class Foo { constructor(value: Alpha.Beta.Gamma) {} }"
            );

            const normalised = normaliser.normalise(typeNode);

            expect(normalised?.baseTypeName).toBe("Alpha");
            expect(normalised?.isPrimitive).toBe(false);
        });
    });

    describe("unsupported type shapes", () => {
        test.each<[string, string]>([
            ["class Foo { constructor(value: string | number) {} }", "union"],
            ["class Foo { constructor(value: string & number) {} }", "intersection"],
            ["class Foo { constructor(value: 'literal') {} }", "literal"],
            ["class Foo { constructor(value: () => void) {} }", "function type"],
            ["class Foo { constructor(value: [string, number]) {} }", "tuple"],
            ["class Foo { constructor(value: string[]) {} }", "array"],
            ["class Foo { constructor(value: { a: string }) {} }", "type literal"],
        ])("returns null for an unsupported shape: %p (%p)", (source) => {
            const normaliser = new TypeReferenceNormaliser();
            const typeNode = extractFirstConstructorParameterTypeNode(source);

            const normalised = normaliser.normalise(typeNode);

            expect(normalised).toBeNull();
        });

        test("returns null when the TypeNode is undefined", () => {
            const normaliser = new TypeReferenceNormaliser();

            expect(normaliser.normalise(undefined)).toBeNull();
        });
    });
});
