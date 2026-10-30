import { basename as basenamePath } from "node:path";

import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { InvalidGeneratorNameError } from "@voltis/modules/Console/Errors/InvalidGeneratorNameError";
import { Generator } from "@voltis/modules/Console/Generators/Generator";
import { TableDeclarationNaming } from "@voltis/modules/Console/Generators/TableDeclarationNaming";
import { TargetPathResolver } from "@voltis/modules/Console/Generators/TargetPathResolver";
import { ControlCharacterSanitiser } from "@voltis/modules/Console/Io/ControlCharacterSanitiser";
import type { ParsedArgumentValue } from "@voltis/modules/Console/Parsing/ParsedArgumentValues";
import { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";

/**
 * The table declaration a generator's `--table` option names —
 * `create:repository` and `create:resource` take one — under the names
 * `create:table` gives it: `--table=calendar-events` names
 * `calendarEvents` in `CalendarEventsTable.ts`, over `calendar_events`.
 * Built from the option's value, it refuses one that names no table,
 * or whose declaration `create:table` would refuse; it then says which
 * tree the declaration is imported from, and how to create it while it
 * is missing. The naming keeps the casing a word is given after its
 * first letter, so `--table=POSTS` names `POSTSTable.ts`, and the file
 * is found by that exact name only: `PostsTable.ts` does not count as
 * it, though a disk that matches names case-insensitively finds it for
 * `POSTSTable.ts`. A run that finds only the second is refused
 * (`assertNotCasedOtherwise`), since an import of the first breaks on a
 * case-sensitive disk.
 */
export class NamedTableDeclaration
{
    public static readonly displayName: string = "NamedTableDeclaration";

    /** What `--table` takes, for every refusal of a value it cannot use. */
    private static readonly OPTION_GUIDANCE: string =
        "--table takes the name of one table as create:table was given it: letters, digits, dashes or underscores, " +
        "starting with a letter, and more than the word 'table' itself (e.g. --table=tags or --table=calendar-events).";

    /** `CalendarEventsTable`: the declaration's file name, without `.ts`. */
    public readonly fileName: string;

    /** `CalendarEvents`: the table's name as the declaration's file carries it. */
    public readonly bareName: string;

    /** `calendarEvents`: the const the declaration exports. */
    public readonly exportName: string;

    /** `calendar_events`: the table's SQL name. */
    public readonly sqlName: string;

    private constructor(fileName: string)
    {
        this.fileName = fileName;
        this.bareName = fileName.slice(0, fileName.length - TableDeclarationNaming.DECLARATION_FILE_SUFFIX.length);
        this.exportName = TableDeclarationNaming.exportNameOf(this.bareName);
        this.sqlName = TableDefinition.toSnakeCase(this.bareName);
    }

    /**
     * The declaration `rawTableName` names, refused with
     * `InvalidGeneratorNameError` when it is not one string, when it
     * names no table, or when `create:table` would refuse its export.
     */
    public static fromTableOption(rawTableName: ParsedArgumentValue): NamedTableDeclaration
    {
        if (typeof rawTableName !== "string")
        {
            throw new InvalidGeneratorNameError(String(rawTableName), {
                guidance: NamedTableDeclaration.OPTION_GUIDANCE,
            });
        }

        const declaration = new NamedTableDeclaration(NamedTableDeclaration.deriveFileName(rawTableName));

        if (TableDeclarationNaming.isRefusedExportName(declaration.exportName))
        {
            throw new InvalidGeneratorNameError(rawTableName, {
                guidance:
                    `--table '${rawTableName}' names a table create:table would refuse: its declaration would export ` +
                    `'${declaration.exportName}', a reserved word or an identifier its file imports.`,
            });
        }

        return declaration;
    }

    /**
     * The tree the declaration is imported from, for a file written to
     * `targetModuleName` (`null` is the shared tree): the target's own
     * `Schema/` when it holds the declaration's file; for a module, the
     * shared tree's when only that holds it — a table no single module
     * owns, which a module imports rather than declares a second time;
     * and otherwise the target's, where `create:table` would write it. A
     * shared target never imports from a module.
     */
    public declaringTreeFor(basePath: string, targetModuleName: string | null): string | null
    {
        const isSharedOnly = targetModuleName !== null
            && this.existsIn(basePath, targetModuleName) === false
            && this.existsIn(basePath, null);

        return isSharedOnly ? null : targetModuleName;
    }

    /**
     * Whether the declaration's file exists in a module's `Schema/`, or
     * the shared tree's for `null`, under exactly its name: a file cased
     * otherwise is missing, whatever the disk's own lookup would find.
     */
    public existsIn(basePath: string, moduleName: string | null): boolean
    {
        const pathResolver = new TargetPathResolver(basePath);

        return pathResolver.existsCaseSensitively(this.pathIn(pathResolver, moduleName));
    }

    /**
     * Refuses, by failing the command, a declaration that no tree it
     * is imported from holds under its exact name while one holds it
     * under another casing: `PostsTable.ts` beside `--table=POSTS`,
     * which names `POSTSTable.ts`. The trees are those
     * `declaringTreeFor()` reads: a module's own `Schema/`, then the
     * shared tree's, or the shared tree's alone for a shared target.
     * Nothing is refused when a tree holds the exact name, or none
     * holds it under any casing.
     */
    public assertNotCasedOtherwise(basePath: string, targetModuleName: string | null): void
    {
        if (this.existsIn(basePath, this.declaringTreeFor(basePath, targetModuleName)))
        {
            return;
        }

        const pathResolver = new TargetPathResolver(basePath);
        // The target's own tree, then the shared tree's: one tree for a shared target.
        const searchedTrees = new Set([targetModuleName, null]);

        for (const searchedTree of searchedTrees)
        {
            const conflictingPath = pathResolver.findCaseConflict(this.pathIn(pathResolver, searchedTree));

            if (conflictingPath !== null)
            {
                // The path holds a module directory's name, read from disk.
                const displayPath = ControlCharacterSanitiser.sanitise(pathResolver.relativeToBase(conflictingPath));

                throw new CommandFailedError(this.caseConflictMessage(displayPath));
            }
        }
    }

    /** The alias path the declaration is imported by from a module's tree, or the shared tree's for `null`, unescaped. */
    public importPathFrom(moduleName: string | null): string
    {
        return TableDeclarationNaming.importPathOf(this.fileName, moduleName);
    }

    /**
     * The `create:table` command that writes the declaration into a
     * module, or the shared tree for `null`: the table named as its
     * file carries it — `CalendarEvents`, `HTTPLog` — which reproduces
     * that file exactly whatever spelling `--table` was given, and holds
     * nothing a shell would read.
     */
    public createTableCommandFor(moduleName: string | null): string
    {
        const target = moduleName === null ? "--shared" : `-m ${NamedTableDeclaration.shellWordOf(moduleName)}`;

        return `bun voltis create:table ${this.bareName} ${target}`;
    }

    /** The declaration's path in a module's `Schema/`, or the shared tree's for `null`. */
    private pathIn(pathResolver: TargetPathResolver, moduleName: string | null): string
    {
        const declarationFileName = `${this.fileName}.ts`;

        return moduleName === null
            ? pathResolver.sharedPath(TableDeclarationNaming.DECLARATION_DIRECTORY, declarationFileName)
            : pathResolver.modulePath(moduleName, TableDeclarationNaming.DECLARATION_DIRECTORY, declarationFileName);
    }

    /**
     * The refusal for the declaration held at `existingPath`, relative
     * to the app root and free of control characters: it names that
     * file, the file `--table` names, and the `--table` value that names
     * the existing one — left out for a file whose name `create:table`
     * would not give, which no value names.
     */
    private caseConflictMessage(existingPath: string): string
    {
        const existingBareName = new RegExp(`^([A-Z][A-Za-z0-9]*)${TableDeclarationNaming.DECLARATION_FILE_SUFFIX}\\.ts$`)
            .exec(basenamePath(existingPath))?.[1];
        const valueToPass = existingBareName === undefined
            ? ""
            : ` Pass --table=${existingBareName} to import the existing declaration.`;

        return (
            `A declaration already exists as '${existingPath}', ` +
            `but --table=${this.bareName} names ${this.fileName}.ts, a different file on a case-sensitive disk.${valueToPass}`
        );
    }

    /**
     * `create:table`'s file name for `rawTableName`, by the name rule
     * every generator shares — its refusal restated for `--table`, so
     * the message says which input it is about.
     */
    private static deriveFileName(rawTableName: string): string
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
                    guidance: NamedTableDeclaration.OPTION_GUIDANCE,
                    cause: namingError,
                });
            }

            throw namingError;
        }
    }

    /**
     * `value` as one word for a POSIX shell, for a command printed to be
     * pasted: as it is when it holds only letters, digits, dots, dashes
     * and underscores, otherwise single-quoted — a module directory's
     * name can hold a space, a quote or `;`.
     */
    private static shellWordOf(value: string): string
    {
        if (/^[A-Za-z0-9._-]+$/.test(value))
        {
            return value;
        }

        return `'${value.replaceAll("'", "'\\''")}'`;
    }
}
