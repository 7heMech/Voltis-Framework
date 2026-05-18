/**
 * A branded `string` carrying the contract "this value is a recognised
 * IANA time zone name" (e.g. `'Europe/London'`, `'America/New_York'`,
 * `'UTC'`).
 *
 * The brand is structural — any `string` can be assigned to
 * `IanaTimeZone` at a type-check boundary using `as IanaTimeZone`, but
 * runtime validation lives at the API surface (the LuxonAdapter
 * verifies the zone is known and throws `InvalidZoneError` otherwise).
 *
 * Userland never constructs an `IanaTimeZone` directly — it always
 * comes from `config('app.timezone')`, a string literal in user code,
 * or a previously-validated value. The brand exists so passing
 * arbitrary unchecked strings to a `zone?` parameter is at least a
 * type error in TypeScript-strict callers.
 */
declare const IanaTimeZoneBrand: unique symbol;

export type IanaTimeZone = string & { readonly [IanaTimeZoneBrand]: "IanaTimeZone" };
