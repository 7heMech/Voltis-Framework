/**
 * Why a value cannot travel in a job's payload, or in an event queued for
 * a listener. Each is something a queue could not store, or would
 * silently change on the way back:
 *
 * - `undefined`, `not-finite`, `bigint`, `date`, `collection`, `function`,
 *   `symbol`, `class-instance`: JSON has no faithful form for them.
 * - `request-owned`: an object the ORM handed out, which belongs to the
 *   request that read it.
 * - `cycle`, `too-deep`: the value has no finite or storable form.
 * - `sparse-array`, `array-property`, `symbol-key`, `accessor`: JSON would
 *   quietly change or drop them, or running a getter would be needed to
 *   read them.
 * - `lone-surrogate`, `nul`: `jsonb` refuses these, in a value or a key.
 * - `dangerous-key`: an own `__proto__` key or a `constructor.prototype`
 *   shape, which reading it back would strip.
 * - `reserved-key`: a key the codec uses to tag temporal values.
 * - `unknown-tag`, `malformed-temporal`: on the way back, a stored value
 *   this code cannot decode.
 * - `malformed-event`: on the way back, a queued listener's stored event
 *   that is not in the form the queue stores one in.
 */
export type JobPayloadRefusalReason =
    | "undefined"
    | "not-finite"
    | "bigint"
    | "date"
    | "collection"
    | "function"
    | "symbol"
    | "class-instance"
    | "request-owned"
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
    | "unknown-tag"
    | "malformed-temporal"
    | "malformed-event";
