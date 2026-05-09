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
 *  - Userland service providers that try to register them get a clear
 *    runtime error explaining what's needed.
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
        throw new Error("UniqueRule is not yet implemented; awaiting the Database module.");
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
        throw new Error("ExistsRule is not yet implemented; awaiting the Database module.");
    }
}
