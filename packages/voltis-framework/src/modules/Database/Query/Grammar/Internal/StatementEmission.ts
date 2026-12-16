import { DatabaseValueDomain } from "#voltis/modules/Database/Sql/DatabaseValueDomain";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SqlCompilationError } from "#voltis/modules/Database/Errors/SqlCompilationError";
import type { ColumnEncryption } from "#voltis/modules/Database/Types/ColumnEncryption";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { LockStrength } from "#voltis/modules/Database/Types/LockStrength";
import type { ScopeStack } from "#voltis/modules/Database/Query/Grammar/ScopeStack";
import type { SpliceSink } from "#voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "#voltis/modules/Database/Sql/SqlDialect";

/**
 * One compilation in progress: the sink its text pieces and binds
 * accumulate in — shared with every fragment or builder spliced along
 * the way, so the bind numbering is one sequence — the alias scopes
 * visible at the current point of emission, and the time the
 * statement's writes stamp their tables' timestamps with, when the
 * compilation was given one. Every identifier the grammar writes goes
 * through the dialect's single-segment escape.
 */
export class StatementEmission
{
    public constructor(
        public readonly sink: SpliceSink,
        public readonly scopes: ScopeStack,
        private readonly dialect: SqlDialect,
        private readonly statementTime: Instant | null = null
    )
    {
    }

    /**
     * The time the statement's writes stamp, refused with
     * `QueryBuildError` when the compilation was given none: every
     * builder passes the framework clock's reading when it compiles, so
     * this refuses only a statement compiled some other way.
     */
    public requireStatementTime(): Instant
    {
        if (this.statementTime === null)
        {
            throw new QueryBuildError(
                "a write that stamps its table's timestamps was compiled without the time to stamp them with; compile " +
                "it through its builder, which reads the framework clock when it compiles"
            );
        }

        return this.statementTime;
    }

    public write(text: string): void
    {
        this.sink.textPieces.push(text);
    }

    /**
     * A bound value: pushed BEFORE its placeholder is written, so the
     * placeholder's number is the value's 1-based position. Every bind
     * the grammar emits passes here, so text the database cannot store
     * as written — a lone surrogate, which no UTF-8 can carry, or a NUL
     * character — is refused here whichever expression built the bind — full-text
     * search text, a JSON key or path, a keyset boundary — while the
     * statement is compiled, before any connection sees it.
     */
    public bind(value: DatabaseValue): void
    {
        if (DatabaseValueDomain.holdsUnstorableText(value))
        {
            throw new SqlCompilationError(
                `Bound parameter $${this.sink.parameters.length + 1} is ${DatabaseValueDomain.describe(value)}, not a database value — ` +
                `${DatabaseValueDomain.remedy(value)}.`
            );
        }

        this.sink.parameters.push(value);
        this.sink.textPieces.push(this.dialect.parameterPlaceholder(this.sink.parameters.length));
    }

    /** Marks the parameter just bound as an encrypted column's plaintext — called right after `bind()`, so the position is the sink's current length. */
    public recordEncryptedParameter(encryption: ColumnEncryption): void
    {
        this.sink.encryptedParameters.push({ index: this.sink.parameters.length, encryption });
    }

    /** Records a lock clause written into this statement — the builder's own or a spliced one; the first recorded wins. */
    public recordDeclaredLock(strength: LockStrength): void
    {
        this.sink.declaredLock ??= { strength };
    }

    public writeIdentifier(name: string): void
    {
        this.sink.textPieces.push(this.dialect.escapeIdentifierSegment(name));
    }

    public identifier(name: string): string
    {
        return this.dialect.escapeIdentifierSegment(name);
    }
}
