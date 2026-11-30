import { AuthSchemaSql } from "@voltis/modules/Auth/Install/AuthSchemaSql";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { TableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";

/**
 * Reads what the users table's name reaches on the connection's search
 * path (`SearchPathTableInspector`), judged against the columns the
 * install creates and the kind of key the declaration gives the table:
 * a table whose key is of another type is `mismatched`, though it lacks
 * no column. A column of the app's own is not asked for here: the
 * install does not create it, and its absence is named separately.
 */
export class AuthTableInspector
{
    public static readonly displayName: string = "AuthTableInspector";

    private readonly inspector: SearchPathTableInspector;

    public constructor(
        connection: DatabaseConnection,
        private readonly usersTable: TableDefinition
    )
    {
        this.inspector = new SearchPathTableInspector(connection);
    }

    public async inspect(): Promise<TableInspection>
    {
        const inspection = await this.inspector.inspect(this.usersTable.name, AuthSchemaSql.installedColumnNames(this.usersTable));

        if (inspection.state !== "installed" || this.keyTypeProblemOf(inspection) === null)
        {
            return inspection;
        }

        return { ...inspection, state: "mismatched", missingColumns: [] };
    }

    /**
     * What is wrong with the type of the table's key, as a clause for a
     * refusal, or `null` when it is the type the declaration gives it.
     */
    public keyTypeProblemOf(inspection: Extract<TableInspection, { readonly state: "installed" | "mismatched" }>): string | null
    {
        const keyColumnName = AuthSchemaSql.keyColumnName(this.usersTable);
        const foundKeyType = inspection.columnTypes.get(keyColumnName) ?? null;
        const declaredKeyType = AuthSchemaSql.reportedKeyTypeOf(this.usersTable);

        if (foundKeyType === null || foundKeyType === declaredKeyType)
        {
            return null;
        }

        return `its ${keyColumnName} column has the type '${foundKeyType}', where the table's declaration gives it '${declaredKeyType}'`;
    }

    /**
     * The columns the declaration names that a table in the database
     * does not have, compared by name alone.
     */
    public declaredColumnsNotIn(inspection: Extract<TableInspection, { readonly state: "installed" | "mismatched" }>): readonly string[]
    {
        return AuthSchemaSql.declaredColumnNames(this.usersTable)
            .filter((declaredColumnName) => inspection.columnTypes.has(declaredColumnName) === false);
    }
}
