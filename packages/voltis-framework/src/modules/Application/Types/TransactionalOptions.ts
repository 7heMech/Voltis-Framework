/**
 * What `transactional()` takes — declared by the Database module, which
 * runs the transaction, and re-exported here for the application layer
 * that calls it, since the Database module cannot import this one.
 */
export type { TransactionalOptions } from "@voltis/modules/Database/Orm/Types/TransactionalOptions";
