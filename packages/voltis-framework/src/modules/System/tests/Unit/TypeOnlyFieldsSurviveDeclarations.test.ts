import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * No published class declares a type-only field as private. A field
 * written with `declare` exists only for the compiler: it carries a
 * type, often a type parameter nothing else in the class uses, and a
 * refusal elsewhere in the class rests on it. An installed application
 * reads the framework's types from declaration files, and a
 * declaration file keeps a private member's name but drops its type,
 * so a private field of this kind checks nothing there. This file reads
 * every source file the package publishes and fails on such a field at
 * once, ahead of `bun run typecheck:declarations`, which finds the
 * refusals it would lose.
 */

type TypeOnlyField = {
    readonly className: string;
    readonly fieldName: string;
    readonly isPrivate: boolean;
};

const FRAMEWORK_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const SOURCE_ROOT = joinPath(FRAMEWORK_ROOT, "src");

/**
 * A file is parsed only when it may declare such a field. Most files
 * that use the word hold it in a comment or in "declaration".
 */
const MAY_DECLARE_A_TYPE_ONLY_FIELD = /\bdeclare\s+(?:public|protected|private|static|readonly)\b|\b(?:public|protected|private|static)\s+declare\b/u;

function typeOnlyFieldsIn(fileName: string, sourceText: string): TypeOnlyField[]
{
    const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.ESNext, true);
    const typeOnlyFields: TypeOnlyField[] = [];

    function collectFrom(node: ts.Node): void
    {
        if (ts.isPropertyDeclaration(node))
        {
            const modifierKinds = (node.modifiers ?? []).map((modifier) => modifier.kind);

            if (modifierKinds.includes(ts.SyntaxKind.DeclareKeyword))
            {
                const owningClass = node.parent;

                typeOnlyFields.push({
                    className: ts.isClassLike(owningClass) ? (owningClass.name?.text ?? "(unnamed class)") : "(no class)",
                    fieldName: node.name.getText(sourceFile),
                    isPrivate: modifierKinds.includes(ts.SyntaxKind.PrivateKeyword),
                });
            }
        }

        ts.forEachChild(node, collectFrom);
    }

    collectFrom(sourceFile);

    return typeOnlyFields;
}

function publishedSourceFiles(): string[]
{
    return [...new Bun.Glob("**/*.ts").scanSync({ cwd: SOURCE_ROOT })]
        .map((relativePath) => relativePath.split("\\").join("/"))
        .filter((relativePath) => relativePath.includes("/tests/") === false)
        .filter((relativePath) => relativePath.startsWith("modules/Testing/") === false)
        .filter((relativePath) => relativePath.endsWith(".d.ts") === false);
}

describe("type-only fields and the declaration files", () =>
{
    describe("how a type-only field is recognised", () =>
    {
        test("a field written 'declare private' is a private type-only field", () =>
        {
            const fields = typeOnlyFieldsIn("Sample.ts", "class Sample<Kind> { declare private readonly kindVariance: () => Kind; }");

            expect(fields).toEqual([{ className: "Sample", fieldName: "kindVariance", isPrivate: true }]);
        });

        test("so is one written with the two words the other way round", () =>
        {
            const fields = typeOnlyFieldsIn("Sample.ts", "class Sample<Kind> { private declare readonly kindVariance: () => Kind; }");

            expect(fields).toEqual([{ className: "Sample", fieldName: "kindVariance", isPrivate: true }]);
        });

        test("a protected or public one is a type-only field that is not private", () =>
        {
            const fields = typeOnlyFieldsIn(
                "Sample.ts",
                "class Sample<Kind> { declare protected readonly kindVariance: () => Kind; declare public readonly $kind: Kind; }"
            );

            expect(fields).toEqual([
                { className: "Sample", fieldName: "kindVariance", isPrivate: false },
                { className: "Sample", fieldName: "$kind", isPrivate: false },
            ]);
        });

        test("a private field that holds a value is not type-only: its type is the class's own business", () =>
        {
            expect(typeOnlyFieldsIn("Sample.ts", "class Sample { private readonly attempts: number = 0; }")).toEqual([]);
        });
    });

    test("no published source file declares a private type-only field", () =>
    {
        const typeOnlyFieldsByFile = publishedSourceFiles()
            .map((relativePath) => ({ relativePath, sourceText: readFileSync(joinPath(SOURCE_ROOT, relativePath), "utf-8") }))
            .filter(({ sourceText }) => MAY_DECLARE_A_TYPE_ONLY_FIELD.test(sourceText))
            .flatMap(({ relativePath, sourceText }) => typeOnlyFieldsIn(relativePath, sourceText).map(
                (typeOnlyField) => ({ relativePath, ...typeOnlyField })
            ));

        // The ORM's repository query carries its third type parameter in
        // such a field, so a scan that does not find it has stopped
        // seeing type-only fields. Whether it is private is judged
        // below, with every other field.
        expect(typeOnlyFieldsByFile.map(
            (typeOnlyField) => `${typeOnlyField.relativePath}: ${typeOnlyField.className}.${typeOnlyField.fieldName}`
        )).toContain("modules/Database/Orm/Repositories/RepositoryQuery.ts: RepositoryQuery.loadsRelationsVariance");

        const privateTypeOnlyFields = typeOnlyFieldsByFile
            .filter((typeOnlyField) => typeOnlyField.isPrivate)
            .map((typeOnlyField) =>
                `${typeOnlyField.relativePath}: ${typeOnlyField.className}.${typeOnlyField.fieldName} is 'declare private'. ` +
                "Declare it 'protected': a declaration file drops a private member's type, so an installed application would not be checked by it."
            );

        expect(privateTypeOnlyFields).toEqual([]);
    });
});
