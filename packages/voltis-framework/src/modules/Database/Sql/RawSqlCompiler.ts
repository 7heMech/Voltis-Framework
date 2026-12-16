import { DatabaseValueDomain } from "#voltis/modules/Database/Sql/DatabaseValueDomain";
import { SqlCompilationError } from "#voltis/modules/Database/Errors/SqlCompilationError";
import { SqlLexer } from "#voltis/modules/Database/Sql/SqlLexer";
import type { SqlScanResult } from "#voltis/modules/Database/Types/SqlScanResult";
import type { SqlDialect } from "#voltis/modules/Database/Sql/SqlDialect";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { NamedQueryParameters, QueryParameters } from "#voltis/modules/Database/Types/QueryParameters";

/**
 * Compiles raw SQL text + parameters into the `CompiledStatement` IR,
 * in one of two explicit modes selected by the parameters argument's
 * type: an ARRAY is positional mode — the text is used verbatim with
 * its dialect-native `$n` placeholders — and an OBJECT is named mode,
 * where `:name` placeholders are rewritten to dialect placeholders
 * client-side, so nothing named ever reaches the server. No
 * parameters argument at all compiles verbatim with zero binds.
 *
 * Also owns the `…Returning` verbs' append rule
 * (`compileEnsuringReturningClause`): strip one trailing semicolon,
 * then — only when the statement has no TOP-LEVEL `returning` token of
 * its own AND its top-level command is not select-natured (`select`,
 * `values`, `table`) — append `returning *` on a fresh line, so a
 * trailing line comment can never swallow it; a command that cannot
 * carry the clause then fails loud at the server. A `returning` clause
 * the caller wrote is always respected (that is how columns are
 * narrowed); a `returning` inside a CTE body sits below the top level
 * and never counts, so a CTE-wrapped write still receives the append it
 * needs; and a SELECT-natured statement — including the
 * `with ins as (insert … returning id) select * from ins` read-back
 * idiom — is left untouched, because `select` cannot carry the clause
 * and already returns its rows.
 */
export class RawSqlCompiler
{
    /**
     * The select-natured top-level commands: statements that return
     * rows by their own nature and cannot carry a RETURNING clause.
     * The append SKIPS these and applies to every other resolution —
     * the returning-capable commands (insert / update / delete /
     * merge), an operator word from a parenthesised set operation, or
     * an unresolvable degenerate statement (`null`) — so a wrong guess
     * fails LOUD at the server (42601) instead of silently handing an
     * unread write back as zero rows. All three words are reserved in
     * Postgres, so a resolved select-natured command is always the
     * genuine keyword, never an identifier.
     */
    private static readonly SELECT_NATURED_COMMANDS: ReadonlySet<string> = new Set(["select", "values", "table"]);

    public constructor(private readonly dialect: SqlDialect) {}

    public compile(sql: string, parameters?: QueryParameters): CompiledStatement
    {
        // One scan for every mode: named-parameter rewriting needs the
        // full result, and even the pass-through modes need the
        // session-state flag the pool's release hygiene reads.
        const scanResult = new SqlLexer(sql).scan();

        if (parameters === undefined)
        {
            return { text: sql, parameters: [], dirtiesSessionState: scanResult.dirtiesSessionState };
        }

        if (RawSqlCompiler.isPositionalParameters(parameters))
        {
            return RawSqlCompiler.compilePositionalMode(sql, parameters, scanResult.dirtiesSessionState);
        }

        return this.compileNamedMode(sql, parameters, scanResult);
    }

    /**
     * The mode selector: an array is positional mode, an object is
     * named mode. (`Array.isArray` alone cannot narrow the readonly
     * array member out of the union, hence the explicit guard.)
     */
    private static isPositionalParameters(parameters: QueryParameters): parameters is readonly DatabaseValue[]
    {
        return Array.isArray(parameters);
    }

    public compileEnsuringReturningClause(sql: string, parameters?: QueryParameters): CompiledStatement
    {
        const scanResult = new SqlLexer(sql).scan();

        const isSelectNatured = scanResult.topLevelCommandKeyword !== null
            && RawSqlCompiler.SELECT_NATURED_COMMANDS.has(scanResult.topLevelCommandKeyword);

        if (scanResult.hasTopLevelReturningToken || isSelectNatured)
        {
            return this.compile(sql, parameters);
        }

        const statementBody = scanResult.trailingSemicolonIndex === null
            ? sql
            : sql.slice(0, scanResult.trailingSemicolonIndex) + sql.slice(scanResult.trailingSemicolonIndex + 1);

        return this.compile(`${statementBody}\nreturning *`, parameters);
    }

