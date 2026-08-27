import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { TransactionBeginModes } from "@voltis/modules/Database/Types/TransactionBeginModes";

/**
 * The Postgres flavour of the dialect seam: `$n` parameter
 * placeholders, and identifiers escaped by double-quoting with `""`
 * doubling. Dots qualify — `user.email` escapes to `"user"."email"` —
 * which means one segment cannot contain a literal dot.
 *
 * Also owns the transaction-control vocabulary. `BEGIN` mode keywords
 * come from the validated `IsolationLevel` as-const values — never
 * from user strings — so the one statement that cannot take bind
 * parameters has no injection surface; the per-transaction timeouts
 * travel through `set_config(name, $1, true)`, `SET LOCAL`'s exact
 * parameterised equivalent (`SET LOCAL` itself cannot take binds).
 */
export class PostgresDialect implements SqlDialect
{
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

                return `"${segment.replaceAll(`"`, `""`)}"`;
            })
            .join(".");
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
     * values from the validated as-const union ARE the Postgres
     * keyword text (`"read committed"`, …), so no mapping layer sits
     * between the option and the emitted SQL; `readOnly: false`
     * deliberately emits nothing — modes are additive keywords, and
     * absence leaves the session default in charge.
     */
    private composeBeginText(modes: TransactionBeginModes): string
    {
        const modeKeywords: string[] = [];

        if (modes.isolation !== null)
        {
            modeKeywords.push(`isolation level ${modes.isolation}`);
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
     * setting name is a dialect-owned literal (the three call sites
     * above), never user input; the validated millisecond value is
     * the one bind, stringified because `set_config` takes text.
     */
    private composeLocalSettingStatement(settingName: string, milliseconds: number): CompiledStatement
    {
        return {
            text: `select set_config('${settingName}', $1, true)`,
            parameters: [String(milliseconds)],
        };
    }
}
