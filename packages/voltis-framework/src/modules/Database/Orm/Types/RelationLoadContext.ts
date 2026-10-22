import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { TrackedRead } from "@voltis/modules/Database/Orm/UnitOfWork/TrackedRead";

/**
 * The repository a relation load runs for: its name, for the refusals
 * its relation declarations get; the read that asked for the load,
 * which the related rows are tracked through and which refuses once the
 * request's scope has ended; and the connection each related table is
 * read on, on the side the repository reads from.
 */
export type RelationLoadContext = {
    readonly repositoryName: string;
    readonly read: TrackedRead;
    readonly connectionFor: (table: AnyTable) => DatabaseConnection;
};
