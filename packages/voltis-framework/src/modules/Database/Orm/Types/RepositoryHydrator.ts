import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * Turns the rows a repository read into what it hands out — tracked
 * by the calling request's unit of work when one is live — naming the
 * read for the refusal a call after the request ended gets.
 */
export type RepositoryHydrator<EntityType extends object> = (
    rows: readonly DatabaseRow[],
    operation: RepositoryReadOperation
) => Promise<readonly EntityType[]>;
