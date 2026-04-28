import { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";
import ts from "typescript";

export type ExtractedClassDefinition = {
    readonly className: string;
    readonly classDeclaration: ts.ClassDeclaration;
    /**
     * Whether the class is exported from the module, and if so whether it is a
     * named export (`export class Foo`, `export { Foo }`, `export { Foo as Bar }`)
     * or the module default (`export default class Foo`, `export default Foo`).
     * The class registry emitter uses this to emit the correct static import shape.
     */
    readonly exportKind: ClassExportKind;
    /**
     * Identifier used in `import { … as alias }` when {@link exportKind} is `named`.
     * Equals `className` for declaration exports and `export { Foo }`; equals the
     * exported alias for `export { Foo as Bar }`.
     */
    readonly registryNamedExportIdentifier: string;
};

type DetachedExportMatch =
    | {
          readonly exportKind: typeof ClassExportKind.DEFAULT;
      }
    | {
          readonly exportKind: typeof ClassExportKind.NAMED;
          readonly namedExportIdentifier: string;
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

            const className = statement.name.text;
            const exportSurface = this.resolveClassDeclarationExportSurface(statement, className, sourceFile);

            extractedClassDefinitions.push({
                className: className,
                classDeclaration: statement,
                exportKind: exportSurface.exportKind,
                registryNamedExportIdentifier: exportSurface.registryNamedExportIdentifier,
            });
        }

        return extractedClassDefinitions;
    }

    private resolveClassDeclarationExportSurface(
        classDeclaration: ts.ClassDeclaration,
        className: string,
        sourceFile: ts.SourceFile
    ): { exportKind: ClassExportKind; registryNamedExportIdentifier: string }
    {
        const exportKindFromDeclaration = this.resolveExportKindFromDeclarationModifiers(classDeclaration);

        if (exportKindFromDeclaration !== ClassExportKind.NONE)
        {
            return {
                exportKind: exportKindFromDeclaration,
                registryNamedExportIdentifier: className,
            };
        }

        const detachedExportMatch = this.resolveDetachedExportMatch(sourceFile, className);

        if (detachedExportMatch === null)
        {
            return {
                exportKind: ClassExportKind.NONE,
                registryNamedExportIdentifier: className,
            };
        }

        if (detachedExportMatch.exportKind === ClassExportKind.DEFAULT)
        {
            return {
                exportKind: ClassExportKind.DEFAULT,
                registryNamedExportIdentifier: className,
            };
        }

        return {
            exportKind: ClassExportKind.NAMED,
            registryNamedExportIdentifier: detachedExportMatch.namedExportIdentifier,
        };
    }

    private resolveExportKindFromDeclarationModifiers(classDeclaration: ts.ClassDeclaration): ClassExportKind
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

    /**
     * Detects `export { LocalName }`, `export { LocalName as PublicName }`, and
     * `export default LocalName` that reference a class declared elsewhere in the
     * same source file (no `export` keyword on the class declaration itself).
     */
    private resolveDetachedExportMatch(sourceFile: ts.SourceFile, className: string): DetachedExportMatch | null
    {
        let namedExportIdentifier: string | null = null;
        let hasDefaultExportOfClass = false;

        for (const statement of sourceFile.statements)
        {
            if (ts.isExportDeclaration(statement))
            {
                if (statement.isTypeOnly === true)
                {
                    continue;
                }

                if (statement.moduleSpecifier !== undefined)
                {
                    continue;
                }

                const exportClause = statement.exportClause;

                if (exportClause === undefined || !ts.isNamedExports(exportClause))
                {
                    continue;
                }

                for (const element of exportClause.elements)
                {
                    if (element.isTypeOnly === true)
                    {
                        continue;
                    }

                    const localBinding =
                        element.propertyName !== undefined ? element.propertyName.text : element.name.text;

                    if (localBinding === className)
                    {
                        namedExportIdentifier = element.name.text;
                    }
                }
            }

            if (ts.isExportAssignment(statement) && statement.isExportEquals !== true)
            {
                const expression = statement.expression;

                if (ts.isIdentifier(expression) && expression.text === className)
                {
                    hasDefaultExportOfClass = true;
                }
            }
        }

        if (hasDefaultExportOfClass)
        {
            return { exportKind: ClassExportKind.DEFAULT };
        }

        if (namedExportIdentifier !== null)
        {
            return {
                exportKind: ClassExportKind.NAMED,
                namedExportIdentifier: namedExportIdentifier,
            };
        }

        return null;
    }
}
