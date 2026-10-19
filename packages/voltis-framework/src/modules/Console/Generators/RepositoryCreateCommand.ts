import { existsSync } from "node:fs";

import { InvalidGeneratorNameError } from "@voltis/modules/Console/Errors/InvalidGeneratorNameError";
import { Generator } from "@voltis/modules/Console/Generators/Generator";
import { NamedTableDeclaration } from "@voltis/modules/Console/Generators/NamedTableDeclaration";
import { TargetPathResolver } from "@voltis/modules/Console/Generators/TargetPathResolver";
import {
    aggregateRepositoryStub,
    aggregateRepositoryWithoutTableStub,
    repositoryStub,
    repositoryWithoutTableStub,
} from "@voltis/modules/Console/Generators/Stubs/repositoryStub";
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
 * took it, and the stub then imports that declaration
 * (`NamedTableDeclaration`) — `--table=calendar-events` imports
 * `calendarEvents` from `CalendarEventsTable`, out of the target's own
 * `Schema/`, or the shared tree's when only that declares it — and
 * compiles once what it imports exists; while a declaration or root
 * does not, the next steps say how to create it. Without `--table`,
 * the stub leaves a TODO to import the table.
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
            NamedTableDeclaration.fromTableOption(rawInputValues.table);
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
            ...this.tableTokens(rawInputValues?.table, targetModuleName),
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
    private tableTokens(rawTableName: ParsedArgumentValue, targetModuleName: string | null): Readonly<Record<string, string>>
    {
        if (rawTableName === undefined)
        {
            return { tableReference: RepositoryCreateCommand.PLACEHOLDER_TABLE_REFERENCE };
        }

        const declaration = NamedTableDeclaration.fromTableOption(rawTableName);
        const declaringTree = declaration.declaringTreeFor(this.context.basePath, targetModuleName);

        return {
            tableReference: declaration.exportName,
            // A module directory's name is not guaranteed to be quotable,
            // and it lands inside the import's single-quoted specifier.
            tableImportPath: Generator.escapeForSingleQuotedLiteral(declaration.importPathFrom(declaringTree)),
            tableName: declaration.sqlName,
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

        const declaration = NamedTableDeclaration.fromTableOption(rawInputValues.table);
        const declaringTree = declaration.declaringTreeFor(this.context.basePath, targetModuleName);

        if (declaration.existsIn(this.context.basePath, declaringTree))
        {
            return [];
        }

        return [`Create the declaration it imports, which does not exist yet: ${declaration.createTableCommandFor(declaringTree)}`];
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

    /** `OrderRepository` → `Order`: the root an aggregate repository maps, named after the repository. */
    private static rootNameOf(className: string): string
    {
        return className.slice(0, className.length - RepositoryCreateCommand.CLASS_NAME_SUFFIX.length);
    }
}
