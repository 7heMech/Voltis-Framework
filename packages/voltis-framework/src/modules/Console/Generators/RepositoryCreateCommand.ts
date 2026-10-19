import { existsSync } from "node:fs";

import { InvalidGeneratorNameError } from "@voltis/modules/Console/Errors/InvalidGeneratorNameError";
import { Generator } from "@voltis/modules/Console/Generators/Generator";
import { TableDeclarationNaming } from "@voltis/modules/Console/Generators/TableDeclarationNaming";
import { TargetPathResolver } from "@voltis/modules/Console/Generators/TargetPathResolver";
import { repositoryStub, repositoryWithoutTableStub } from "@voltis/modules/Console/Generators/Stubs/repositoryStub";
import { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import type { ParsedArgumentValue, ParsedArgumentValues } from "@voltis/modules/Console/Parsing/ParsedArgumentValues";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * `voltis create:repository` — scaffolds a table repository into
 * `modules/<Module>/Infrastructure/Persistence/` (or the shared tree
 * with `--shared`), over the app's shared `TableRepository` base. The
 * file is `<Name>Repository.ts`. `--table` names the table it persists,
 * in any case, as `create:table` took it, and the stub then imports
 * that declaration from the same tree's `Schema/` — `--table=calendar-
 * events` imports `calendarEvents` from `CalendarEventsTable` — and
 * compiles once that declaration exists; while it does not, the next
 * steps lead with the `create:table` command that writes it. Without
 * `--table`, the stub leaves a TODO to import the table.
 */
export class RepositoryCreateCommand extends Generator
{
    public static override readonly displayName: string = "RepositoryCreateCommand";

    public static readonly signature = defineSignature("create:repository")
        .argument("name", { description: "The repository name in any case (Tag, TagRepository, calendar-event)" })
        .option("module", { shortcut: "m", description: "Target module (prompted when omitted)" })
        .option("table", { shortcut: "t", description: "The table it persists, as create:table was given it (tags, CalendarEvents)" })
        .flag("shared", { description: "Target shared/Infrastructure/Persistence/ instead of a module" })
        .flag("force", { description: "Overwrite the file if it already exists" });

    public static readonly description = "Generate a table repository under Infrastructure/Persistence/.";

    /**
     * Names a repository may not take: the shared bases repositories
     * extend, which the class would shadow — and with `--shared`, whose
     * file it would replace.
     */
    private static readonly REFUSED_CLASS_NAMES: ReadonlySet<string> = new Set(["AggregateRepository", "TableRepository"]);

    /** The name the stub without `--table` gives the table it has not imported, which its TODO says to replace. */
    private static readonly PLACEHOLDER_TABLE_REFERENCE: string = "table";

    /** What `--table` takes, for every refusal of a value it cannot use. */
    private static readonly TABLE_OPTION_GUIDANCE: string =
        "--table takes the name of one table as create:table was given it: letters, digits, dashes or underscores, " +
        "starting with a letter, and more than the word 'table' itself (e.g. --table=tags or --table=calendar-events).";

    protected artefactLabel(): string
    {
        return "Repository";
    }

    protected classNameSuffix(): string
    {
        return "Repository";
    }

    protected targetDirectory(): readonly string[]
    {
        return ["Infrastructure", "Persistence"];
    }

    protected override supportsSharedTarget(): boolean
    {
        return true;
    }

    protected stubTemplate(rawInputValues: ParsedArgumentValues): string
    {
        return rawInputValues.table === undefined ? repositoryWithoutTableStub : repositoryStub;
    }

    protected override assertUsableOptions(rawInputValues: ParsedArgumentValues): void
    {
        if (rawInputValues.table !== undefined)
        {
            RepositoryCreateCommand.tableFileNameOf(rawInputValues.table);
        }
    }

    protected override stubTokens(
        className: string,
        targetModuleName: string | null,
        rawInputValues?: ParsedArgumentValues
    ): Readonly<Record<string, string>>
    {
        const tokens = super.stubTokens(className, targetModuleName);
        const rawTableName = rawInputValues?.table;

        if (rawTableName === undefined)
        {
            return { ...tokens, tableReference: RepositoryCreateCommand.PLACEHOLDER_TABLE_REFERENCE };
        }

        const tableFileName = RepositoryCreateCommand.tableFileNameOf(rawTableName);
        const bareTableName = RepositoryCreateCommand.bareTableNameOf(tableFileName);

        return {
            ...tokens,
            tableReference: TableDeclarationNaming.exportNameOf(bareTableName),
            // A module directory's name is not guaranteed to be quotable,
            // and it lands inside the import's single-quoted specifier.
            tableImportPath: Generator.escapeForSingleQuotedLiteral(
                TableDeclarationNaming.importPathOf(tableFileName, targetModuleName)
            ),
            tableName: TableDefinition.toSnakeCase(bareTableName),
        };
    }

    protected override deriveClassName(rawName: string): string
    {
        const className = super.deriveClassName(rawName);

        if (RepositoryCreateCommand.REFUSED_CLASS_NAMES.has(className))
        {
            throw new InvalidGeneratorNameError(rawName, {
                guidance:
                    `'${rawName}' would name the class ${className}, a base every repository extends. ` +
                    "Name the repository after what it persists (e.g. 'Tag' becomes TagRepository).",
            });
        }

        return className;
    }

    protected override nextStepsLead(): string
    {
        return "Next steps:";
    }

    protected override nextSteps(
        className: string,
        targetModuleName: string | null,
        rawInputValues: ParsedArgumentValues
    ): readonly string[]
    {
        const usageSteps = [
            `Inject it where its rows are read or written: constructor(private readonly repository: ${className})`,
            "Stage what changes with stage() or remove(), then write it with this.commit()",
        ];

        if (rawInputValues.table === undefined)
        {
            return ["Import the table it persists, where the generated file's TODO says", ...usageSteps];
        }

        const tableFileName = RepositoryCreateCommand.tableFileNameOf(rawInputValues.table);

        if (this.declarationExists(tableFileName, targetModuleName))
        {
            return usageSteps;
        }

        return [RepositoryCreateCommand.createDeclarationStep(tableFileName, targetModuleName), ...usageSteps];
    }

    /** Whether the declaration the stub imports exists, in the tree the repository was written to. */
    private declarationExists(tableFileName: string, targetModuleName: string | null): boolean
    {
        const pathResolver = new TargetPathResolver(this.context.basePath);
        const declarationFileName = `${tableFileName}.ts`;
        const declarationPath = targetModuleName === null
            ? pathResolver.sharedPath(TableDeclarationNaming.DECLARATION_DIRECTORY, declarationFileName)
            : pathResolver.modulePath(targetModuleName, TableDeclarationNaming.DECLARATION_DIRECTORY, declarationFileName);

        return existsSync(declarationPath);
    }

    /**
     * The step that runs `create:table` for the missing declaration,
     * under the table's name as the declaration's file carries it —
     * `CalendarEvents`, `HTTPLog` — which reproduces that file exactly
     * and holds nothing a shell would read, whatever spelling `--table`
     * was given.
     */
    private static createDeclarationStep(tableFileName: string, targetModuleName: string | null): string
    {
        const target = targetModuleName === null ? "--shared" : `-m ${RepositoryCreateCommand.shellWordOf(targetModuleName)}`;

        return (
            "Create the declaration it imports, which does not exist yet: " +
            `bun voltis create:table ${RepositoryCreateCommand.bareTableNameOf(tableFileName)} ${target}`
        );
    }

    /**
     * `value` as one word for a POSIX shell, for a command the next
     * steps print to be pasted: as it is when it holds only letters,
     * digits, dots, dashes and underscores, otherwise single-quoted —
     * a module directory's name can hold a space, a quote or `;`.
     */
    private static shellWordOf(value: string): string
    {
        if (/^[A-Za-z0-9._-]+$/.test(value))
        {
            return value;
        }

        return `'${value.replaceAll("'", "'\\''")}'`;
    }

    /**
     * The file `create:table` writes for `rawTableName`'s declaration —
     * `calendar-events` → `CalendarEventsTable` — refused when it is no
     * single name, or when `create:table` would refuse its export.
     */
    private static tableFileNameOf(rawTableName: ParsedArgumentValue): string
    {
        if (typeof rawTableName !== "string")
        {
            throw new InvalidGeneratorNameError(String(rawTableName), {
                guidance: RepositoryCreateCommand.TABLE_OPTION_GUIDANCE,
            });
        }

        const tableFileName = RepositoryCreateCommand.deriveTableFileName(rawTableName);
        const exportName = TableDeclarationNaming.exportNameOf(RepositoryCreateCommand.bareTableNameOf(tableFileName));

        if (TableDeclarationNaming.isRefusedExportName(exportName))
        {
            throw new InvalidGeneratorNameError(rawTableName, {
                guidance:
                    `--table '${rawTableName}' names a table create:table would refuse: its declaration would export ` +
                    `'${exportName}', a reserved word or an identifier its file imports.`,
            });
        }

        return tableFileName;
    }

    /**
     * `create:table`'s file name for `rawTableName`, by the name rule
     * every generator shares — its refusal restated for `--table`, so
     * the message says which input it is about.
     */
    private static deriveTableFileName(rawTableName: string): string
    {
        try
        {
            return Generator.classNameFrom(rawTableName, TableDeclarationNaming.DECLARATION_FILE_SUFFIX);
        }
        catch (namingError)
        {
            if (namingError instanceof InvalidGeneratorNameError)
            {
                throw new InvalidGeneratorNameError(rawTableName, {
                    guidance: RepositoryCreateCommand.TABLE_OPTION_GUIDANCE,
                    cause: namingError,
                });
            }

            throw namingError;
        }
    }

    /** `CalendarEventsTable` → `CalendarEvents`: the table's name as its declaration's file carries it. */
    private static bareTableNameOf(tableFileName: string): string
    {
        return tableFileName.slice(0, tableFileName.length - TableDeclarationNaming.DECLARATION_FILE_SUFFIX.length);
    }
}
