import type { PersistenceBinding } from "#voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { StagedOperation } from "#voltis/modules/Database/Orm/Types/StagedOperation";
import type { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";

/**
 * One staged object, where it is written, what the next commit does to
 * it, and the transaction it was staged inside, or `null` outside any:
 * the transaction owns what its work staged, so a rollback drops the
 * entry, and a COMMIT that no commit inside took it for drops it too.
 */
export type StagedEntry = {
    readonly stagedObject: object;
    readonly binding: PersistenceBinding;
    readonly operation: StagedOperation;
    readonly transactionSession: TransactionSession | null;
};
