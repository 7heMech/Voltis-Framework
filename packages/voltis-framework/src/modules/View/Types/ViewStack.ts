/**
 * One stack of a page render, as `ViewStacks` keeps it.
 */
export type ViewStack = {
    /** The part of the page's output reserved for the stack, or `null` while no view has placed it. */
    outputPartIndex: number | null;

    /** The view that first pushed to the stack, for the error when it is never placed, or `null` before any push. */
    firstPushedBy: string | null;

    /** The rendered pieces pushed to the stack, in order, each once. */
    readonly pieces: string[];

    /** Every piece in `pieces`, for leaving out one pushed again. */
    readonly seenPieces: Set<string>;
};
