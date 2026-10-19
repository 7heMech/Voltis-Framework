import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";

/**
 * A call that needs the unit of work, named as the caller wrote it —
 * what a `UnitOfWorkUnavailableError` reports it refused: one of the
 * unit of work's own verbs, a repository call that reads what it
 * recorded for an object, or a repository read that tracks what it
 * loads.
 */
export type UnitOfWorkOperation =
    | "stage()"
    | "remove()"
    | "hardDelete()"
    | "restore()"
    | "unstage()"
    | "afterCommit()"
    | "commit()"
    | "discard()"
    | "clear()"
    | "transactional()"
    | "versionOf()"
    | "expectVersion()"
    | RepositoryReadOperation;
