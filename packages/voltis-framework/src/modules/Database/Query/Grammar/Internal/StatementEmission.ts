import type { ColumnEncryption } from "@voltis/modules/Database/Types/ColumnEncryption";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { LockStrength } from "@voltis/modules/Database/Types/LockStrength";
import type { ScopeStack } from "@voltis/modules/Database/Query/Grammar/ScopeStack";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";

/**
 * One compilation in progress: the sink its text pieces and binds
 * accumulate in — shared with every fragment or builder spliced along
 * the way, so the bind numbering is one sequence — and the alias scopes
 * visible at the current point of emission. Every identifier the
 * grammar writes goes through the dialect's single-segment escape.
 */
export class StatementEmission
{
    public constructor(
        public readonly sink: SpliceSink,
        public readonly scopes: ScopeStack,
        private readonly dialect: SqlDialect
    )
    {
    }

    public write(text: string): void
    {
        this.sink.textPieces.push(text);
    }

    /** A bound value: pushed BEFORE its placeholder is written, so the placeholder's number is the value's 1-based position. */
    public bind(value: DatabaseValue): void
    {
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
