import { ArgvSchemaCoercer } from "@voltis/modules/Console/Validation/ArgvSchemaCoercer";
import type { InferValidation } from "@voltis/modules/Validation/Types/InferSchema";
import { ValidationDefinition } from "@voltis/modules/Validation/ValidationDefinition";

/**
 * Constructor reference for a `CommandValidation` subclass, declared on
 * a command via `static validation = SendEmailsValidation`.
 */
export type CommandValidationClass = new () => CommandValidation;

/**
 * Abstract base class for command input validation — the console
 * sibling of `RequestValidation`, sharing the exact contract through
 * their common `ValidationDefinition` base: declare `schema()`,
 * optionally override `messages()` / `attributes()` / `prepare()`.
 * One engine, one message convention, one place to add custom rules.
 *
 * ```ts
 * export class SendEmailsValidation extends CommandValidation
 * {
 *     public override schema()
 *     {
 *         return v.schema({
 *             user:    v.string().required().uuid(),
 *             queue:   v.enum(['default', 'priority'] as const).default('default'),
 *             retries: v.number().optional().min(0).max(10),
 *         });
 *     }
 * }
 * ```
 *
 * Consumed as `const data = await input.validate(SendEmailsValidation)`
 * inside `handle()` — same verb, same "pass the class, get back typed
 * and validated data" shape as `context.request.validate(...)` on the
 * HTTP side. A failure throws the channel-agnostic
 * `ValidationException`, which the console renders as styled per-field
 * errors with exit code 2.
 */
export abstract class CommandValidation extends ValidationDefinition
{
    /**
     * The console entry point: coerces the flat parsed-argv record per
     * top-level schema field (argv values are wire-level strings), then
     * delegates to the shared `validateAgainst()` pipeline.
     */
    public async validateParsedInput(
        parsedValues: Readonly<Record<string, unknown>>
    ): Promise<InferValidation<this>>
    {
        const coercedValues = ArgvSchemaCoercer.coerce(parsedValues, this.resolveSchema());

        return this.validateAgainst(coercedValues);
    }
}