    /**
     * Positional mode passes the text through verbatim; only the binds
     * themselves are checked — an `undefined` element (including an
     * array hole) is a bug that must not silently reach the wire, and
     * so is any value outside the `DatabaseValue` domain, which the
     * driver would otherwise serialise as a JSON document.
     */
    private static compilePositionalMode(
        sql: string,
        parameters: readonly DatabaseValue[],
        dirtiesSessionState: boolean
    ): CompiledStatement
    {
        for (let parameterIndex = 0; parameterIndex < parameters.length; parameterIndex += 1)
        {
            const parameterValue: unknown = parameters[parameterIndex];

            if (parameterValue === undefined)
            {
                throw new SqlCompilationError(
                    `Positional parameter $${parameterIndex + 1} is undefined — use null for SQL NULL.`
                );
            }

            if (DatabaseValueDomain.isValue(parameterValue) === false)
            {
                throw new SqlCompilationError(
                    `Positional parameter $${parameterIndex + 1} is ${DatabaseValueDomain.describe(parameterValue)}, not a database value — ` +
                    `${DatabaseValueDomain.remedy(parameterValue)}.`
                );
            }
        }

        return { text: sql, parameters, dirtiesSessionState };
    }

    private compileNamedMode(sql: string, parameters: NamedQueryParameters, scanResult: SqlScanResult): CompiledStatement
    {
        if (scanResult.hasPositionalPlaceholder)
        {
            throw new SqlCompilationError(
                `The statement mixes positional ($n) placeholders with named-parameter mode — ` +
                `pass an array to bind positionally, or use only :name placeholders with an object. ` +
                `Statement: ${sql}`
            );
        }

        const bindPositionsByName = new Map<string, number>();
        const orderedParameters: DatabaseValue[] = [];
        const textPieces: string[] = [];
        let previousEndIndex = 0;

        for (const occurrence of scanResult.namedParameters)
        {
            if (Object.hasOwn(parameters, occurrence.name) === false)
            {
                throw new SqlCompilationError(
                    `Named parameter :${occurrence.name} has no matching key in the parameters object. ` +
                    `Keys provided: ${RawSqlCompiler.describeParameterNames(parameters)}.`,
                    { parameterName: occurrence.name }
                );
            }

            const parameterValue: unknown = parameters[occurrence.name];

            if (parameterValue === undefined)
            {
                throw new SqlCompilationError(
                    `Named parameter :${occurrence.name} is undefined — use null for SQL NULL.`,
                    { parameterName: occurrence.name }
                );
            }

            if (DatabaseValueDomain.isValue(parameterValue) === false)
            {
                throw new SqlCompilationError(
                    `Named parameter :${occurrence.name} is ${DatabaseValueDomain.describe(parameterValue)}, not a database value — ` +
                    `${DatabaseValueDomain.remedy(parameterValue)}.`,
                    { parameterName: occurrence.name }
                );
            }

            let bindPosition = bindPositionsByName.get(occurrence.name);

            if (bindPosition === undefined)
            {
                orderedParameters.push(parameterValue);
                bindPosition = orderedParameters.length;
                bindPositionsByName.set(occurrence.name, bindPosition);
            }

            textPieces.push(sql.slice(previousEndIndex, occurrence.startIndex));
            textPieces.push(this.dialect.parameterPlaceholder(bindPosition));
            previousEndIndex = occurrence.endIndex;
        }

        textPieces.push(sql.slice(previousEndIndex));

        for (const parameterName of Object.keys(parameters))
        {
            if (bindPositionsByName.has(parameterName) === false)
            {
                throw new SqlCompilationError(
                    `Parameters key '${parameterName}' has no matching :${parameterName} placeholder ` +
                    `in the statement.`,
                    { parameterName }
                );
            }
        }

        return { 
            text: textPieces.join(""), 
            parameters: orderedParameters, 
            dirtiesSessionState: scanResult.dirtiesSessionState 
        };
    }

    /** Key NAMES only — parameter values are never echoed anywhere. */
    private static describeParameterNames(parameters: NamedQueryParameters): string
    {
        const parameterNames = Object.keys(parameters);

        return parameterNames.length === 0 ? "(none)" : parameterNames.join(", ");
    }
}
