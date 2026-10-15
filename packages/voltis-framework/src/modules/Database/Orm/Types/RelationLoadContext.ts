import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";

/**
 * The repository a relation load runs for: its name, for the refusals
 * its relation declarations get; the read that asked for the load, for
 * the refusal a call after the request ended gets; and the connection
 * each related table is read on, on the side the repository reads from.
 */
export type RelationLoadContext = {
    readonly repositoryName: string;
    readonly operation: RepositoryReadOperation;
    readonly connectionFor: (table: AnyTable) => DatabaseConnection;
};
