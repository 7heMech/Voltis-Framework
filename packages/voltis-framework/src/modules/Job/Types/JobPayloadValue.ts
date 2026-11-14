/**
 * A job's payload once encoded: plain JSON data, which every queue driver
 * can carry. A temporal value travels as a tagged object.
 */
export type JobPayloadValue =
    | null
    | boolean
    | number
    | string
    | readonly JobPayloadValue[]
    | { readonly [key: string]: JobPayloadValue };
