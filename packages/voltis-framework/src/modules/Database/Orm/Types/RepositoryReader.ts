import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * How a repository hands out what one read finds, prepared before the
 * read sends any SQL, so a load it cannot run is refused first:
 *
 * - `hydrate` turns the rows read into what the repository hands out,
 *   tracked by the calling request's unit of work when one is live,
 *   with the reader's relations loaded onto them;
 * - `complete` loads those relations onto objects the request already
 *   holds;
 * - `withRelations` gives a reader that also loads the relations
 *   handed to it, or is `null` where the repository loads none.
 *
 * `operation` names the read for the refusal a call after the request
 * ended gets.
 */
export type RepositoryReader<EntityType extends object> = {
    readonly hydrate: (rows: readonly DatabaseRow[], operation: RepositoryReadOperation) => Promise<readonly EntityType[]>;
    readonly complete: (objects: readonly EntityType[], operation: RepositoryReadOperation) => Promise<readonly EntityType[]>;
    readonly withRelations: ((handles: readonly unknown[]) => RepositoryReader<object>) | null;
};
