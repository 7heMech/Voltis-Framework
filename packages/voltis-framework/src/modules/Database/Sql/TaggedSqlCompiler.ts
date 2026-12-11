import { FragmentSplicer } from "#voltis/modules/Database/Sql/FragmentSplicer";
import { SqlCompilationError } from "#voltis/modules/Database/Errors/SqlCompilationError";
import { SqlLexer } from "#voltis/modules/Database/Sql/SqlLexer";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { SpliceSink } from "#voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "#voltis/modules/Database/Sql/SqlDialect";
import type { SqlFragment } from "#voltis/modules/Database/Sql/SqlFragment";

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
    /** The commands whose own statement spans a lock spliced into them, so the lock needs no transaction of its own. */
    private static readonly WRITE_COMMANDS: ReadonlySet<string> = new Set(["insert", "update", "delete", "merge"]);

    public constructor(dialect: SqlDialect, private readonly splicer: FragmentSplicer = new FragmentSplicer(dialect)) {}

    public compile(fragment: SqlFragment): CompiledStatement
    {
        const sink: SpliceSink = { textPieces: [], parameters: [], declaredLock: null, encryptedParameters: [] };

        this.splicer.splice(fragment, sink);

        // The template path binds exactly what it was given and runs
        // through the raw verbs, which never encrypt — a spliced builder
        // carrying an encrypted column's plaintext would reach the wire
        // in the clear.
        if (sink.encryptedParameters.length > 0)
        {
            throw new SqlCompilationError(
                "a statement that binds an encrypted column's value cannot be spliced into a tagged template: the template " +
                "path binds parameters as written and never encrypts them — run the statement through the builder, which " +
                "encrypts at execution"
            );
        }

        const compiledText = sink.textPieces.join("");
        const scan = new SqlLexer(compiledText).scan();

        // One scan of the composed text: the session-state flag the
        // pool's release hygiene reads — a tagged `listen …` or `set …`
        // dirties a session exactly like its raw-SQL twin — and the
        // top-level command that decides whether a spliced builder's
        // lock rides the statement. Inside a write the lock is spanned
        // by the write's own statement; everywhere else — an
        // unresolvable command included, the fail-loud direction — it
        // needs a transaction, and the connection running the statement
        // refuses it without one.
        return {
            text: compiledText,
            parameters: sink.parameters,
            dirtiesSessionState: scan.dirtiesSessionState,
            ...(sink.declaredLock !== null && TaggedSqlCompiler.isWriteCommand(scan.topLevelCommandKeyword) === false
                ? { declaredLock: sink.declaredLock }
                : {}),
        };
    }

    private static isWriteCommand(commandKeyword: string | null): boolean
    {
        return commandKeyword !== null && TaggedSqlCompiler.WRITE_COMMANDS.has(commandKeyword);
    }
}
