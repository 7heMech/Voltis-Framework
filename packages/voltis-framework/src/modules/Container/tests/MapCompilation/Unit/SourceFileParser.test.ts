import { describe, expect, test } from "bun:test";
import ts from "typescript";
import { SourceFileParser } from "@voltis/modules/Container/MapCompilation/SourceFileParser";

describe("SourceFileParser", () => {
    describe("parse", () => {
        test("returns a parsed source file with the original absolute and relative paths preserved", () => {
            const parser = new SourceFileParser();

            const parsed = parser.parse(
                "/abs/path/modules/Foo.ts",
                "modules/Foo.ts",
                "export class Foo {}"
            );

            expect(parsed.absolutePath).toBe("/abs/path/modules/Foo.ts");
            expect(parsed.relativePath).toBe("modules/Foo.ts");
            expect(parsed.sourceText).toBe("export class Foo {}");
            expect(parsed.sourceFile.kind).toBe(ts.SyntaxKind.SourceFile);
        });

        test("parses an empty source without throwing", () => {
            const parser = new SourceFileParser();

            expect(() => parser.parse("/abs/Empty.ts", "Empty.ts", "")).not.toThrow();
        });

        test("parses a source containing a class declaration into the AST correctly", () => {
            const parser = new SourceFileParser();

            const parsed = parser.parse(
                "/abs/Foo.ts",
                "Foo.ts",
                "export class Foo { public bar(): void {} }"
            );

            const classDeclarationStatements = parsed.sourceFile.statements.filter(ts.isClassDeclaration);
            expect(classDeclarationStatements).toHaveLength(1);
            expect(classDeclarationStatements[0]?.name?.text).toBe("Foo");
        });
    });
});
