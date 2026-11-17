/**
 * Why `PlainDataCodec` refused a value. Each is something a JSON store
 * could not hold, or would silently change on the way back:
 *
 * - `undefined`, `not-finite`, `bigint`, `date`, `collection`, `function`,
 *   `symbol`, `class-instance`: JSON has no faithful form for them.
 * - `cycle`, `too-deep`: the value has no finite or storable form.
 * - `sparse-array`, `array-property`, `symbol-key`, `accessor`: JSON would
 *   quietly change or drop them, or running a getter would be needed to
 *   read them.
 * - `lone-surrogate`, `nul`: a `jsonb` document refuses these, in a value
 *   or a key.
 * - `dangerous-key`: an own `__proto__` key or a `constructor.prototype`
 *   shape, which reading the data back would strip.
 * - `reserved-key`: the key the codec uses to tag values.
 * - `extension`: an extension refused the object, and the error carries
 *   the extension's own reason.
 * - `unknown-tag`, `malformed-tagged-value`: on the way back, a tagged
 *   value no extension given can rebuild.
 */
export type PlainDataRefusalReason =
    | "undefined"
    | "not-finite"
    | "bigint"
    | "date"
    | "collection"
    | "function"
    | "symbol"
    | "class-instance"
    | "cycle"
    | "too-deep"
    | "sparse-array"
    | "array-property"
    | "symbol-key"
    | "accessor"
    | "lone-surrogate"
    | "nul"
    | "dangerous-key"
    | "reserved-key"
    | "extension"
    | "unknown-tag"
    | "malformed-tagged-value";
