import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * One `config/*.ts` file of an application the repository ships: the
 * create-voltis template, which a new app starts from, or the example
 * app. It reads the real file, and lists the settings the file names
 * without loading it, since a config file calls `env()`, which answers
 * only while an application's config is loading.
 *
 * A setting's name is its path in the file's exported object, written
 * with dots: `cookie`, then `cookie.name`. An object written as a value
 * is a block, listed and then read into. Anything else is a setting's
 * value and is not read into: an array, a call, a function, and any
 * object written inside one.
 */
export class ShippedConfigFile
{
    public static readonly displayName: string = "ShippedConfigFile";

    /** The create-voltis template, from the repository's root. */
    public static readonly TEMPLATE_PATH: string = "packages/create-voltis/template";

    /** The example app, from the repository's root. */
    public static readonly EXAMPLE_APP_PATH: string = "apps/example-app";

    private static readonly REPOSITORY_ROOT: URL = new URL("../../../../../../../", import.meta.url);

    /** The file's name inside its application's `config/` folder. */
    public readonly fileName: string;

    /** The application that ships the file, as its path from the repository's root. */
    public readonly applicationPath: string;

    /** The file's text. */
    public readonly text: string;

    private constructor(applicationPath: string, fileName: string, text: string)
    {
        this.applicationPath = applicationPath;
        this.fileName = fileName;
        this.text = text;
    }

    /** The names of the TypeScript files in an application's `config/` folder, sorted. */
    public static fileNamesShippedBy(applicationPath: string): readonly string[]
    {
        return readdirSync(ShippedConfigFile.configFolderOf(applicationPath))
            .filter((entryName) => entryName.endsWith(".ts"))
            .sort();
    }

    /** Whether an application's `config/` folder holds a file of this name. */
    public static isShippedBy(applicationPath: string, fileName: string): boolean
    {
        return existsSync(ShippedConfigFile.absolutePathOf(applicationPath, fileName));
    }

    /** Reads one config file of an application, and throws when the application ships none of that name. */
    public static shippedBy(applicationPath: string, fileName: string): ShippedConfigFile
    {
        if (ShippedConfigFile.isShippedBy(applicationPath, fileName) === false)
        {
            throw new Error(`${applicationPath} ships no config/${fileName}.`);
        }

        return new ShippedConfigFile(
            applicationPath,
            fileName,
            readFileSync(ShippedConfigFile.absolutePathOf(applicationPath, fileName), "utf-8")
        );
    }

    /**
     * The name of every setting a config file's source declares, in the
     * order the source writes them. It throws for a source it cannot
     * read every name from: one that exports no object or more than
     * one, and an object holding a spread or a computed key.
     */
    public static settingNamesDeclaredIn(configSource: string): readonly string[]
    {
        const sourceFile = ts.createSourceFile("config.ts", configSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        const settingNames: string[] = [];

        ShippedConfigFile.collectSettingNames(ShippedConfigFile.exportedSettingsOf(sourceFile), "", settingNames);

        return settingNames;
    }

    /** The name of every setting this file declares, in the order it writes them. */
    public settingNames(): readonly string[]
    {
        try
        {
            return ShippedConfigFile.settingNamesDeclaredIn(this.text);
        }
        catch (unreadableSource)
        {
            throw new Error(
                `The settings of ${this.applicationPath}/config/${this.fileName} cannot be listed.`,
                { cause: unreadableSource }
            );
        }
    }

    /** Those of the expected settings that this file does not name, in the order they were given. */
    public missingSettingNames(expectedSettingNames: readonly string[]): readonly string[]
    {
        const namedHere = new Set(this.settingNames());

        return expectedSettingNames.filter((settingName) => namedHere.has(settingName) === false);
    }

    private static configFolderOf(applicationPath: string): string
    {
        return fileURLToPath(new URL(`${applicationPath}/config/`, ShippedConfigFile.REPOSITORY_ROOT));
    }

    private static absolutePathOf(applicationPath: string, fileName: string): string
    {
        return fileURLToPath(new URL(`${applicationPath}/config/${fileName}`, ShippedConfigFile.REPOSITORY_ROOT));
    }

    /** The one object a config source exports as a constant's value. */
    private static exportedSettingsOf(sourceFile: ts.SourceFile): ts.ObjectLiteralExpression
    {
        const exportedObjects: ts.ObjectLiteralExpression[] = [];

        for (const statement of sourceFile.statements)
        {
            if (ts.isVariableStatement(statement) === false || ShippedConfigFile.isExported(statement) === false)
            {
                continue;
            }

            for (const declaration of statement.declarationList.declarations)
            {
                const exportedValue = declaration.initializer === undefined
                    ? undefined
                    : ShippedConfigFile.withoutTypeWrappers(declaration.initializer);

                if (exportedValue !== undefined && ts.isObjectLiteralExpression(exportedValue))
                {
                    exportedObjects.push(exportedValue);
                }
            }
        }

        const [onlyExportedObject] = exportedObjects;

        if (onlyExportedObject === undefined || exportedObjects.length > 1)
        {
            throw new Error(
                `A config source must export exactly one object written out as a constant's value, and this one exports ${exportedObjects.length}.`
            );
        }

        return onlyExportedObject;
    }

    private static isExported(statement: ts.VariableStatement): boolean
    {
        return statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true;
    }

    /** The expression inside any `as`, `satisfies` and brackets written around it. */
    private static withoutTypeWrappers(expression: ts.Expression): ts.Expression
    {
        let unwrapped = expression;

        while (ts.isAsExpression(unwrapped) || ts.isSatisfiesExpression(unwrapped) || ts.isParenthesizedExpression(unwrapped))
        {
            unwrapped = unwrapped.expression;
        }

        return unwrapped;
    }

    private static collectSettingNames(block: ts.ObjectLiteralExpression, blockName: string, settingNames: string[]): void
    {
        for (const member of block.properties)
        {
            const settingName = `${blockName === "" ? "" : `${blockName}.`}${ShippedConfigFile.writtenKeyOf(member, blockName)}`;

            settingNames.push(settingName);

            if (ts.isPropertyAssignment(member) === false)
            {
                continue;
            }

            const settingValue = ShippedConfigFile.withoutTypeWrappers(member.initializer);

            if (ts.isObjectLiteralExpression(settingValue))
            {
                ShippedConfigFile.collectSettingNames(settingValue, settingName, settingNames);
            }
        }
    }

    /** The key a member of a block is written under, refusing a member with no key written out. */
    private static writtenKeyOf(member: ts.ObjectLiteralElementLike, blockName: string): string
    {
        const describedBlock = blockName === "" ? "The exported object" : `The '${blockName}' block`;

        if (ts.isSpreadAssignment(member))
        {
            throw new Error(`${describedBlock} holds a spread, so the settings it adds cannot be listed from the source.`);
        }

        const key = member.name;

        if (ts.isIdentifier(key) || ts.isStringLiteral(key) || ts.isNumericLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key))
        {
            return key.text;
        }

        throw new Error(`${describedBlock} holds a computed key, so that setting's name cannot be read from the source.`);
    }
}
