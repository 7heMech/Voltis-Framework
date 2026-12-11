import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { DeclaredLock } from "#voltis/modules/Database/Types/DeclaredLock";
import type { EncryptedParameter } from "#voltis/modules/Database/Types/EncryptedParameter";

/**
 * The intermediate representation every execution path converges on
 * before touching a driver: dialect-native text plus ordered
 * positional binds. The text never contains a user value — binding is
 * the only route a value takes to the server.
 *
 * This is the module's central seam: a query builder, when one lands,
 * is simply a fluent API that emits `CompiledStatement`, and MySQL
 * support is a dialect emitting `?` placeholders plus a driver —
 * nothing between the compilers and the wire changes.
 */
export type CompiledStatement = {
    /** e.g. `"select * from users where id = $1"` */
    readonly text: string;

    /** Ordered positional binds, e.g. `[42]`. */
    readonly parameters: readonly DatabaseValue[];

    /**
     * The statement creates session state that survives execution (a
     * non-`LOCAL` `SET`, `CREATE TEMP …`, `PREPARE`, `LISTEN`,
     * `DECLARE`) — set by the compilers from the lexer's scan; the
     * execution paths mark the holding connection dirty so the pool's
     * release hygiene knows to reset it. Absent ≡ `false`: control
     * statements the dialect composes inline are session-clean.
     */
    readonly dirtiesSessionState?: boolean;

    /**
     * A row lock a builder declared somewhere in the statement, carried
     * so the connection that runs it can refuse it outside a
     * transaction (`LockOutsideTransactionError`). Set only for a
     * select-natured statement: a lock nested inside a write is spanned
     * by the write's own statement and needs no transaction. Absent ≡
     * none — raw text and hand-written template SQL never carry it.
     */
    readonly declaredLock?: DeclaredLock;

    /**
     * The parameters still holding an encrypted column's PLAINTEXT — the
     * grammar marks each bind it writes for such a column, and the
     * execution boundary replaces every marked value with its token
     * before a driver sees the statement, dropping the marks. Absent ≡
     * none: raw text and template SQL bind exactly as written.
     */
    readonly encryptedParameters?: readonly EncryptedParameter[];
};
