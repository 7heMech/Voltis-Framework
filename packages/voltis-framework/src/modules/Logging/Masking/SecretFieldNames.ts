import { LoggerError } from "#voltis/modules/Logging/Errors/LoggerError";

/**
 * The field names whose values a log hides, as `logging.masking.fields`
 * declares them, in two lists:
 *
 * - `named`: a field is secret when its name is one of these;
 * - `containing`: a field is secret when its name contains one of these
 *   words, which is the stricter rule (`password` here also hides
 *   `newPassword` and `passwordHint`).
 *
 * Names are compared without regard to case, and with every `_` and `-`
 * left out, so one entry `api_key` also names `apiKey` and `API-KEY`.
 *
 * An entry that is not text, or that holds nothing once `_` and `-` are
 * left out, is refused with a `LoggerError` as the list is read: an empty
 * word is contained in every name, so it would hide every field.
 */
export class SecretFieldNames
{
    public static readonly displayName: string = "SecretFieldNames";

    private readonly exactNames: ReadonlySet<string>;
    private readonly containedWords: readonly string[];

    public constructor(namedFields: readonly string[], fieldsContaining: readonly string[])
    {
        this.exactNames = new Set(SecretFieldNames.readEntries(namedFields, "logging.masking.fields.named"));
        this.containedWords = SecretFieldNames.readEntries(fieldsContaining, "logging.masking.fields.containing");
    }

    /** Whether neither list names anything, so no field name is ever secret. */
    public get namesNothing(): boolean
    {
        return this.exactNames.size === 0 && this.containedWords.length === 0;
    }

    /** Whether a field of this name holds a secret, by either list. */
    public isSecret(fieldName: string): boolean
    {
        const comparableName = SecretFieldNames.comparableFormOf(fieldName);

        if (this.exactNames.has(comparableName))
        {
            return true;
        }

        return this.containedWords.some((containedWord) => comparableName.includes(containedWord));
    }

    /** A name as the two lists compare it: in lower case, with every `_` and `-` left out. */
    private static comparableFormOf(fieldName: string): string
    {
        return fieldName.toLowerCase().replaceAll("_", "").replaceAll("-", "");
    }

    private static readEntries(entries: readonly string[], settingName: string): readonly string[]
    {
        if (Array.isArray(entries) === false)
        {
            throw new LoggerError(`${settingName} must be a list of field names, such as ['token', 'api_key'].`);
        }

        return entries.map((entry: unknown) => {
            const comparableEntry = typeof entry === "string" ? SecretFieldNames.comparableFormOf(entry) : "";

            if (comparableEntry === "")
            {
                throw new LoggerError(
                    `${settingName} holds an entry that names no field: ${JSON.stringify(entry) ?? String(entry)}. ` +
                    "Each entry is text with at least one character other than '_' and '-'."
                );
            }

            return comparableEntry;
        });
    }
}
