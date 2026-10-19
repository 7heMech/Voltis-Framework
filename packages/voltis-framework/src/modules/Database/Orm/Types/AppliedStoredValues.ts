import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";

/**
 * What bringing an object up to date with what its write stored
 * produced — the row its INSERT returned, or the values a commit wrote
 * itself into its UPDATE: the undo that puts the object back as it was,
 * for a rollback that undoes the write, and the object's write shape as
 * the database now stores it, which becomes its snapshot.
 */
export type AppliedStoredValues = {
    readonly undo: () => void;
    readonly storedWriteShape: WriteShape;
};
