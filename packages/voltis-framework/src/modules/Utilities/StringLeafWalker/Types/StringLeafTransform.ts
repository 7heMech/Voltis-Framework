/**
 * What `StringLeafWalker.walk()` calls for every string it reaches. It
 * is given the string and its key, the name of the object property the
 * string sits under, or `null` when it sits under none. What it returns
 * takes the string's place.
 */
export type StringLeafTransform = (leaf: string, key: string | null) => unknown;
