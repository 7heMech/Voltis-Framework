import type { KeyFinderOperation } from "@voltis/modules/Database/Orm/Types/KeyFinderOperation";

/**
 * A repository read that tracks what it loads, named as the caller
 * wrote it: a key finder, `all()`, a repository query's finishing
 * call, or `load()`, which reads relations onto rows already read.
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
    | "load()";
