import { existsSync } from "node:fs";

import { InvalidGeneratorNameError } from "@voltis/modules/Console/Errors/InvalidGeneratorNameError";
import { Generator } from "@voltis/modules/Console/Generators/Generator";
import { TableDeclarationNaming } from "@voltis/modules/Console/Generators/TableDeclarationNaming";
import { TargetPathResolver } from "@voltis/modules/Console/Generators/TargetPathResolver";
import {
    aggregateRepositoryStub,
    aggregateRepositoryWithoutTableStub,
    repositoryStub,
    repositoryWithoutTableStub,
} from "@voltis/modules/Console/Generators/Stubs/repositoryStub";
import { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import type { ParsedArgumentValue, ParsedArgumentValues } from "@voltis/modules/Console/Parsing/ParsedArgumentValues";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * `voltis create:repository` — scaffolds a repository into
 * `modules/<Module>/Infrastructure/Persistence/` (or the shared tree
 * with `--shared`): a table repository over the app's shared
 * `TableRepository` base, or with `--aggregate` an aggregate repository
 * over its `AggregateRepository`, mapping rows to the root named after
 * the repository (`OrderRepository` maps `Order`, imported from the
 * module's `Domain/Entities/`). The file is `<Name>Repository.ts`.
 * `--table` names the table it persists, in any case, as `create:table`
 * took it, and the stub then imports that declaration from the same
 * tree's `Schema/` — `--table=calendar-events` imports `calendarEvents`
 * from `CalendarEventsTable` — and compiles once what it imports
 * exists; while a declaration or root does not, the next steps say
 * how to create it. Without `--table`, the stub leaves a TODO to import
 * the table.
 */
export class RepositoryCreateCommand extends Generator
{
    public static override readonly displayName: string = "RepositoryCreateCommand";

    public static readonly signature = defineSignature("create:repository")
        .argument("name", { description: "The repository name in any case (Tag, TagRepository, calendar-event)" })
        .option("module", { shortcut: "m", description: "Target module (prompted when omitted)" })
        .option("table", { shortcut: "t", description: "The table it persists, as create:table was given it (tags, CalendarEvents)" })
        .flag("shared", { description: "Target shared/Infrastructure/Persistence/ instead of a module" })
        .flag("aggregate", { description: "Generate an aggregate repository, mapping rows to the root named after it" })
        .flag("force", { description: "Overwrite the file if it already exists" });

    public static readonly description = "Generate a table or aggregate repository under Infrastructure/Persistence/.";

    private static readonly CLASS_NAME_SUFFIX: string = "Repository";

    /**
     * Names a repository may not take: the shared bases repositories
     * extend, which the class would shadow — and with `--shared`, whose
     * file it would replace.
     */
    private static readonly REFUSED_CLASS_NAMES: ReadonlySet<string> = new Set(["AggregateRepository", "TableRepository"]);

    /**
     * Roots an aggregate repository may not map: the names its stub
     * already imports, which the root's import would collide with.
     */
    private static readonly REFUSED_ROOT_NAMES: ReadonlySet<string> = new Set(["AggregateRepository", "InferInsert", "InferRow"]);

    /** Where a module keeps its aggregate roots, under its root. */
    private static readonly ROOT_DIRECTORY: readonly string[] = ["Domain", "Entities"];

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
        return RepositoryCreateCommand.CLASS_NAME_SUFFIX;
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
        const namesTable = rawInputValues.table !== undefined;

        if (rawInputValues.aggregate === true)
        {
            return namesTable ? aggregateRepositoryStub : aggregateRepositoryWithoutTableStub;
        }

        return namesTable ? repositoryStub : repositoryWithoutTableStub;
    }

    protected override assertUsableOptions(className: string, rawInputValues: ParsedArgumentValues): void
    {
        if (rawInputValues.aggregate === true)
        {
            this.assertUsableAggregate(className, rawInputValues);
        }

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
        const tokens = {
            ...super.stubTokens(className, targetModuleName),
            ...RepositoryCreateCommand.tableTokensOf(rawInputValues?.table, targetModuleName),
        };

        // An aggregate repository's root lives in a module: with --shared,
        // --aggregate is refused before the target is resolved.
        if (rawInputValues?.aggregate !== true || targetModuleName === null)
        {
            return tokens;
        }

        const rootName = RepositoryCreateCommand.rootNameOf(className);
        const rootImportPath = ["@modules", targetModuleName, ...RepositoryCreateCommand.ROOT_DIRECTORY, rootName].join("/");

        return {
            ...tokens,
            rootName: rootName,
            // A module directory's name is not guaranteed to be quotable,
            // and it lands inside the import's single-quoted specifier.
            rootImportPath: Generator.escapeForSingleQuotedLiteral(rootImportPath),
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
        const mapsRoots = rawInputValues.aggregate === true;

        return [
            ...this.tableSteps(targetModuleName, rawInputValues),
            ...(mapsRoots ? this.rootSteps(className, targetModuleName) : []),
            `Inject it where its ${mapsRoots ? "roots" : "rows"} are read or written: constructor(private readonly repository: ${className})`,
            "Stage what changes with stage() or remove(), then write it with this.commit()",
        ];
    }

    /**
     * Refuses `--aggregate` beside `--shared` — an aggregate root lives
     * in a module's `Domain/Entities/`, and the shared tree holds none
     * for the stub to import — and a root whose name the stub already
     * imports.
     */
    private assertUsableAggregate(className: string, rawInputValues: ParsedArgumentValues): void
    {
        if (rawInputValues.shared === true)
        {
            this.fail(
                "--aggregate cannot be combined with --shared: an aggregate root lives in a module's Domain/Entities/, " +
                "and the shared tree holds none. Generate the repository in the module that owns its root, with --module=<Name>."
            );
        }

        const rootName = RepositoryCreateCommand.rootNameOf(className);

        if (RepositoryCreateCommand.REFUSED_ROOT_NAMES.has(rootName))
        {
            throw new InvalidGeneratorNameError(String(rawInputValues.name ?? ""), {
                guidance:
                    `With --aggregate it would map the root ${rootName}, a name the generated file already imports. ` +
                    "Name the repository after the root it maps (e.g. 'Order' becomes OrderRepository over Order).",
            });
        }
    }

    /**
     * The table's tokens: the placeholder `table` without `--table`;
     * with it, the declaration's export, its import path and the
     * table's name.
     */
    private static tableTokensOf(
        rawTableName: ParsedArgumentValue,
        targetModuleName: string | null
    ): Readonly<Record<string, string>>
    {
        if (rawTableName === undefined)
        {
            return { tableReference: RepositoryCreateCommand.PLACEHOLDER_TABLE_REFERENCE };
        }

        const tableFileName = RepositoryCreateCommand.tableFileNameOf(rawTableName);
        const bareTableName = RepositoryCreateCommand.bareTableNameOf(tableFileName);

        return {
            tableReference: TableDeclarationNaming.exportNameOf(bareTableName),
            // A module directory's name is not guaranteed to be quotable,
            // and it lands inside the import's single-quoted specifier.
            tableImportPath: Generator.escapeForSingleQuotedLiteral(
                TableDeclarationNaming.importPathOf(tableFileName, targetModuleName)
            ),
            tableName: TableDefinition.toSnakeCase(bareTableName),
        };
    }

    /**
     * What the table needs first: importing it, without `--table`; with
     * it, the `create:table` command while the declaration is missing.
     */
    private tableSteps(targetModuleName: string | null, rawInputValues: ParsedArgumentValues): readonly string[]
    {
        if (rawInputValues.table === undefined)
        {
            return ["Import the table it persists, where the generated file's TODO says"];
        }

        const tableFileName = RepositoryCreateCommand.tableFileNameOf(rawInputValues.table);

        if (this.declarationExists(tableFileName, targetModuleName))
        {
            return [];
        }

        return [RepositoryCreateCommand.createDeclarationStep(tableFileName, targetModuleName)];
    }

    /**
     * What an aggregate repository's root needs: creating it while its
     * file is missing, then the mapping the stub leaves as TODOs.
     */
    private rootSteps(className: string, targetModuleName: string | null): readonly string[]
    {
        const mappingStep = "Map each row to its root and back in toDomain() and toRow(), where the generated file's TODOs say";

        // --aggregate is refused with --shared, so a root's module is known.
        if (targetModuleName === null)
        {
            return [mappingStep];
        }

        const rootName = RepositoryCreateCommand.rootNameOf(className);
        const rootRelativePath = ["modules", targetModuleName, ...RepositoryCreateCommand.ROOT_DIRECTORY, `${rootName}.ts`].join("/");
        const pathResolver = new TargetPathResolver(this.context.basePath);

        if (existsSync(pathResolver.modulePath(targetModuleName, RepositoryCreateCommand.ROOT_DIRECTORY, `${rootName}.ts`)))
        {
            return [mappingStep];
        }

        return [
            `Create the root it maps rows to, which does not exist yet: ${rootRelativePath}, ` +
            `where ${rootName} extends AggregateRoot from '@shared/Domain/AggregateRoot'`,
            mappingStep,
        ];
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

    /** `OrderRepository` → `Order`: the root an aggregate repository maps, named after the repository. */
    private static rootNameOf(className: string): string
    {
        return className.slice(0, className.length - RepositoryCreateCommand.CLASS_NAME_SUFFIX.length);
    }

    /** `CalendarEventsTable` → `CalendarEvents`: the table's name as its declaration's file carries it. */
    private static bareTableNameOf(tableFileName: string): string
    {
        return tableFileName.slice(0, tableFileName.length - TableDeclarationNaming.DECLARATION_FILE_SUFFIX.length);
    }
}
