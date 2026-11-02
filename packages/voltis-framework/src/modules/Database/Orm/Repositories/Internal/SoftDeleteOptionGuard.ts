import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";

/**
 * Refuses a call that only a table with the `softDeletes` option
 * honours — reading only retired rows, or restoring one — on a table
 * without it, whose rows are never retired. A repository and its query
 * both refuse through it, so each refusal says the same. Their `this`
 * types make such a call a compile error already; this refuses it
 * when the table's type lost its mark.
 */
export class SoftDeleteOptionGuard
{
    public static readonly displayName: string = "SoftDeleteOptionGuard";

    public static requireOption(table: AnyTable, call: "onlyTrashed()" | "restore()"): void
    {
        if (table.$definition.softDeleteColumn === null)
        {
            throw new QueryBuildError(
                `${call} works on retired rows, and table '${PersistedSubject.tableNameOf(table.$definition)}' declares no ` +
                `softDeletes option, so none of its rows is ever retired`
            );
        }
    }
}
