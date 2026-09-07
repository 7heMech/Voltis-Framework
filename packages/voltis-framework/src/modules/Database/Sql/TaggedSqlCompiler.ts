import { FragmentSplicer } from "@voltis/modules/Database/Sql/FragmentSplicer";
import { SqlLexer } from "@voltis/modules/Database/Sql/SqlLexer";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";

/**
 * Compiles a tagged-template fragment tree into the `CompiledStatement`
 * IR. Every plain interpolation becomes a bound parameter — the emitted
 * text never contains a user value, which is what makes injection
 * impossible by construction rather than by discipline. The walk itself
 * is `FragmentSplicer`'s, shared with the query grammar: its four
 * deliberate non-bind paths (identifiers, nested fragments, unconsumed
 * `PendingQuery` handles, and the splice protocol that lets expressions
 * and table references write themselves) are documented there and on
 * `SqlInterpolation`.
 *
 * Arrays pass through as SINGLE binds — a Postgres array value for
 * `any($n)` — never expanded into IN-lists.
 */
export class TaggedSqlCompiler
{
    public constructor(dialect: SqlDialect, private readonly splicer: FragmentSplicer = new FragmentSplicer(dialect)) {}

    public compile(fragment: SqlFragment): CompiledStatement
    {
        const sink: SpliceSink = { textPieces: [], parameters: [] };

        this.splicer.splice(fragment, sink);

        const compiledText = sink.textPieces.join("");

        // One scan of the composed text for the session-state flag the
        // pool's release hygiene reads — a tagged `listen …` or
        // `set …` dirties a session exactly like its raw-SQL twin.
        return {
            text: compiledText,
            parameters: sink.parameters,
            dirtiesSessionState: new SqlLexer(compiledText).scan().dirtiesSessionState,
        };
    }
}
