import { SessionStreamLease } from "@voltis/modules/Database/Transactions/SessionStreamLease";
import type { ColumnCipher } from "@voltis/modules/Database/Query/Execution/ColumnCipher";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { QueryTarget } from "@voltis/modules/Database/Query/Execution/QueryTarget";
import type { ResolvedStreamOptions } from "@voltis/modules/Database/Query/Execution/Types/ResolvedStreamOptions";
import type { StreamConnectionLease } from "@voltis/modules/Database/Query/Execution/Types/StreamConnectionLease";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";

/**
 * The transaction handle's `QueryTarget`: every builder statement runs
 * on the session's one connection through the handle's guarded
 * statement execution — the same serialised queue, aborted and settled
 * guards, and slow-statement reporting every handle statement gets.
 * The nature is irrelevant on a session (one connection, one side),
 * and a lock the statement carries needs no refusal here: the session
 * IS the transaction.
 */
export class SessionQueryTarget implements QueryTarget
{
    public readonly connectionName: string;

    public constructor(
        private readonly session: TransactionSession,
        private readonly executeUserStatement: (statement: CompiledStatement) => Promise<DriverQueryResult>,
        private readonly cipher: ColumnCipher
    )
    {
        this.connectionName = session.connectionName;
    }

    public async execute(statement: CompiledStatement, _naturalSide: ConnectionSide): Promise<DriverQueryResult>
    {
        return await this.executeUserStatement(await this.cipher.encryptMarkedBinds(statement));
    }

    /** The session's own connection: the cursor opens and every read runs on its serialised queue, and it holds the session's one stream slot. */
    public openStream(statement: CompiledStatement, _naturalSide: ConnectionSide, options: ResolvedStreamOptions): StreamConnectionLease
    {
        return new SessionStreamLease(this.session, statement, options.batchSize, this.cipher);
    }
}
