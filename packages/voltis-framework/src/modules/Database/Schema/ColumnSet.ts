import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryGrammarResolver } from "@voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { SPLICE_INTO } from "@voltis/modules/Database/Sql/SpliceProtocol";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnExpression } from "@voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { SqlSpliceable } from "@voltis/modules/Database/Sql/SpliceProtocol";

/**
 * What `table.$except(...columns)` returns: every column of the table
 * except the listed ones, in declaration order — `select()` and
 * `returning()` expand it exactly like a table reference. The
 * phantom `$definitions` is the table's with the excluded keys
 * omitted; `$columnSet` is the marker the selection machinery keys on.
 *
 * Interpolated into a tagged template, the set splices as a
 * comma-separated list of its escaped columns — a select list or a
 * returning list written by hand. A set holding an encrypted column
 * is refused there: the template path never decrypts, so the row it
 * reads would carry the token.
 */
export class ColumnSet<Alias extends string, Definitions extends ColumnDefinitions> implements SqlSpliceable
{
    public declare readonly $definitions: Definitions;
    public declare readonly $columnSet: true;

    public constructor(
        public readonly $alias: Alias,
        public readonly $columns: readonly ColumnExpression[]
    )
    {
    }

    public [SPLICE_INTO](sink: SpliceSink, dialect: SqlDialect): void
    {
        if (this.$columns.length === 0)
        {
            throw new QueryBuildError(`the column set over '${this.$alias}' excludes every column — there is nothing to splice`);
        }

        const encryptedColumn = this.$columns.find((column) => column.family === ColumnFamily.Encrypted);

        if (encryptedColumn !== undefined)
        {
            throw new QueryBuildError(
                `the column set over '${this.$alias}' holds the encrypted column '${encryptedColumn.$column}' — a tagged template reads ` +
                "its ciphertext as it is and never decrypts; exclude it with $except(...)"
            );
        }

        const grammar = QueryGrammarResolver.resolve(dialect);

        this.$columns.forEach((column, index) =>
        {
            if (index > 0)
            {
                sink.textPieces.push(", ");
            }

            grammar.spliceExpression(column.node, sink);
        });
    }
}
