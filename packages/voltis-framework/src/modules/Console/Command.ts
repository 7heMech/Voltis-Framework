import type { CommandContext } from "@voltis/modules/Console/CommandContext";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import type { ConsoleExceptionHandlerConstructor } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandlerMapping";
import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import type { TrappableSignal } from "@voltis/modules/Console/Types/TrappableSignal";
import type { CommandValidationClass } from "@voltis/modules/Console/Validation/CommandValidation";

/**
 * The abstract base every console command extends — userland reaches
 * it through the app-level `shared/Interface/Commands/ConsoleCommand`
 * extension point rather than directly.
 *
 * A command declares its CLI surface as statics and implements
 * `handle()`:
 *
 * ```ts
 * export class SendEmailsCommand extends ConsoleCommand
 * {
 *     public static readonly signature = defineSignature("email:send")
 *         .argument("user", { description: "The user id" })
 *         .option("queue", { shortcut: "Q" });
 *
 *     public static readonly description = "Send queued emails to a user.";
 *
 *     public async handle(input: Input<typeof SendEmailsCommand.signature>): Promise<number>
 *     {
 *         // ...
 *         return this.succeed("Sent.");
 *     }
 * }
 * ```
 *
 * `handle()` may return an exit code, return nothing (success), or
 * throw — an uncaught error routes through the console exception
 * handler chain. Both the constructor and `handle()` resolve
 * dependencies through the container; `Input`, `CommandContext`, and
 * `ConsoleIo` parameters are framework-provided by declared type.
 */
export abstract class Command
{
    public static readonly displayName: string = "Command";

    public static readonly SUCCESS: number = ExitCode.Success;
    public static readonly FAILURE: number = ExitCode.Failure;
    public static readonly INVALID: number = ExitCode.Invalid;

    /**
     * Opt-in auto-prompt for missing required arguments (interactive
     * runs only; `--no-interaction` and non-TTY always disable it).
     * Off by default — explicit over implicit.
     */
    public static readonly promptForMissingInput: boolean = false;

    /**
     * Optional per-field question text for auto-prompt, keyed by
     * argument name. Falls back to the argument's declared description.
     */
    public static readonly promptText: Readonly<Record<string, string>> = {};

    /**
     * Optional per-command exception handler — gets first chance at an
     * exception thrown from this command before the global console
     * handlers and the framework default run. Inherited by subclasses
     * via static inheritance, mirroring `ControllerExceptionHandler`.
     */
    public static readonly exceptionHandler: ConsoleExceptionHandlerConstructor | null = null;

    /**
     * Optional declared validation: when set, the parsed input is
     * validated through this class BEFORE `handle()` runs — declared
     * means enforced. An explicit `input.validate(...)` of the same
     * class inside the handler reuses the run (memoised), so declaring
     * it costs nothing extra. Auto-prompt answers also validate
     * inline against this class's rules when both features are used.
     */
    public static readonly validation: CommandValidationClass | null = null;

    /**
     * Whether the kernel opens a request scope (and its per-invocation
     * store) around this command — on by default: one command
     * invocation is the console channel's "request". Declare `false`
     * for commands whose `handle()` deliberately never settles
     * (long-running hosts like `serve`): a scope opened around a
     * never-returning handler would stay active — its store never
     * disposed — for the entire process, making every ambient read
     * report an invocation that never ends. A frameless command runs
     * with no per-invocation store, and request-scoped reads inside it
     * fail loud with `NoActiveRequestScopeError`, exactly as on the
     * bootless tier.
     */
    public static readonly runsInRequestScope: boolean = true;

    // Assigned by ConsoleCommandInvoker immediately after construction,
    // before validation or handle() — always set by the time any
    // userland code on this class runs.
    protected io!: ConsoleIo;
    protected context!: CommandContext;

    public abstract handle(...handleArguments: readonly unknown[]): Promise<number | void> | number | void;

    /**
     * Unwinds the command with a message and exit code (default 1).
     * Rendered as a plain error line — a deliberate `fail()` is an
     * outcome, not a crash, so no stack trace is printed.
     */
    protected fail(message?: string, exitCode: number = ExitCode.Failure): never
    {
        throw new CommandFailedError(message ?? "Command failed.", exitCode);
    }

    protected succeed(message?: string): number
    {
        if (message !== undefined)
        {
            this.io.success(message);
        }

        return ExitCode.Success;
    }

    /**
     * Traps OS signals for the duration of this invocation — the
     * kernel removes every trapped listener once `handle()` settles,
     * so traps never leak into subsequent invocations.
     */
    protected trap(
        signals: TrappableSignal | readonly TrappableSignal[],
        handler: (signal: TrappableSignal) => void
    ): void
    {
        this.context.signalTrapRegistry.trap(signals, handler);
    }
}
