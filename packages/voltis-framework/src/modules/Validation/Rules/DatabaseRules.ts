import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";

/**
 * Stub rule classes for DB-backed validation. Real implementations are
 * deferred until the Database module ships — at that point each rule
 * will constructor-inject a `DatabaseConnection` and execute a real
 * existence query.
 *
 * The stubs are present today so that:
 *  - The chain-time API (`v.string().rule('unique', { ... })`) is stable
 *    once the Database module lands; only the rule body changes.
 *  - Userland that wires one of these rules into a schema sees the
 *    field marked invalid with an explanatory message, rather than
 *    the validation pipeline crashing under an unhandled rejection.
 *
 * The stubs return a failure string per the `ValidationRule` contract
 * — rules never throw on validation failure. The deferred message is
 * intentionally explicit so the cause is obvious in any 422 response
 * that surfaces it.
 *
 * TODO(VOLT-261): Implement DB validation rules once the Database
 * module lands. Each rule constructor-injects a `DatabaseConnection`,
 * captures its chain-time parameters in `configure()`, and runs a
 * real existence query inside an async `validate()`. The async
 * pipeline already supports this (rules may return a `Promise<RuleResult>`)
 * — only the rule bodies need filling in. Likely additions beyond
 * `unique` / `exists`: `differentFrom` (column value must not equal
 * another row's), `existsScoped` (existence within a tenant / soft-
 * deleted filter), `belongsTo` (foreign-key resolves and is owned by
 * the current user), and a `dbEnum` shape for runtime-loaded
 * enumeration tables.
 */

export class UniqueRule implements ValidationRule<string>
{
    public readonly name: string = "unique";

    public configure(_parameters: Record<string, unknown>): void
    {
        // Parameters captured at chain time will be retained here once the
        // Database module is wired in.
    }

    public validate(): RuleResult
    {
        return "Database-backed validation is not yet available — awaiting the Database module.";
    }
}

export class ExistsRule implements ValidationRule<string>
{
    public readonly name: string = "exists";

    public configure(_parameters: Record<string, unknown>): void
    {
    }

    public validate(): RuleResult
    {
        return "Database-backed validation is not yet available — awaiting the Database module.";
    }
}
