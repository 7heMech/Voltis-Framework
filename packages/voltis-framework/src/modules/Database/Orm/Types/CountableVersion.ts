/**
 * A version as a repository's commits count it: a number, a bigint, or
 * the decimal digits an `int8` arrives as. `VersionCounter.isVersion()`
 * is what narrows a value to it.
 */
export type CountableVersion = number | bigint | string;
