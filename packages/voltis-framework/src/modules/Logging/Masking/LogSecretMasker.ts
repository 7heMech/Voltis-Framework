import { LogValueNormaliser } from "#voltis/modules/Logging/Formatters/LogValueNormaliser";
import type {
    NormalisedLogRecord,
    NormalisedLogValue,
    SerialisedException,
} from "#voltis/modules/Logging/Formatters/LogValueNormaliser";
import { SecretFieldNames } from "#voltis/modules/Logging/Masking/SecretFieldNames";
import { SecretTextMasker } from "#voltis/modules/Logging/Masking/SecretTextMasker";

/** What a {@link LogSecretMasker} hides, as `logging.masking` declares it. */
export type LogSecretMaskerRules = {
    /** A field is hidden when its name is one of these. */
    readonly namedFields: readonly string[];
    /** A field is hidden when its name contains one of these words. */
    readonly fieldsContaining: readonly string[];
    /** Whether the secrets written inside text are replaced too. */
    readonly masksSecretsInText: boolean;
};

/**
 * Hides the secrets in a log record once its values are written, so a
 * field logged by mistake, or an error a library threw with a request's
 * credentials on it, does not reach any output.
 *
 * It works on the plain values {@link LogValueNormaliser} hands back, at
 * every depth, and returns new values: nothing a log call passed is ever
 * changed.
 *
 * - **A field with a secret name** has its whole value replaced with
 *   {@link LogSecretMasker.HIDDEN_VALUE}, whatever the value is; `null`
 *   stays `null`. The names are {@link SecretFieldNames}'.
 * - **A list of names each followed by its value**, which is how Node
 *   keeps a request's headers (`rawHeaders`, `rawTrailers`), has the value
 *   after each secret name replaced.
 * - **An entry of a `Map`** whose key is a secret name has its value
 *   replaced.
 * - **Every string**, when the rules say so, has the secrets written
 *   inside it replaced by {@link SecretTextMasker}: an error's message and
 *   stack frames included.
 *
 * An error is masked through its message, its log details, its stack
 * frames, its cause and its gathered errors; the keys an error is written
 * under (`name`, `message`, `stack` and the rest) are never judged as
 * field names.
 */
export class LogSecretMasker
{
    public static readonly displayName: string = "LogSecretMasker";

    /** What a hidden value is replaced with. */
    public static readonly HIDDEN_VALUE: string = SecretTextMasker.HIDDEN_VALUE;

    /** The names hidden when `logging.masking.fields.named` is left out. */
    public static readonly DEFAULT_NAMED_FIELDS: readonly string[] = [
        "token",
        "secret",
        "authorization",
        "proxy-authorization",
        "cookie",
        "set-cookie",
        "api_key",
        "x-api-key",
        "access_token",
        "refresh_token",
        "client_secret",
    ];

    /** The words hidden when `logging.masking.fields.containing` is left out. */
    public static readonly DEFAULT_FIELDS_CONTAINING: readonly string[] = ["password"];

    /** Whether secrets inside text are replaced when `logging.masking.hideSecretsInText` is left out. */
    public static readonly DEFAULT_MASKS_SECRETS_IN_TEXT: boolean = true;

    /** The fields Node holds a request's headers in as one list, each name followed by its value. */
    private static readonly NAME_THEN_VALUE_LIST_FIELDS: ReadonlySet<string> = new Set(["rawHeaders", "rawTrailers"]);

    private readonly secretFieldNames: SecretFieldNames;
    private readonly textMasker: SecretTextMasker | null;

    public constructor(rules: LogSecretMaskerRules)
    {
        this.secretFieldNames = new SecretFieldNames(rules.namedFields, rules.fieldsContaining);
        this.textMasker = rules.masksSecretsInText ? new SecretTextMasker(this.secretFieldNames) : null;
    }

    /** A masker with the rules a new app starts with. */
    public static withDefaultRules(): LogSecretMasker
    {
        return new LogSecretMasker({
            namedFields: LogSecretMasker.DEFAULT_NAMED_FIELDS,
            fieldsContaining: LogSecretMasker.DEFAULT_FIELDS_CONTAINING,
            masksSecretsInText: LogSecretMasker.DEFAULT_MASKS_SECRETS_IN_TEXT,
        });
    }

    /** A written record's context or extra, with its secrets hidden. */
    public maskRecord(record: NormalisedLogRecord): NormalisedLogRecord
    {
        return this.maskFields(record);
    }

    /** A piece of text, such as a record's message, with the secrets written inside it replaced. */
    public maskText(text: string): string
    {
        return this.textMasker === null ? text : this.textMasker.mask(text);
    }

    private maskValue(value: NormalisedLogValue): NormalisedLogValue
    {
        if (typeof value === "string")
        {
            return this.maskText(value);
        }

        if (typeof value !== "object" || value === null)
        {
            return value;
        }

        if (LogSecretMasker.isList(value))
        {
            return value.map((item) => this.maskValue(item));
        }

        if (LogValueNormaliser.isSerialisedException(value))
        {
            return this.maskSerialisedException(value);
        }

        return this.maskFields(value);
    }

    private maskFields(record: NormalisedLogRecord): NormalisedLogRecord
    {
        const isWrittenMap = record[LogValueNormaliser.CLASS_NAME_KEY] === "Map";

        return Object.fromEntries(
            Object.entries(record).map(([fieldName, value]) => [fieldName, this.maskField(fieldName, value, isWrittenMap)])
        );
    }

    private maskField(fieldName: string, value: NormalisedLogValue, belongsToWrittenMap: boolean): NormalisedLogValue
    {
        if (this.secretFieldNames.isSecret(fieldName))
        {
            return value === null ? null : LogSecretMasker.HIDDEN_VALUE;
        }

        if (LogSecretMasker.isList(value))
        {
            if (LogSecretMasker.NAME_THEN_VALUE_LIST_FIELDS.has(fieldName))
            {
                return this.maskNameThenValueList(value);
            }

            if (belongsToWrittenMap && fieldName === "entries")
            {
                return value.map((entry) => LogSecretMasker.isList(entry) ? this.maskNameThenValueList(entry) : this.maskValue(entry));
            }
        }

        return this.maskValue(value);
    }

    /**
     * A list in which a name is followed by its value: the value after
     * each secret name is replaced, and every other item is masked as any
     * value is.
     */
    private maskNameThenValueList(items: readonly NormalisedLogValue[]): readonly NormalisedLogValue[]
    {
        return items.map((item, index) => {
            const itemBefore = index > 0 ? items[index - 1] : null;
            const followsSecretName = typeof itemBefore === "string" && this.secretFieldNames.isSecret(itemBefore);

            if (followsSecretName && item !== null)
            {
                return LogSecretMasker.HIDDEN_VALUE;
            }

            return this.maskValue(item);
        });
    }

    private maskSerialisedException(serialised: SerialisedException): SerialisedException
    {
        return LogValueNormaliser.markAsSerialisedException({
            name: serialised.name,
            message: this.maskText(serialised.message),
            ...(serialised.properties !== undefined ? { properties: this.maskFields(serialised.properties) } : {}),
            stack: serialised.stack.map((stackFrame) => this.maskText(stackFrame)),
            ...(serialised.cause !== undefined ? { cause: this.maskSerialisedException(serialised.cause) } : {}),
            ...(serialised.errors !== undefined
                ? { errors: serialised.errors.map((gatheredError) => this.maskSerialisedException(gatheredError)) }
                : {}),
        });
    }

    private static isList(value: NormalisedLogValue): value is readonly NormalisedLogValue[]
    {
        return Array.isArray(value);
    }
}
