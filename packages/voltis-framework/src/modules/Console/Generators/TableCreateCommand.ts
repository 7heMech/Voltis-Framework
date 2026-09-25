import { InvalidGeneratorNameError } from "@voltis/modules/Console/Errors/InvalidGeneratorNameError";
import { Generator } from "@voltis/modules/Console/Generators/Generator";
import { tableStub, tableWithUuidKeyStub } from "@voltis/modules/Console/Generators/Stubs/tableStub";
import { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import type { ParsedArgumentValues } from "@voltis/modules/Console/Parsing/ParsedArgumentValues";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * `voltis create:table` — scaffolds a `table()` declaration into
 * `modules/<Module>/Infrastructure/Persistence/Schema/` (or the shared
 * tree with `--shared`), the directory `schema:validate` scans. The
 * file is `<Name>Table.ts`; it exports the declaration as a camelCase
 * const named after the table (`UsersTable.ts` exports `users`) over
 * the snake-cased SQL name the table's own naming rule would derive
 * (`CalendarEvents` and `calendar-events` both declare
 * `'calendar_events'`). `--uuid` swaps the identity key for a uuid key.
 */
export class TableCreateCommand extends Generator
{
    public static override readonly displayName: string = "TableCreateCommand";

    public static readonly signature = defineSignature("create:table")
        .argument("name", { description: "The table name in any case (users, CalendarEvents, calendar-events)" })
        .option("module", { shortcut: "m", description: "Target module (prompted when omitted)" })
        .flag("shared", { description: "Target shared/Infrastructure/Persistence/Schema/ instead of a module" })
        .flag("uuid", { description: "Declare a uuid primary key (uuidPrimaryKey()) instead of idPrimaryKey()" })
        .flag("force", { description: "Overwrite the file if it already exists" });

    public static readonly description = "Generate a table() declaration file under Infrastructure/Persistence/Schema/.";

    /**
     * Names the emitted `export const` may not take: the ECMAScript
     * reserved words, which cannot be bound, and the identifiers the
     * stub itself imports, which the declaration would shadow.
     */
    private static readonly REFUSED_CONST_NAMES: ReadonlySet<string> = new Set([
        "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "enum",
        "export", "extends", "false", "finally", "for", "function", "if", "implements", "import", "in", "instanceof", "interface",
        "let", "new", "null", "package", "private", "protected", "public", "return", "static", "super", "switch", "this", "throw",
        "true", "try", "typeof", "var", "void", "while", "with", "yield",
        "table", "idPrimaryKey", "uuidPrimaryKey", "timestamps",
    ]);

    protected artefactLabel(): string
    {
        return "Table";
    }

    protected classNameSuffix(): string
    {
        return "Table";
    }

    protected targetDirectory(): readonly string[]
    {
        return ["Infrastructure", "Persistence", "Schema"];
    }

    protected override supportsSharedTarget(): boolean
    {
        return true;
    }

    protected stubTemplate(rawInputValues: ParsedArgumentValues): string
    {
        return rawInputValues.uuid === true ? tableWithUuidKeyStub : tableStub;
    }

    protected override stubTokens(className: string, targetModuleName: string | null): Readonly<Record<string, string>>
    {
        const bareName = this.stripSuffix(className);

        return {
            ...super.stubTokens(className, targetModuleName),
            constName: TableCreateCommand.deriveConstName(bareName),
            tableName: TableDefinition.toSnakeCase(bareName),
        };
    }

    /** The base derives the file's class-style name; the const name it implies must also be bindable, and must not shadow the stub's own imports. */
    protected override deriveClassName(rawName: string): string
    {
        const className = super.deriveClassName(rawName);
        const constName = TableCreateCommand.deriveConstName(this.stripSuffix(className));

        if (TableCreateCommand.REFUSED_CONST_NAMES.has(constName))
        {
            throw new InvalidGeneratorNameError(rawName, {
                guidance:
                    `'${rawName}' would export the declaration as '${constName}', which is a reserved word or one of the ` +
                    "identifiers the generated file imports. Name the table itself (e.g. 'Classes' or 'ClassRooms').",
            });
        }

        return className;
    }

    protected override nextStepsLead(): string
    {
        return "Next steps:";
    }

    protected override nextSteps(className: string, targetModuleName: string | null): readonly string[]
    {
        const constName = TableCreateCommand.deriveConstName(this.stripSuffix(className));
        const importPath = targetModuleName === null
            ? `@shared/Infrastructure/Persistence/Schema/${className}`
            : `@modules/${targetModuleName}/Infrastructure/Persistence/Schema/${className}`;

        return [
            "Declare the table's columns in the generated file",
            `Import it where it is queried: import { ${constName} } from '${importPath}'`,
            "Check the declarations together: bun voltis schema:validate",
        ];
    }

    private stripSuffix(className: string): string
    {
        const suffix = this.classNameSuffix();

        return className.endsWith(suffix) ? className.slice(0, className.length - suffix.length) : className;
    }

    /**
     * `CalendarEvents` → `calendarEvents`, `HTTPLog` → `httpLog`, `NULL` →
     * `null`: a leading run of capitals is an acronym, lowered whole when
     * it is the entire name and up to the letter that starts the next
     * word otherwise — so a name that is a reserved word in any casing
     * reaches the refusal list, and an acronym-led const reads as one.
     */
    private static deriveConstName(bareName: string): string
    {
        const leadingCapitals = /^[A-Z]+/.exec(bareName)?.[0] ?? "";

        if (leadingCapitals.length === bareName.length)
        {
            return bareName.toLowerCase();
        }

        if (leadingCapitals.length <= 1)
        {
            return bareName.charAt(0).toLowerCase() + bareName.slice(1);
        }

        const acronymLength = leadingCapitals.length - 1;

        return bareName.slice(0, acronymLength).toLowerCase() + bareName.slice(acronymLength);
    }
}
