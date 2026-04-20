import ts from "typescript";

export type ExtractedClassDefinition = {
    readonly className: string;
    readonly isExported: boolean;
    readonly classDeclaration: ts.ClassDeclaration;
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
                isExported: this.hasExportModifier(statement),
                classDeclaration: statement,
            });
        }

        return extractedClassDefinitions;
    }

    private hasExportModifier(classDeclaration: ts.ClassDeclaration): boolean
    {
        if (classDeclaration.modifiers === undefined)
        {
            return false;
        }

        for (const modifier of classDeclaration.modifiers)
        {
            if (modifier.kind === ts.SyntaxKind.ExportKeyword)
            {
                return true;
            }
        }

        return false;
    }
}
