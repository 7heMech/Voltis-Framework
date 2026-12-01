import { AuthTableMissingError } from "@voltis/modules/Auth/Errors/AuthTableMissingError";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";

/**
 * Names the table when a statement of the Auth module's finds that the
 * database does not have it: an app that never ran the install is told
 * what to run, in place of the server's own error.
 */
export class MissingAuthTable
{
    public static readonly displayName: string = "MissingAuthTable";

    /** What Postgres answers a statement that names a table it does not have. */
    public static readonly UNDEFINED_TABLE_SQL_STATE: string = "42P01";

    /** Whether `failure` is the database saying a table does not exist. */
    public static isReportedBy(failure: unknown): boolean
    {
        return failure instanceof QueryExecutionError && failure.sqlState === MissingAuthTable.UNDEFINED_TABLE_SQL_STATE;
    }

    /**
     * Runs a statement, and throws `AuthTableMissingError` naming
     * `tableName` when the database does not have the table.
     */
    public static async naming<ResultType>(tableName: string, runStatement: () => Promise<ResultType>): Promise<ResultType>
    {
        try
        {
            return await runStatement();
        }
        catch (failure)
        {
            if (MissingAuthTable.isReportedBy(failure))
            {
                throw new AuthTableMissingError(tableName, { cause: failure });
            }

            throw failure;
        }
    }
}
