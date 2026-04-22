import ts from "typescript";

export type ExtractedClassDefinition = {
    readonly className: string;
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
                classDeclaration: statement,
            });
        }

        return extractedClassDefinitions;
    }
}
