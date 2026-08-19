import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * One result row as the driver returns it: column name → the honest
 * value domain. Every query surface defaults its `Row` generic to this
 * shape; supplying a generic (`select<UserRow>(...)`) narrows the lens
 * without adding runtime validation.
 *
 * Userland row types written as type aliases (`type UserRow = { id: number; ... }`)
 * satisfy `Row extends DatabaseRow` structurally. Types declared with
 * `interface` do not — TypeScript grants implicit index signatures to
 * aliases only — which is why the documented style is a type alias.
 */
export type DatabaseRow = Record<string, DatabaseValue>;
