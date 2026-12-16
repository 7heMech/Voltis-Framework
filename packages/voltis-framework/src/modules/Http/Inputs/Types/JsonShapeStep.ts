/** An array or an object `JsonBodyShapeGuard` has still to look inside, with how many containers enclose it, itself included. */
export type JsonShapeStep = {
    readonly container: unknown[] | Record<string, unknown>;
    readonly depth: number;
};
