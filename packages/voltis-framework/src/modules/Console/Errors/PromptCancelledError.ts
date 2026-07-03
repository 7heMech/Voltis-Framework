import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when the user cancels an interactive prompt (Ctrl+C / Escape
 * mid-question). Every prompt funnels cancellation through this single
 * error, so a cancelled prompt can never surface as an unhandled
 * rejection or a leaked library sentinel value.
 *
 * The kernel maps this to a quiet "Cancelled." line and exits with
 * code 130 (128 + SIGINT, the POSIX convention for interrupt) rather
 * than routing it through exception reporting — a cancelled prompt is
 * a user decision, not an error.
 */
export class PromptCancelledError extends ConsoleError
{
    public static override readonly displayName: string = "PromptCancelledError";

    public override readonly code = "prompt-cancelled" as const;

    public readonly exitCode: number = 130;

    public constructor()
    {
        super("Prompt cancelled by user.");
        this.name = "PromptCancelledError";
    }
}
