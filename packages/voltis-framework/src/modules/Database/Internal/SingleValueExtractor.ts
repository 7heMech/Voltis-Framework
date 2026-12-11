import { AmbiguousColumnError } from "#voltis/modules/Database/Errors/AmbiguousColumnError";
import { EmptyResultError } from "#voltis/modules/Database/Errors/EmptyResultError";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { DriverQueryResult } from "#voltis/modules/Database/Types/DriverQueryResult";

/**
 * The one reader behind every single-value surface — `scalar()`, a
 * tagged query's `.value()` and the builders' `value(expression)` —
 * so the call sites can never drift apart on what "the first column
 * of the first row" means.
 *
 * The resolution rules, in order: zero rows and a zero-column row are
 * the same nothing-to-return failure (`EmptyResultError`); a first
 * column whose NAME recurs later in the projection is refused
 * (`AmbiguousColumnError`), because duplicate names collapse to one
 * key per row object and the promised cell is unrecoverable; the
 * honest read indexes by `columnNames[0]` — the driver-reported
 * projection order — never `Object.values(row)[0]`, whose key
 * enumeration reorders integer-like names ascending.
 */
export class SingleValueExtractor
{
    public static extract<Value extends DatabaseValue>(
        result: DriverQueryResult,
        statementText: string
    ): Value
    {
        const firstRow = result.rows.at(0);

        if (firstRow === undefined)
        {
            throw new EmptyResultError(statementText);
        }

        const firstColumnName = result.columnNames.at(0);

        if (firstColumnName === undefined)
        {
            throw new EmptyResultError(statementText);
        }

        if (result.columnNames.includes(firstColumnName, 1))
        {
            throw new AmbiguousColumnError(firstColumnName, statementText);
        }

        return firstRow[firstColumnName] as Value;
    }
}
