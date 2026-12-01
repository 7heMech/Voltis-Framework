import { AuthSchemaSql } from "@voltis/modules/Auth/Install/AuthSchemaSql";
import { UserIdReferenceColumn } from "@voltis/modules/Auth/Schema/UserIdReferenceColumn";
import type { AuthTableKey } from "@voltis/modules/Auth/Types/AuthTableKey";
import type { AuthTableNames } from "@voltis/modules/Auth/Types/AuthTableNames";
import type { AuthTableState } from "@voltis/modules/Auth/Types/AuthTableState";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { TableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";

/**
 * Reads what each of auth's table names reaches on the connection's
 * search path (`SearchPathTableInspector`), judged against the columns
 * the install creates and the kind of key the users table's declaration
 * gives it. A table that lacks no column is still `mismatched` when the
 * column that holds a user's id is of another type: the users table's
 * own key, or the `user_id` column of a table of links or codes.
 *
 * A column of the app's own is not asked for here: the install does not
 * create it, and its absence is named separately.
 */
export class AuthTableInspector
{
    public static readonly displayName: string = "AuthTableInspector";

    private readonly inspector: SearchPathTableInspector;

    public constructor(
        connection: DatabaseConnection,
        private readonly usersTable: TableDefinition,
        private readonly tableNames: AuthTableNames
    )
    {
        this.inspector = new SearchPathTableInspector(connection);
    }

    /** Every one of auth's tables, in the order the install creates them. */
    public async inspect(): Promise<readonly AuthTableState[]>
    {
        return await Promise.all(AuthSchemaSql.TABLE_KEYS.map(async (tableKey) => await this.inspectTable(tableKey)));
    }

    public async inspectTable(tableKey: AuthTableKey): Promise<AuthTableState>
    {
        const tableName = AuthSchemaSql.tableNameOf(tableKey, this.usersTable, this.tableNames);
        const inspection = await this.inspector.inspect(tableName, AuthSchemaSql.installedColumnNames(tableKey, this.usersTable));

        if (inspection.state !== "installed")
        {
            return { tableKey: tableKey, tableName: tableName, inspection: inspection, columnTypeProblem: null };
        }

        const columnTypeProblem = this.userIdTypeProblemOf(tableKey, inspection);

        return {
            tableKey: tableKey,
            tableName: tableName,
            inspection: columnTypeProblem === null ? inspection : { ...inspection, state: "mismatched", missingColumns: [] },
            columnTypeProblem: columnTypeProblem,
        };
    }

    /**
     * The columns the users table's declaration names that a table in
     * the database does not have, compared by name alone.
     */
    public declaredColumnsNotIn(inspection: Extract<TableInspection, { readonly state: "installed" | "mismatched" }>): readonly string[]
    {
        return AuthSchemaSql.declaredColumnNames(this.usersTable)
            .filter((declaredColumnName) => inspection.columnTypes.has(declaredColumnName) === false);
    }

    /**
     * What is wrong with the type of the column that holds a user's id,
     * as a clause for a refusal, or `null` when it is the type the
     * users table's declaration gives its key.
     */
    private userIdTypeProblemOf(
        tableKey: AuthTableKey,
        inspection: Extract<TableInspection, { readonly state: "installed" }>
    ): string | null
    {
        const userIdColumnName = tableKey === "users" ? AuthSchemaSql.keyColumnName(this.usersTable) : UserIdReferenceColumn.COLUMN_NAME;
        const foundType = inspection.columnTypes.get(userIdColumnName) ?? null;
        const declaredKeyType = AuthSchemaSql.reportedKeyTypeOf(this.usersTable);

        if (foundType === null || foundType === declaredKeyType)
        {
            return null;
        }

        return tableKey === "users"
            ? `its ${userIdColumnName} column has the type '${foundType}', where the table's declaration gives it '${declaredKeyType}'`
            : `its ${userIdColumnName} column has the type '${foundType}', where the users table's key is '${declaredKeyType}'`;
    }
}
