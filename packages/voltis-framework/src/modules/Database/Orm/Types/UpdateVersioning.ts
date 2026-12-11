import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

/**
 * How an UPDATE moves a versioned row's version column: it sets it to
 * one more than it holds, and — when checked — requires the version the
 * object was loaded with in its `WHERE`, so a row saved by someone else
 * since affects nothing. A save or a restore is checked; a retirement is
 * not, since a removal takes whatever is there. `nextVersion` is what
 * the object records once the UPDATE stands: one more than it loaded,
 * which is the row's version exactly after a checked UPDATE, and at
 * most the row's version after an unchecked one, so a later checked
 * save never overwrites a change it did not see.
 */
export type UpdateVersioning = {
    readonly columnPropertyName: string;
    readonly loadedVersion: DatabaseValue;
    readonly nextVersion: DatabaseValue;
    readonly isChecked: boolean;
};
