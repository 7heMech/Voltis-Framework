/**
 * What `styles()` takes: CSS property names in camelCase, each with its
 * value. `null`, `undefined` and `false` leave a declaration out, so one
 * can be written only some of the time.
 */
export type StyleMap = Readonly<Record<string, string | number | null | undefined | false>>;
