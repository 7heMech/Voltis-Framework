import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { UnusableTableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";
import type { TableOwnerDescription } from "@voltis/modules/Database/Schema/Inspection/Types/TableOwnerDescription";

/**
 * The message a module refuses a table with when its table name reaches
 * something it cannot use: what was found, named with its schema, what is
 * wrong with it, why an install creates nothing when it sits in a schema
 * other than the one an install creates in, and what to do about it. Every
 * name it advises acting on carries its schema, so a reader acts on the
 * relation the module found and no other.
 */
export class UnusableTableMessage
{
    public static readonly displayName: string = "UnusableTableMessage";

    /**
     * The whole message. `shapeProblem` says what is wrong with a table of
     * another shape, as a clause beginning `it is not in the shape …`, or
     * is `null` to say which columns it lacks.
     */
    public static compose(
        unusable: UnusableTableInspection,
        description: TableOwnerDescription,
        shapeProblem: string | null = null
    ): string
    {
        const qualifiedName = SearchPathTableInspector.qualifiedName(unusable.schemaName, unusable.tableName);
        const problem = unusable.state === "not-a-table"
            ? `it is a ${unusable.relationKind}, not a table`
            : shapeProblem ?? `it is not in the shape ${description.owner} needs, since it lacks the columns ${unusable.missingColumns.join(", ")}`;

        return `${UnusableTableMessage.capitalised(description.owner)} cannot use '${qualifiedName}', which its ` +
            `table name '${unusable.tableName}' reaches on the search path: ${problem}. Nothing was changed.` +
            UnusableTableMessage.placementNoteFor(unusable, description) +
            ` ${UnusableTableMessage.adviceFor(unusable, description, qualifiedName)}`;
    }

    /**
     * Why an install creates nothing, when what was found is not in the
     * schema an install creates in, as a sentence that begins with a
     * space. Empty when it is in that schema. A module that words the
     * rest of its refusal itself adds this to it.
     */
    public static placementNoteFor(unusable: UnusableTableInspection, description: Pick<TableOwnerDescription, "installCommand">): string
    {
        if (unusable.placement === "after-creation-schema" && unusable.creationSchema !== null)
        {
            return ` It is in schema '${unusable.schemaName}', which the search path reaches after ` +
                `'${unusable.creationSchema}', where '${description.installCommand}' creates tables, so it creates ` +
                `none: a table created there would be reached instead of this one by every statement that names ` +
                `'${unusable.tableName}' without a schema.`;
        }

        if (unusable.placement === "before-creation-schema")
        {
            return ` It is in schema '${unusable.schemaName}', which the search path reaches before the schema ` +
                `'${description.installCommand}' creates tables in, so a table it created there would never be reached.`;
        }

        return "";
    }

    private static adviceFor(unusable: UnusableTableInspection, description: TableOwnerDescription, qualifiedName: string): string
    {
        const anotherTable = `give ${description.owner} another table with the setting ${description.tableSetting}`;

        if (unusable.state === "not-a-table")
        {
            return `Remove or rename the ${unusable.relationKind} '${qualifiedName}', or ${anotherTable}.`;
        }

        return `Bring the table back to that shape, which '${description.installCommand} --print' shows, ` +
            `${anotherTable}, or drop '${qualifiedName}' and run '${description.installCommand}' again, ` +
            `${description.dropConsequence}.`;
    }

    private static capitalised(text: string): string
    {
        return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
    }
}
