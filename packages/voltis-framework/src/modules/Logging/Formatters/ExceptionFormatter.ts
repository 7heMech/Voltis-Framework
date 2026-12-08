import { InlineValueRenderer } from "@voltis/modules/Logging/Formatters/InlineValueRenderer";
import { LogValueNormaliser } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import type { SerialisedException } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import { LogMessageSanitiser } from "@voltis/modules/Logging/LogMessageSanitiser";

/**
 * Turns an `Error` into either a plain object (for JSON output) or a
 * multi-line string (for pretty terminal output): its name, its message,
 * its log details (see `ErrorLogDetails`), its stack frames, its `cause`
 * chain and the errors an `AggregateError` gathers. The object comes from
 * {@link LogValueNormaliser}, which also writes each log detail's value,
 * so an error reads the same wherever it is logged; a value that is not an
 * `Error` is written as a `NonErrorThrown` whose message is its text.
 *
 * Rendering deliberately avoids `chalk` here because this class is shared
 * between the pretty and JSON paths; the {@link PrettyFormatter} adds ANSI
 * colour around the multi-line string returned by `toMultilineString`.
 *
 * The two outputs are escaped differently. `toMultilineString` escapes each
 * name, message, log detail and stack frame with
 * {@link LogMessageSanitiser} as it writes them, so an error message
 * holding a line break or an ANSI escape cannot forge a line or drive the
 * terminal. `toSerialisableObject` keeps every string as it is, and the
 * JSON formatter escapes the whole serialised line.
 */
export class ExceptionFormatter
{
    public toSerialisableObject(error: unknown): SerialisedException
    {
        return LogValueNormaliser.normaliseThrown(error);
    }

    /**
     * The error as lines of text: its header (`Name: message`) at the
     * left, then its log details and stack frames at `indent`. A cause and
     * each gathered error follow under a label, their own header indented
     * a step further and their lines a step beyond that, so every nested
     * error reads as part of the one around it.
     */
    public toMultilineString(error: unknown, indent: string = "  "): string
    {
        return this.renderSerialised(LogValueNormaliser.normaliseThrown(error), "", indent);
    }

    /**
     * An error the logger has already written, as the same lines of text
     * `toMultilineString` gives a thrown one. The pretty formatter calls
     * it for each error at the top of a written record's context.
     */
    public writtenErrorToMultilineString(serialised: SerialisedException, indent: string = "  "): string
    {
        return this.renderSerialised(serialised, "", indent);
    }

    private renderSerialised(serialised: SerialisedException, headerIndent: string, bodyIndent: string): string
    {
        const name = LogMessageSanitiser.sanitise(serialised.name);
        const message = LogMessageSanitiser.sanitise(serialised.message);
        const renderedSections: string[] = [`${headerIndent}${name}: ${message}`];
        const nestedHeaderIndent = `${bodyIndent}  `;
        const nestedBodyIndent = `${bodyIndent}    `;

        if (serialised.properties !== undefined)
        {
            renderedSections.push(`${bodyIndent}${InlineValueRenderer.renderRecord("properties", serialised.properties)}`);
        }

        for (const stackFrame of serialised.stack)
        {
            renderedSections.push(`${bodyIndent}at ${LogMessageSanitiser.sanitise(stackFrame)}`);
        }

        if (serialised.cause !== undefined)
        {
            renderedSections.push(`${bodyIndent}Caused by:`);
            renderedSections.push(this.renderSerialised(serialised.cause, nestedHeaderIndent, nestedBodyIndent));
        }

        if (serialised.errors !== undefined)
        {
            renderedSections.push(`${bodyIndent}Gathered errors:`);

            for (const gatheredError of serialised.errors)
            {
                renderedSections.push(this.renderSerialised(gatheredError, nestedHeaderIndent, nestedBodyIndent));
            }
        }

        return renderedSections.join("\n");
    }
}
