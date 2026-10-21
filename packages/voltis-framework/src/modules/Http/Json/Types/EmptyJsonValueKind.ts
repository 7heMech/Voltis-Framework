/**
 * What `response.json()` was given when `JSON.stringify` writes nothing
 * for it: `undefined`, a function or a symbol, or a value whose
 * `toJSON()` returned one of them.
 */
export type EmptyJsonValueKind = "undefined" | "function" | "symbol" | "to-json-result";
