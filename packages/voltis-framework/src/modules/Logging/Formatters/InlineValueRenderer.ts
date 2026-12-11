import type { NormalisedLogRecord, NormalisedLogValue } from "#voltis/modules/Logging/Formatters/LogValueNormaliser";
import { LogMessageSanitiser } from "#voltis/modules/Logging/LogMessageSanitiser";

/**
 * Writes normalised values on one line, as the pretty formatter shows a
 * record's context and extra and an error's log details:
 * `label={ key=value, … }`, each key escaped as text and each value as
 * JSON, so a string is quoted and every value is escaped with
 * `LogMessageSanitiser`.
 */
export class InlineValueRenderer
{
    public static readonly displayName: string = "InlineValueRenderer";

    public static renderRecord(label: string, record: NormalisedLogRecord): string
    {
        const renderedEntries = Object.entries(record).map(InlineValueRenderer.renderEntry);

        return `${label}={ ${renderedEntries.join(", ")} }`;
    }

    public static renderValue(value: NormalisedLogValue): string
    {
        if (value === null || typeof value === "number" || typeof value === "boolean")
        {
            return String(value);
        }

        return LogMessageSanitiser.sanitiseJson(JSON.stringify(value));
    }

    private static renderEntry([key, value]: readonly [string, NormalisedLogValue]): string
    {
        return `${LogMessageSanitiser.sanitise(key)}=${InlineValueRenderer.renderValue(value)}`;
    }
}
