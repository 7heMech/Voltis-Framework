import { ColumnOwnership } from "#voltis/modules/Database/Schema/ColumnOwnership";
import { ColumnValueDomain } from "#voltis/modules/Database/Schema/ColumnValueDomain";
import { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { db } from "#voltis/modules/Database/Helpers/db";
import type { DatabaseCheckTarget } from "#voltis/modules/Validation/Types/DatabaseCheckTarget";
import type { ResolvedColumn } from "#voltis/modules/Database/Schema/Types/ResolvedColumn";

/**
 * A text or integer column, as the checks use it. The runtime column
 * union also holds families whose comparison members refuse every
 * value (encrypted, JSON), so it never widens to this on its own; the
 * seam widens a column only after `requireCheckableColumn` — or, for a
 * primary key, the `ignore` domain check — has proved it comparable.
 */
type ComparableColumn = Expression<unknown, string, boolean, string>;

/**
 * The single seam between the Validation module and the Database
 * module: every runtime import Validation makes from Database lives in
 * this file, and only from files with no import path back into
 * Validation. The Database module already reaches Validation at
 * runtime through Pagination — `DatabaseManager` and
 * `SelectQueryBuilder` import `PaginationRequestReader`, which imports
 * `v` — so importing the `voltis/database` barrel, the manager, a
 * connection or a query builder here would close an import cycle.
 * Those arrive `import type` or not at all, and a boundary test pins
 * the rule.
 *
 * It resolves a `.unique()` / `.exists()` check when the chain is
 * built, refusing with `QueryBuildError` a column or option the rule
 * cannot check; judges a value against the checked column's domain,
 * through the Database module's `ColumnValueDomain`; and runs the
 * check's one query. The query reaches the
 * database through the public `db()` helper: the rules are values
 * userland chains build and no DI-wired code ever constructs, and the
 * only DI route — `.rule()` through the `RuleResolver` — starts from a
 * global itself and is unavailable to `v.validate()` and
 * `schema.validate()`.
 */
export class DatabaseRowProbe
{
    /**
     * Resolves the column a rule checks and the conditions its options
     * add. Every refusal fires here, when the chain is built — never
     * while a value is being validated.
     */
    public static resolveTarget(
        ruleName: "unique" | "exists",
        fieldKind: "string" | "number",
        column: { readonly $table: string; readonly $column: string },
        ignore: string | number | bigint | null | undefined,
        where: unknown
    ): DatabaseCheckTarget
    {
        const table = DatabaseRowProbe.requireOwningTable(ruleName, column);
        const columnPath = `${table.$name}.${column.$column}`;
        const definition = table.$definition.column(column.$column).definition;

        DatabaseRowProbe.requireCheckableColumn(ruleName, fieldKind, columnPath, definition);

        return {
            table: table,
            column: table.$column(column.$column) as unknown as ComparableColumn,
            sqlType: definition.sqlType,
            decode: definition.declaredDecode,
            connectionName: table.$definition.connection,
            ignoreValue: ignore ?? null,
            ignoreCondition: DatabaseRowProbe.resolveIgnoreCondition(ruleName, table, ignore),
            where: DatabaseRowProbe.resolveWhereCondition(ruleName, column.$table, where),
            // A unique index covers retired rows too, so `.unique()`
            // counts them; a retired row is gone, so `.exists()` does not.
            includesRetiredRows: ruleName === "unique",
        };
    }

    /**
     * Whether the checked column's SQL type can hold the value, judged
     * before the check queries: a value outside the column's domain
     * would fail the statement, and no row could hold it.
     */
    public static fitsColumn(value: unknown, target: DatabaseCheckTarget): boolean
    {
        return ColumnValueDomain.accepts(value, target.sqlType, target.decode);
    }

    /**
     * Whether a row holds the value, under the target's conditions. The
     * check reads the write side, where a replica's stale answer can't
     * pass a value that is already taken — inside a transaction it
     * joins the transaction's session instead, as every query does. It
     * selects the checked column only, and lets every failure
     * propagate: the value was checked against the column's domain
     * first, so a server error here is never the user's input.
     */
    public static async hasRow(target: DatabaseCheckTarget, value: string | number): Promise<boolean>
    {
        let query = db(target.connectionName ?? undefined).write
            .from(target.table)
            .select(target.column)
            .where(target.column.eq(value));

        if (target.ignoreCondition !== null)
        {
            query = query.where(target.ignoreCondition);
        }

        if (target.where !== null)
        {
            query = query.where(target.where);
        }

        if (target.includesRetiredRows)
        {
            query = query.withTrashed();
        }

        return await query.exists();
    }

    /**
     * The table declaration that built the column, found by the column
     * object itself: a column names its table only by alias. A column
     * of a named query, CTE or values source has no declaration, and a
     * column built by another installed copy of the framework is
     * registered with that copy, so neither is found. A value with no
     * table alias and column name reached here past the types, and the
     * refusal names its kind.
     */
    private static requireOwningTable(ruleName: string, column: unknown): DatabaseCheckTarget["table"]
    {
        const table = typeof column === "object" && column !== null ? ColumnOwnership.ownerOf(column) : null;

        if (table !== null)
        {
            return table;
        }

        if (DatabaseRowProbe.carriesColumnIdentity(column))
        {
            throw new QueryBuildError(
                `${ruleName}() cannot find the table declaration '${column.$table}.${column.$column}' belongs to — ` +
                "it checks a column of a table() declaration, such as users.email; a named-query, CTE or values-source " +
                "column has no declaration, and a column built by another installed copy of the framework is unknown to this one"
            );
        }

        throw new QueryBuildError(
            `${ruleName}() checks a column of a table() declaration, such as users.email — ` +
            `received ${DatabaseRowProbe.describeNonColumn(column)}`
        );
    }

    private static carriesColumnIdentity(value: unknown): value is { readonly $table: string; readonly $column: string }
    {
        return typeof value === "object"
            && value !== null
            && "$table" in value
            && typeof value.$table === "string"
            && "$column" in value
            && typeof value.$column === "string";
    }

    private static describeNonColumn(value: unknown): string
    {
        if (value instanceof Expression)
        {
            return "an expression";
        }

        if (value === null)
        {
            return "null";
        }

        if (value === undefined)
        {
            return "undefined";
        }

        return typeof value === "object" ? "an object" : `a ${typeof value}`;
    }

    /**
     * A column the field's values can be compared with: a text column
     * (`text`, `varchar`, `citext`, `uuid`) or a plain `bigint()` for a
     * string field, an integer column for a number field. The types
     * refuse the rest already; this is the refusal for a value forced
     * past them.
     */
    private static requireCheckableColumn(
        ruleName: string,
        fieldKind: "string" | "number",
        columnPath: string,
        definition: ResolvedColumn["definition"]
    ): void
    {
        if (definition.family === "encrypted")
        {
            throw new QueryBuildError(
                `${ruleName}() cannot check the encrypted column '${columnPath}' — ciphertext is random per write, ` +
                "so no stored value compares equal to the input"
            );
        }

        const isInt8 = definition.sqlType === "int8" || definition.sqlType === "bigserial";
        const fitsStringField =
            (definition.family === "text" && ["text", "varchar", "citext", "uuid"].includes(definition.sqlType))
            || (isInt8 && definition.declaredDecode === "none");
        const fitsNumberField =
            (definition.family === "numeric" && ["int2", "int4", "serial"].includes(definition.sqlType))
            || (isInt8 && definition.declaredDecode === "number");

        if (fieldKind === "string" && fitsStringField === false)
        {
            throw new QueryBuildError(
                `${ruleName}() on a string field cannot check the ${definition.sqlType} column '${columnPath}' — ` +
                "a string field checks a text, varchar, citext or uuid column, or a plain bigint()"
            );
        }

        if (fieldKind === "number" && fitsNumberField === false)
        {
            throw new QueryBuildError(
                `${ruleName}() on a number field cannot check the ${definition.sqlType} column '${columnPath}' — ` +
                "a number field checks smallint(), integer(), serial(), or an int8 read with asNumber()"
            );
        }
    }

    /**
     * `ignore` excludes the row being updated by its primary key. The
     * key must be a single column, and the value one the key can hold —
     * checked now, so it can never fail the check's query later. The
     * refusal never echoes the value.
     */
    private static resolveIgnoreCondition(
        ruleName: string,
        table: DatabaseCheckTarget["table"],
        ignore: string | number | bigint | null | undefined
    ): Expression<boolean | null, string, boolean> | null
    {
        if (ignore === undefined)
        {
            return null;
        }

        if (ignore === null)
        {
            throw new QueryBuildError(
                `${ruleName}()'s ignore option takes the primary-key value of the row being updated — null ignores ` +
                "nothing; leave the option out instead"
            );
        }

        const keyProperties = table.$definition.primaryKey;

        if (keyProperties.length !== 1)
        {
            throw new QueryBuildError(
                `${ruleName}()'s ignore option needs a table with a single-column primary key — '${table.$name}' has ` +
                `${keyProperties.length === 0 ? "none" : "a composite one"}; scope the check with the where option instead`
            );
        }

        const keyProperty = keyProperties[0]!;
        const keyDefinition = table.$definition.column(keyProperty).definition;

        if (ColumnValueDomain.accepts(ignore, keyDefinition.sqlType, keyDefinition.declaredDecode) === false)
        {
            throw new QueryBuildError(
                `${ruleName}()'s ignore option is not a value the primary key '${table.$name}.${keyProperty}' ` +
                `(${keyDefinition.sqlType}) can hold — pass the key of the row being updated`
            );
        }

        return (table.$column(keyProperty) as unknown as ComparableColumn).ne(ignore);
    }

    /**
     * `where` scopes the check, and may only reference the checked
     * column's table: the check selects from that table alone. A
     * correlated subquery reports only its outer references and passes.
     * A raw `sql` fragment reports the tables of the columns it
     * interpolates, and nothing of the SQL written as its text.
     */
    private static resolveWhereCondition(
        ruleName: string,
        tableAlias: string,
        where: unknown
    ): Expression<boolean | null, string, boolean> | null
    {
        if (where === undefined)
        {
            return null;
        }

        if ((where instanceof Expression) === false)
        {
            throw new QueryBuildError(
                `${ruleName}()'s where option takes a boolean expression over '${tableAlias}', ` +
                `such as ${tableAlias}.deletedAt.isNull()`
            );
        }

        const foreignAlias = where.referencedAliases.find((referencedAlias) => referencedAlias !== tableAlias);

        if (foreignAlias !== undefined)
        {
            throw new QueryBuildError(
                `${ruleName}()'s where option may only reference '${tableAlias}', the checked column's table — ` +
                `it references '${foreignAlias}'`
            );
        }

        return where as Expression<boolean | null, string, boolean>;
    }
}
