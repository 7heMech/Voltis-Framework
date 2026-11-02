/**
 * Refuses, at compile time, a key beside `createdAt` and `updatedAt` in
 * the object form of `table()`'s `timestamps` option — a `deletedAt`
 * named there, say, which the option would never stamp — by typing each
 * extra key `never`. `true` and a left-out option pass unchanged; the
 * declaration refuses the same keys at runtime, for a value no type
 * checked.
 */
export type OnlyTimestampKeys<TimestampsSetting> = TimestampsSetting extends object
    ? { readonly [ExtraKey in Exclude<keyof TimestampsSetting, "createdAt" | "updatedAt">]: never }
    : unknown;
