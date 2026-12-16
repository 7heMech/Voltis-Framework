import type { ConfirmOptions } from "#voltis/modules/Console/Prompts/ConsolePrompter";
import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import type { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";

/**
 * A console that answers `confirm()` from a script, for a command test
 * that drives an interactive prompt. A real console prompts only when both
 * stdin and stdout are terminals, which a test's are not, so this one
 * reports itself interactive and hands back the next scripted answer,
 * recording each question asked. Everything it writes goes to the
 * captured streams it is given.
 */
export class ScriptedConsoleIo extends ConsoleIo
{
    public static override readonly displayName: string = "ScriptedConsoleIo";

    /** Every question `confirm()` was asked, in order. */
    public readonly confirmQuestions: string[] = [];

    private readonly remainingConfirmAnswers: boolean[];

    public constructor(capturedStreams: CapturedConsoleStreams, confirmAnswers: readonly boolean[])
    {
        super({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, capturedStreams.streams);
        this.remainingConfirmAnswers = [...confirmAnswers];
    }

    public override get interactive(): boolean
    {
        return true;
    }

    public override async confirm(question: string, _options?: ConfirmOptions): Promise<boolean>
    {
        this.confirmQuestions.push(question);

        const answer = this.remainingConfirmAnswers.shift();

        if (answer === undefined)
        {
            throw new Error(`The scripted console has no answer left for the question: ${question}`);
        }

        return answer;
    }
}
