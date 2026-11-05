/**
 * What `commit()` takes — declared by the Database module, which runs
 * the commit, and re-exported here for the application layer that
 * calls it, since the Database module cannot import this one.
 */
export type { CommitOptions } from "@voltis/modules/Database/Orm/Types/CommitOptions";
