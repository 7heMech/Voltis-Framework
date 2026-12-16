/**
 * One container `StringLeafWalker` is part-way through: the array or
 * the object, the property names it is walking (`null` for an array,
 * whose positions are walked), how far through them it is, and whether
 * entering it added a name to the path, which leaving it takes off.
 */
export type StringLeafWalkFrame = {
    readonly container: unknown[] | Record<string, unknown>;
    readonly propertyNames: readonly string[] | null;
    nextPosition: number;
    readonly addedPathName: boolean;
};
