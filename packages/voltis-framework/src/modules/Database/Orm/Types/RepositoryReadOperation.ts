import type { KeyFinderOperation } from "#voltis/modules/Database/Orm/Types/KeyFinderOperation";
import type { UpsertOperation } from "#voltis/modules/Database/Types/UpsertOperation";

/**
 * A repository read that tracks what it loads, named as the caller
 * wrote it: a key finder, `all()`, a repository query's finishing
 * call, `load()`, which reads relations onto rows already read, or an
 * upsert, which tracks the row it stored.
 */
export type RepositoryReadOperation =
    | KeyFinderOperation
    | "all()"
    | "get()"
    | "first()"
    | "firstOrFail()"
    | "paginate()"
    | "paginateByOffset()"
    | "chunk()"
    | "load()"
    | UpsertOperation;
