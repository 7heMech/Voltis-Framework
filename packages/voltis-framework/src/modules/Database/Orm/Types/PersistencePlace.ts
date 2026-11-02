import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";

/**
 * Where the unit of work writes an object, and as what: its table, and
 * its mapping there — a row, or an aggregate repository's entity. Two
 * bindings name the same place when both are the same, and an object
 * is written, and handed back, only at the place it belongs to.
 */
export type PersistencePlace = Pick<PersistenceBinding, "mapping" | "table">;
