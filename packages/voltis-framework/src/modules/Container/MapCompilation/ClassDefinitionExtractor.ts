import ts from "typescript";

export type ExtractedClassDefinition = {
    readonly className: string;
    readonly classDeclaration: ts.ClassDeclaration;
    /**
     * True if the class declaration carries an `export` modifier (i.e. it is a
     * named export of the file). The class registry emitter only emits static
     * imports for exported classes — non-exported classes cannot be reached by
     * an import statement and are resolved exclusively via direct constructor
     * references captured at registration time.
     */
    readonly isExported: boolean;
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
                isExported: this.hasExportModifier(statement),
            });
        }

        return extractedClassDefinitions;
    }

    private hasExportModifier(classDeclaration: ts.ClassDeclaration): boolean
    {
        const modifiers = classDeclaration.modifiers;

        if (modifiers === undefined)
        {
            return false;
        }

        for (const modifier of modifiers)
        {
            if (modifier.kind === ts.SyntaxKind.ExportKeyword)
            {
                return true;
            }
        }

        return false;
    }
}
