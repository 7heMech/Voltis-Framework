import { FragmentSplicer } from "@voltis/modules/Database/Sql/FragmentSplicer";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { PostgresQueryGrammar } from "@voltis/modules/Database/Query/Grammar/PostgresQueryGrammar";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import type { QueryGrammar } from "@voltis/modules/Database/Query/Grammar/QueryGrammar";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";

/**
 * The grammar for a dialect, by constructor identity — what the splice
 * protocol needs: an expression written into a tagged template receives
 * only the sink and the dialect, and its text is the grammar's to
 * write. Memoised per dialect instance; a dialect with no grammar fails
 * loud rather than emitting anything.
 */
export class QueryGrammarResolver
{
    private static readonly grammarsByDialect = new WeakMap<SqlDialect, QueryGrammar>();

    public static resolve(dialect: SqlDialect): QueryGrammar
    {
        const memoised = QueryGrammarResolver.grammarsByDialect.get(dialect);

        if (memoised !== undefined)
        {
            return memoised;
        }

        if (dialect instanceof PostgresDialect)
        {
            const grammar = new PostgresQueryGrammar(dialect, new FragmentSplicer(dialect));

            QueryGrammarResolver.grammarsByDialect.set(dialect, grammar);

            return grammar;
        }

        throw new QueryBuildError("no query grammar exists for this SQL dialect — the query builder compiles for Postgres");
    }
}
