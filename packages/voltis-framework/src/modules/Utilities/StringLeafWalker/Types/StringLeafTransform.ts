/**
 * What `StringLeafWalker.walk()` calls for every string it reaches. It
 * is given the string, its key, the name of the object property the
 * string sits under, or `null` when it sits under none, and its path,
 * the names of the properties from the root down to it, the last of
 * which is its key. What it returns takes the string's place.
 *
 * The path is the walker's own array, which changes as the walk moves
 * on: read it during the call, and copy it (`[...path]`) to keep it.
 */
export type StringLeafTransform = (leaf: string, key: string | null, path: readonly string[]) => unknown;
