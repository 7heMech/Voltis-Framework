import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { StagedOperation } from "@voltis/modules/Database/Orm/Types/StagedOperation";

/** One staged object, where it is written, and what the next commit does to it. */
export type StagedEntry = {
    readonly stagedObject: object;
    readonly binding: PersistenceBinding;
    readonly operation: StagedOperation;
};
