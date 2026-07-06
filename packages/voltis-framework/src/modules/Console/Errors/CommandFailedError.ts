import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";
import { InvalidExitCodeError } from "@voltis/modules/Console/Errors/InvalidExitCodeError";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

/**
 * Thrown by `Command.fail(...)` to unwind a command with a message and
 * a chosen exit code. The default console exception handler renders
 * the message to stderr and exits with `exitCode` — no stack trace,
 * because a deliberate `fail()` is an outcome, not a crash.
 */
export class CommandFailedError extends ConsoleError
{
    public static override readonly displayName: string = "CommandFailedError";

    public override readonly code = "command-failed" as const;

    public readonly exitCode: number;

    public constructor(message: string, exitCode: number = ExitCode.Failure, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "CommandFailedError";

        // Same POSIX single-byte contract the invoker enforces on
        // handle() results — fail('...', 256) must not truncate to 0.
        if (Number.isInteger(exitCode) === false || exitCode < 0 || exitCode > 255)
        {
            throw new InvalidExitCodeError(
                `A CommandFailedError exit code must be an integer from 0 to 255 — received ${exitCode}.`
            );
        }

        this.exitCode = exitCode;
    }
}
