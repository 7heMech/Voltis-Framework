import { IsolationLevel } from "@voltis/modules/Database/Types/IsolationLevel";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { TransactionBeginModes } from "@voltis/modules/Database/Types/TransactionBeginModes";

/** The transaction-scoped settings the begin recipe may emit — a closed, dialect-owned set. */
type LocalTimeoutSettingName = "statement_timeout" | "lock_timeout" | "idle_in_transaction_session_timeout";

/**
 * The Postgres flavour of the dialect seam: `$n` parameter
 * placeholders, and identifiers escaped by double-quoting with `""`
 * doubling. Dots qualify — `user.email` escapes to `"user"."email"` —
 * which means one segment cannot contain a literal dot.
 *
 * Also owns the transaction-control vocabulary. `BEGIN` mode keywords
 * come through {@link ISOLATION_KEYWORDS} — a closed lookup, so an
 * unknown isolation value fails loud INSIDE this class rather than
 * splicing arbitrary text into the one statement that cannot take
 * bind parameters, whoever calls it and however the callers'
 * validation evolves. The per-transaction timeouts travel through
 * `set_config(name, $1, true)`, `SET LOCAL`'s exact parameterised
 * equivalent (`SET LOCAL` itself cannot take binds).
 */
export class PostgresDialect implements SqlDialect
{
    /**
     * Postgres timeout settings are int32 GUCs — anything above this
     * passes a bare safe-integer check and then fails at the server
     * with 22023, costing the pooled connection the recipe ran on.
     */
    public static readonly MAXIMUM_TIMEOUT_SETTING_MS: number = 2_147_483_647;

    /**
     * The protocol's Bind message carries a statement's parameter count
     * as a 16-bit number. pg writes a larger count masked to 16 bits
     * rather than refusing it, so the server receives the count wrapped
     * (65,536 as 0) and refuses the message with 08P01, which the error
     * translator reads, by its class, as a lost connection.
     */
    public static readonly MAXIMUM_BIND_PARAMETERS: number = 65_535;

    /**
     * The keyword text per validated isolation level. The union's
     * values ARE the keywords, so the table looks tautological — its
     * point is fail-closed emission: a value outside the union throws
     * instead of becoming SQL text.
     */
    private static readonly ISOLATION_KEYWORDS: Readonly<Record<IsolationLevel, string>> = {
        [IsolationLevel.ReadCommitted]: "read committed",
        [IsolationLevel.RepeatableRead]: "repeatable read",
        [IsolationLevel.Serializable]: "serializable",
    };

    public readonly maximumTimeoutSettingMs: number = PostgresDialect.MAXIMUM_TIMEOUT_SETTING_MS;

    public readonly maximumBindParameters: number = PostgresDialect.MAXIMUM_BIND_PARAMETERS;

    public parameterPlaceholder(position: number): string
    {
        return `$${position}`;
    }

    public escapeIdentifier(name: string): string
    {
        const segments = name.split(".");

        return segments
            .map((segment) =>
            {
                if (segment.length === 0)
                {
                    throw new SqlCompilationError(
                        `Identifier '${name}' contains an empty segment — dots qualify ` +
                        `(schema.table.column), so every segment needs a name.`
                    );
                }

                return this.escapeIdentifierSegment(segment);
            })
            .join(".");
    }

    public escapeIdentifierSegment(name: string): string
    {
        if (name.length === 0)
        {
            throw new SqlCompilationError("An identifier cannot be empty.");
        }

        if (name.includes("\0"))
        {
            throw new SqlCompilationError("An identifier cannot contain a NUL character.");
        }

        return `"${name.replaceAll(`"`, `""`)}"`;
    }

    public composeBeginStatements(modes: TransactionBeginModes): readonly CompiledStatement[]
    {
        const statements: CompiledStatement[] = [
            { text: this.composeBeginText(modes), parameters: [] },
        ];

        if (modes.statementTimeoutMs !== null)
        {
            statements.push(this.composeLocalSettingStatement("statement_timeout", modes.statementTimeoutMs));
        }

        if (modes.lockTimeoutMs !== null)
        {
            statements.push(this.composeLocalSettingStatement("lock_timeout", modes.lockTimeoutMs));
        }

        if (modes.idleInTransactionTimeoutMs !== null)
        {
            statements.push(
                this.composeLocalSettingStatement("idle_in_transaction_session_timeout", modes.idleInTransactionTimeoutMs)
            );
        }

        return statements;
    }

    public composeCommitStatement(): CompiledStatement
    {
        return { text: "commit", parameters: [] };
    }

    public composeRollbackStatement(): CompiledStatement
    {
        return { text: "rollback", parameters: [] };
    }

    public composeSavepointStatement(savepointName: string): CompiledStatement
    {
        return { text: `savepoint ${this.escapeIdentifier(savepointName)}`, parameters: [] };
    }

    public composeRollbackToSavepointStatement(savepointName: string): CompiledStatement
    {
        return { text: `rollback to savepoint ${this.escapeIdentifier(savepointName)}`, parameters: [] };
    }

    public composeReleaseSavepointStatement(savepointName: string): CompiledStatement
    {
        return { text: `release savepoint ${this.escapeIdentifier(savepointName)}`, parameters: [] };
    }

    /**
     * `begin` with space-separated mode keywords. The isolation
     * keyword comes from the closed lookup — never from the incoming
     * value directly — so this text is fail-closed; `readOnly: false`
     * deliberately emits nothing — modes are additive keywords, and
     * absence leaves the session default in charge.
     */
    private composeBeginText(modes: TransactionBeginModes): string
    {
        const modeKeywords: string[] = [];

        if (modes.isolation !== null)
        {
            // OWN-property membership, not an index probe: inherited
            // keys ("constructor", "__proto__") resolve through
            // Object.prototype, pass an undefined-check, and would
            // turn into garbage BEGIN text — the fail-closed table
            // consults only its own rows.
            if (Object.hasOwn(PostgresDialect.ISOLATION_KEYWORDS, modes.isolation) === false)
            {
                throw new SqlCompilationError(
                    `Isolation level '${String(modes.isolation)}' is not a member of the dialect's keyword ` +
                    `table — BEGIN takes no bind parameters, so an unknown value must fail here rather ` +
                    `than become SQL text.`
                );
            }

            modeKeywords.push(`isolation level ${PostgresDialect.ISOLATION_KEYWORDS[modes.isolation]}`);
        }

        if (modes.readOnly === true)
        {
            modeKeywords.push("read only");
        }

        if (modes.deferrable === true)
        {
            modeKeywords.push("deferrable");
        }

        if (modeKeywords.length === 0)
        {
            return "begin";
        }

        return `begin ${modeKeywords.join(" ")}`;
    }

    /**
     * One transaction-scoped setting: `set_config(name, value, true)`
     * reverts at transaction end exactly like `SET LOCAL`. The
     * setting name is closed to the dialect-owned union — the type
     * refuses anything but the three literals — and the validated
     * millisecond value is the one bind, stringified because
     * `set_config` takes text.
     */
    private composeLocalSettingStatement(settingName: LocalTimeoutSettingName, milliseconds: number): CompiledStatement
    {
        return {
            text: `select set_config('${settingName}', $1, true)`,
            parameters: [String(milliseconds)],
        };
    }
}
