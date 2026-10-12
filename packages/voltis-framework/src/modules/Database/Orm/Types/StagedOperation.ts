/**
 * What the next commit does to a staged object: `save` writes it — an
 * INSERT when it is new, an UPDATE of its changed columns when it is
 * tracked — and `remove` deletes it.
 */
export type StagedOperation = "save" | "remove";
