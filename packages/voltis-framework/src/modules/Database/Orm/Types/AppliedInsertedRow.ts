import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";

/**
 * What bringing an inserted object up to date with its stored row
 * produced: the undo that puts the object back as it was, for a
 * rollback that undoes the INSERT, and the object's write shape as the
 * database now stores it, which becomes its snapshot.
 */
export type AppliedInsertedRow = {
    readonly undo: () => void;
    readonly storedWriteShape: WriteShape;
};
