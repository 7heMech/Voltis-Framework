/**
 * Where a value refers back to itself: the property that closes the
 * cycle, and the enclosing value it refers to, as rendered JSONPaths.
 */
export type JsonCycle = {
    readonly path: string;
    readonly referencedPath: string;
};
