import { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
import { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import { SqlLexer } from "@voltis/modules/Database/Sql/SqlLexer";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { SqlInterpolation } from "@voltis/modules/Database/Types/SqlInterpolation";

/**
 * Compiles a tagged-template fragment tree into the `CompiledStatement`
 * IR. Every plain interpolation becomes a bound parameter — the
 * emitted text never contains a user value, which is what makes
 * injection impossible by construction rather than by discipline. The
 * two deliberate non-bind interpolations: `IdentifierFragment`
 * (escaped through the dialect) and nested fragments / unconsumed
 * `PendingQuery` handles (spliced inline, their own interpolations
 * continuing the shared bind numbering).
 *
 * Arrays pass through as SINGLE binds — a Postgres array value for
 * `any($n)` — never expanded into IN-lists.
 */
export class TaggedSqlCompiler
{
    public constructor(private readonly dialect: SqlDialect) {}

    public compile(fragment: SqlFragment): CompiledStatement
    {
        const textPieces: string[] = [];
        const parameters: DatabaseValue[] = [];

        this.appendFragment(fragment, textPieces, parameters);

        const compiledText = textPieces.join("");

        // One scan of the composed text for the session-state flag the
        // pool's release hygiene reads — a tagged `listen …` or
        // `set …` dirties a session exactly like its raw-SQL twin.
        return {
            text: compiledText,
            parameters,
            dirtiesSessionState: new SqlLexer(compiledText).scan().dirtiesSessionState,
        };
    }

    private appendFragment(fragment: SqlFragment, textPieces: string[], parameters: DatabaseValue[]): void
    {
        for (let pieceIndex = 0; pieceIndex < fragment.strings.length; pieceIndex += 1)
        {
            textPieces.push(fragment.strings[pieceIndex]);

            if (pieceIndex < fragment.values.length)
            {
                this.appendInterpolation(fragment.values[pieceIndex], textPieces, parameters);
            }
        }
    }

    /**
     * The parameter admits `undefined` deliberately: the type system
     * bans it at every call site, but a plain-JavaScript caller (or a
     * sparse values array) can still smuggle one in at runtime, and it
     * must fail loud here rather than reach the wire as an accidental
     * NULL.
     */
    private appendInterpolation(
        interpolation: SqlInterpolation | undefined,
        textPieces: string[],
        parameters: DatabaseValue[]
    ): void
    {
        if (interpolation === undefined)
        {
            throw new SqlCompilationError("A template interpolation is undefined — use null for SQL NULL.");
        }

        if (interpolation instanceof IdentifierFragment)
        {
            textPieces.push(this.dialect.escapeIdentifier(interpolation.name));
            return;
        }

        if (interpolation instanceof PendingQuery)
        {
            this.appendFragment(interpolation.toFragment(), textPieces, parameters);
            return;
        }

        if (interpolation instanceof SqlFragment)
        {
            this.appendFragment(interpolation, textPieces, parameters);
            return;
        }

        parameters.push(interpolation);
        textPieces.push(this.dialect.parameterPlaceholder(parameters.length));
    }
}
