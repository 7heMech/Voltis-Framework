import { ConsoleError } from "#voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when a prompt with no fallback value is reached while
 * interactivity is disabled (`--no-interaction`, `--quiet`, a non-TTY
 * stream, or `console.interactive = false`).
 *
 * Failing loud here is deliberate: a CI pipeline or piped invocation
 * must never hang waiting on stdin. The message names what was being
 * asked for so the operator knows which argument or option to pass
 * explicitly.
 */
export class NonInteractivePromptError extends ConsoleError
{
    public static override readonly displayName: string = "NonInteractivePromptError";

    public override readonly code = "non-interactive-prompt" as const;

    public constructor(promptSubject: string, options?: { cause?: unknown })
    {
        super(
            `Cannot prompt for '${promptSubject}' while running non-interactively. ` +
            `Provide the value explicitly, or remove --no-interaction / run in a TTY.`,
            options
        );
        this.name = "NonInteractivePromptError";
    }
}
