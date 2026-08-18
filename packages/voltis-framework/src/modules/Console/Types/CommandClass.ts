import type { Command } from "@voltis/modules/Console/Command";
import type { ConsoleExceptionHandlerConstructor } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandlerMapping";
import type { AnyCommandSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import type { CommandValidationClass } from "@voltis/modules/Console/Validation/CommandValidation";

/**
 * The constructor-with-statics shape of a concrete command class as
 * the kernel consumes it: constructible (via the container for
 * userland commands, explicit factories for framework ones) and
 * carrying the declarative statics — `signature` is the one required
 * marker; everything else falls back to the `Command` base defaults.
 *
 * The `any[]` constructor spread mirrors the container's
 * `ServiceConstructor` token convention: commands are constructed by
 * the container (or a registry factory), never with literal arguments,
 * so the parameter list is a token-identity concern, not a call-site
 * contract.
 */
export type CommandClass = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    new (...constructorArguments: any[]): Command;
    readonly signature: AnyCommandSignature;
    readonly description?: string;
    readonly promptForMissingInput?: boolean;
    readonly promptText?: Readonly<Record<string, string>>;
    readonly exceptionHandler?: ConsoleExceptionHandlerConstructor | null;
    readonly validation?: CommandValidationClass | null;
    readonly runsInRequestScope?: boolean;
};
