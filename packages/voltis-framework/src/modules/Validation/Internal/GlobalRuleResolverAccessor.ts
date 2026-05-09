import type { NamedRuleResolver } from "@voltis/modules/Validation/FieldValidator";

/**
 * Internal accessor for the framework-singleton named-rule resolver.
 *
 * Mirrors the `GlobalLoggerAccessor` pattern used by the Logging
 * module: the framework module sets the resolver during `register()`
 * (after the `ServiceContainer` is available), and `RequestValidation`
 * reads it whenever `request.validate(...)` runs without an explicit
 * resolver supplied.
 *
 * Tests and ad-hoc validation outside the framework's DI context can
 * pass `null` and the schema will simply throw if any `.rule(...)`
 * chain entry is encountered — schemas that don't use named rules
 * never touch this code path.
 */

let globalNamedRuleResolver: NamedRuleResolver | null = null;

export function setGlobalNamedRuleResolver(resolver: NamedRuleResolver): void
{
    globalNamedRuleResolver = resolver;
}

export function getGlobalNamedRuleResolver(): NamedRuleResolver | null
{
    return globalNamedRuleResolver;
}
