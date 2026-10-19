/**
 * What the next commit does to a staged object: `save` writes it — an
 * INSERT when it is new, an UPDATE of its changed columns when it is
 * tracked; `remove` deletes it, or retires it on a table with the
 * `softDeletes` option; `hard-delete` deletes it on any table, one
 * with that option included; and
 * `restore` saves it with its retirement cleared.
 */
export type StagedOperation = "save" | "remove" | "hard-delete" | "restore";
