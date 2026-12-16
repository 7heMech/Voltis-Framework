import { dirname } from "node:path";
import ts from "typescript";

/** A read of the name a class or a function carries, by the file and line it sits on. */
export type ClassNameRead = {
    readonly filePath: string;
    readonly line: number;
    readonly expression: string;
};

/**
 * Finds every read of a class's or a function's `name` in the files
 * given: `SomeClass.name`, `value.constructor.name`, `callback.name`,
 * the same through the string key `["name"]`, and `name` destructured
 * from a class or a function. A minifier renames classes and functions,
 * so in a minified build such a read gives another name, one an
 * unrelated class may share, and a lookup, a key or a message built
 * from it breaks there.
 *
 * The compiler's types tell these reads apart from the `name` a column,
 * a relation or an error instance carries as data: a read counts when
 * what it reads from is a class or a function — a type with a construct
 * or a call signature — or is reached through `constructor`. An error
 * class setting `this.name` reads nothing, since `this` is an instance,
 * and a class's or a function's own `name` is read-only, so no write
 * to one compiles.
 *
 * One program is built over the files, resolving their imports through
 * the tsconfig given, so a scan costs a compiler start-up: a suite over
 * real source puts its case behind the slow-test gate. A file with an
 * import that does not resolve is refused, since a class imported
 * through it would have no type for the scan to judge by.
 */
export class ClassNameReadScanner
{
    public static readonly displayName: string = "ClassNameReadScanner";

    public constructor(private readonly tsconfigPath: string)
    {
    }

    /** Every read of a class's or a function's name in `filePaths`, file by file in the order given. */
    public scan(filePaths: readonly string[]): readonly ClassNameRead[]
    {
        const program = this.programOver(filePaths);
        const checker = program.getTypeChecker();

        return filePaths.flatMap((filePath) => ClassNameReadScanner.readsIn(program, checker, filePath));
    }

    private programOver(filePaths: readonly string[]): ts.Program
    {
        const configFile = ts.readConfigFile(this.tsconfigPath, ts.sys.readFile);

        if (configFile.error !== undefined)
        {
            throw new Error(`The scan cannot read its tsconfig '${this.tsconfigPath}': ${ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n")}`);
        }

        const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(this.tsconfigPath));

        return ts.createProgram({ rootNames: [...filePaths], options: { ...parsedConfig.options, noEmit: true } });
    }

    private static readsIn(program: ts.Program, checker: ts.TypeChecker, filePath: string): readonly ClassNameRead[]
    {
        const sourceFile = program.getSourceFile(filePath);

        if (sourceFile === undefined)
        {
            throw new Error(`The scan reached no source file at '${filePath}'.`);
        }

        ClassNameReadScanner.requireEveryImportResolves(program, checker, sourceFile, filePath);

        const reads: ClassNameRead[] = [];
        const visitNode = (node: ts.Node): void =>
        {
            const readTarget = ClassNameReadScanner.nameReadTargetOf(node);

            if (readTarget !== null && ClassNameReadScanner.readsClassOrFunctionName(checker, readTarget))
            {
                reads.push({
                    filePath: filePath,
                    line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
                    expression: node.getText(sourceFile),
                });
            }

            ts.forEachChild(node, visitNode);
        };

        visitNode(sourceFile);

        return reads;
    }

    /**
     * Refuses a file with an import that does not resolve. A read counts
     * by the type of what it reads from, and a class imported from a
     * module the program cannot find has no type, so every read of its
     * name would be passed over and the scan would report none.
     */
    private static requireEveryImportResolves(program: ts.Program, checker: ts.TypeChecker, sourceFile: ts.SourceFile, filePath: string): void
    {
        for (const statement of sourceFile.statements)
        {
            const moduleSpecifier = ClassNameReadScanner.moduleSpecifierOf(statement);

            if (moduleSpecifier === null || checker.getSymbolAtLocation(moduleSpecifier) !== undefined)
            {
                continue;
            }

            // A file with no import or export of its own has no module
            // symbol, so the compiler's resolver says whether it was found.
            const resolution = ts.resolveModuleName(moduleSpecifier.text, sourceFile.fileName, program.getCompilerOptions(), ts.sys);

            if (resolution.resolvedModule === undefined)
            {
                throw new Error(
                    `The scan cannot judge '${filePath}': its import '${moduleSpecifier.text}' does not resolve, ` +
                    "so a class imported through it has no type and a read of its name would not be counted."
                );
            }
        }
    }

    /** The module an import or a re-export names, or `null` for any other statement. */
    private static moduleSpecifierOf(statement: ts.Statement): ts.StringLiteralLike | null
    {
        if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))
            && statement.moduleSpecifier !== undefined
            && ts.isStringLiteralLike(statement.moduleSpecifier))
        {
            return statement.moduleSpecifier;
        }

        return null;
    }

    /**
     * What a read of `name` reads from: the object of a `.name` or
     * `["name"]` access, or the initialiser `name` is destructured from.
     * `null` for any other node.
     */
    private static nameReadTargetOf(node: ts.Node): ts.Expression | null
    {
        if (ts.isPropertyAccessExpression(node) && node.name.text === "name")
        {
            return node.expression;
        }

        if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === "name")
        {
            return node.expression;
        }

        if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer !== undefined)
        {
            const destructuresName = node.name.elements.some((element) =>
                (element.propertyName ?? element.name).getText() === "name"
            );

            return destructuresName ? node.initializer : null;
        }

        return null;
    }

    private static readsClassOrFunctionName(checker: ts.TypeChecker, readTarget: ts.Expression): boolean
    {
        if (ts.isPropertyAccessExpression(readTarget) && readTarget.name.text === "constructor")
        {
            return true;
        }

        const readType = checker.getTypeAtLocation(readTarget);

        return readType.getConstructSignatures().length > 0 || readType.getCallSignatures().length > 0;
    }
}
