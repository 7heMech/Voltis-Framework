import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { LogMessageSanitiser } from "@voltis/modules/Logging/LogMessageSanitiser";

/**
 * Writes one line to stderr, for a failure that cannot be logged: the
 * logger is what failed, it is closing, or no transport wrote the record.
 *
 * The line is escaped as a log line is, so text from outside the process
 * inside an error's message cannot add a line of its own or drive the
 * terminal that shows it.
 */
export class LastResortErrorWriter
{
    public static readonly displayName: string = "LastResortErrorWriter";

    /** Writes `summary`, then the name and message of what was thrown, as one line. */
    public static write(summary: string, thrown: unknown): void
    {
        LastResortErrorWriter.writeLine(`${summary}: ${ThrownValueDescriber.textOf(thrown)}`);
    }

    /** Writes `text` as one line. */
    public static writeLine(text: string): void
    {
        process.stderr.write(`${LogMessageSanitiser.sanitise(text)}\n`);
    }
}
