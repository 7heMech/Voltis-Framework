/**
 * How a table's declaration is named after the table and where it
 * lives, in one place, so `create:table`, which writes a declaration,
 * and `create:repository --table`, which imports one, always agree:
 * `CalendarEvents` declares `calendarEvents` in
 * `Infrastructure/Persistence/Schema/CalendarEventsTable.ts`, and that
 * is the file and the name the repository imports.
 */
export class TableDeclarationNaming
{
    public static readonly displayName: string = "TableDeclarationNaming";

    /** The suffix a declaration's file name carries: `CalendarEvents` → `CalendarEventsTable.ts`. */
    public static readonly DECLARATION_FILE_SUFFIX: string = "Table";

    /** The directory a declaration lives in, under a module's root or `shared/`. */
    public static readonly DECLARATION_DIRECTORY: readonly string[] = ["Infrastructure", "Persistence", "Schema"];

    /**
     * Names the declaration's `export const` may not take: the
     * ECMAScript reserved words, which cannot be bound, and the
     * identifiers the declaration's own file imports, which it would
     * shadow.
     */
    private static readonly REFUSED_EXPORT_NAMES: ReadonlySet<string> = new Set([
        "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "enum",
        "export", "extends", "false", "finally", "for", "function", "if", "implements", "import", "in", "instanceof", "interface",
        "let", "new", "null", "package", "private", "protected", "public", "return", "static", "super", "switch", "this", "throw",
        "true", "try", "typeof", "var", "void", "while", "with", "yield",
        "table", "idPrimaryKey", "uuidPrimaryKey", "timestamps",
    ]);

    /**
     * `CalendarEvents` → `calendarEvents`, `HTTPLog` → `httpLog`, `NULL` →
     * `null`: a leading run of capitals is an acronym, lowered whole when
     * it is the entire name and up to the letter that starts the next
     * word otherwise — so a name that is a reserved word in any casing
     * reaches the refusal list, and an acronym-led const reads as one.
     */
    public static exportNameOf(bareName: string): string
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

    /** Whether a declaration may not export under `exportName`. */
    public static isRefusedExportName(exportName: string): boolean
    {
        return TableDeclarationNaming.REFUSED_EXPORT_NAMES.has(exportName);
    }

    /**
     * The alias path a declaration is imported by —
     * `@modules/Billing/Infrastructure/Persistence/Schema/UsersTable`, or
     * `@shared/…` for the shared tree — with the module's name as its
     * directory is named, unescaped.
     */
    public static importPathOf(declarationFileName: string, moduleName: string | null): string
    {
        const treeRoot = moduleName === null ? "@shared" : `@modules/${moduleName}`;

        return [treeRoot, ...TableDeclarationNaming.DECLARATION_DIRECTORY, declarationFileName].join("/");
    }
}
