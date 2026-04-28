import { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";
import ts from "typescript";

export type ExtractedClassDefinition = {
    readonly className: string;
    readonly classDeclaration: ts.ClassDeclaration;
    /**
     * Whether the class is exported from the module, and if so whether it is a
     * named export (`export class Foo`) or the module default (`export default class Foo`).
     * The class registry emitter uses this to emit the correct static import shape.
     */
    readonly exportKind: ClassExportKind;
};

export class ClassDefinitionExtractor
{
    public extract(sourceFile: ts.SourceFile): ExtractedClassDefinition[]
    {
        const extractedClassDefinitions: ExtractedClassDefinition[] = [];

        for (const statement of sourceFile.statements)
        {
            if (!ts.isClassDeclaration(statement))
            {
                continue;
            }

            if (statement.name === undefined)
            {
                continue;
            }

            extractedClassDefinitions.push({
                className: statement.name.text,
                classDeclaration: statement,
                exportKind: this.resolveClassExportKind(statement),
            });
        }

        return extractedClassDefinitions;
    }

    private resolveClassExportKind(classDeclaration: ts.ClassDeclaration): ClassExportKind
    {
        const modifiers = classDeclaration.modifiers;

        if (modifiers === undefined)
        {
            return ClassExportKind.NONE;
        }

        let hasExportKeyword = false;
        let hasDefaultKeyword = false;

        for (const modifier of modifiers)
        {
            if (modifier.kind === ts.SyntaxKind.ExportKeyword)
            {
                hasExportKeyword = true;
            }

            if (modifier.kind === ts.SyntaxKind.DefaultKeyword)
            {
                hasDefaultKeyword = true;
            }
        }

        if (hasExportKeyword && hasDefaultKeyword)
        {
            return ClassExportKind.DEFAULT;
        }

        if (hasExportKeyword)
        {
            return ClassExportKind.NAMED;
        }

        return ClassExportKind.NONE;
    }
}
