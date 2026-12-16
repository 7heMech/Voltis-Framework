import { ClassExportKind } from "#voltis/modules/Container/Types/ClassMetadata";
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
     * Detects every export shape that gives a non-`export class` declaration a
     * static export path the bundler can follow:
     *
     * - `export { LocalName }` and `export { LocalName as PublicName }`
     * - `export default LocalName`
     * - `export const Alias = LocalName` (value alias to a local class identifier)
     *
     * The value-alias form is the elegant escape hatch that lets userland keep
     * a definition class private to its file (`class XControllerDefinition`)
     * while still exposing it to the prod class registry through any exported
     * `const` that points directly at the class. The bundler keeps the class
     * alive (it is referenced) and the registry imports it via the alias name,
     * so identity-based runtime lookups (`byConstructor.get(ctor)`) remain
     * minification-safe — `Function.prototype.name` is never consulted.
     */
    private resolveDetachedExportMatch(sourceFile: ts.SourceFile, className: string): DetachedExportMatch | null
    {
        let namedExportIdentifier: string | null = null;
        let hasDefaultExportOfClass = false;

        for (const statement of sourceFile.statements)
        {
            if (ts.isExportDeclaration(statement))
            {
                const matchedNamedExportIdentifier = this.matchNamedExportDeclaration(statement, className);

                if (matchedNamedExportIdentifier !== null)
                {
                    namedExportIdentifier = matchedNamedExportIdentifier;
                }

                continue;
            }

            if (ts.isExportAssignment(statement) && statement.isExportEquals !== true)
            {
                if (this.matchesDefaultExportOfLocalClass(statement, className))
                {
                    hasDefaultExportOfClass = true;
                }

                continue;
            }

            if (ts.isVariableStatement(statement))
            {
                const matchedAliasIdentifier = this.matchExportedConstAlias(statement, className);

                if (matchedAliasIdentifier !== null)
                {
                    namedExportIdentifier = matchedAliasIdentifier;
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

    private matchNamedExportDeclaration(
        exportDeclaration: ts.ExportDeclaration,
        className: string
    ): string | null
    {
        if (exportDeclaration.isTypeOnly === true)
        {
            return null;
        }

        if (exportDeclaration.moduleSpecifier !== undefined)
        {
            return null;
        }

        const exportClause = exportDeclaration.exportClause;

        if (exportClause === undefined || !ts.isNamedExports(exportClause))
        {
            return null;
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
                return element.name.text;
            }
        }

        return null;
    }

    private matchesDefaultExportOfLocalClass(
        exportAssignment: ts.ExportAssignment,
        className: string
    ): boolean
    {
        const expression = exportAssignment.expression;

        return ts.isIdentifier(expression) && expression.text === className;
    }

    /**
     * Matches `export const Alias = LocalClassName;` (single-declaration form
     * with an Identifier initialiser). Returns the alias identifier when the
     * initialiser refers to {@link className}.
     *
     * Multi-declarator statements (`export const a = X, b = Y`) are honoured:
     * each declarator is checked individually and the first matching alias is
     * returned. Initialisers that are anything other than a bare Identifier
     * (call expressions, member access, casts) intentionally do not match —
     * the bundler cannot prove the exported value is the class itself, so the
     * registry must not assume so either.
     */
    private matchExportedConstAlias(
        variableStatement: ts.VariableStatement,
        className: string
    ): string | null
    {
        if (!this.hasExportModifier(variableStatement))
        {
            return null;
        }

        for (const declaration of variableStatement.declarationList.declarations)
        {
            if (!ts.isIdentifier(declaration.name))
            {
                continue;
            }

            const initialiser = declaration.initializer;

            if (initialiser === undefined)
            {
                continue;
            }

            if (!ts.isIdentifier(initialiser))
            {
                continue;
            }

            if (initialiser.text === className)
            {
                return declaration.name.text;
            }
        }

        return null;
    }

    private hasExportModifier(node: ts.HasModifiers): boolean
    {
        const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;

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
