/**
 * What `attributes()` takes: attribute names and the value of each. Text
 * and numbers are written as the attribute's value; `true` writes the
 * attribute with no value; `false`, `null` and `undefined` leave it out.
 */
export type AttributeMap = Readonly<Record<string, string | number | bigint | boolean | null | undefined>>;
