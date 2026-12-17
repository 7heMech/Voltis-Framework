/**
 * One row inside a box: its text as measured, and as written, with the
 * styling applied after measurement.
 */
export type BoxRow = {
    readonly plain: string;
    readonly styled: string;
};
