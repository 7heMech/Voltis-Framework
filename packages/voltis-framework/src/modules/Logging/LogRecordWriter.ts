import { LogValueNormaliser } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import type { LogRecord, WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogSecretMasker } from "@voltis/modules/Logging/Masking/LogSecretMasker";

/** The fields of a written record that hold what the log call passed. */
type WrittenFields = Pick<WrittenLogRecord, "message" | "context" | "extra">;

/**
 * Writes a log record for the transports: every value of its context and
 * extra in the plain form {@link LogValueNormaliser} gives it, and then,
 * when it holds a masker, with every secret hidden, the secrets written
 * inside the message included.
 *
 * The logger writes each record once, before the first transport receives
 * it, and hands every transport the same written record. So masking does
 * not depend on a formatter or a transport calling anything: one an
 * application wrote receives the same masked values the built-in ones do.
 *
 * `write()` never throws. If masking a record fails, the record is written
 * with a message saying so in place of its own, and with no context and no
 * extra, since a value that was not masked must not be written; the
 * failure is printed to the process's error output.
 */
export class LogRecordWriter
{
    public static readonly displayName: string = "LogRecordWriter";

    /** The message of a record whose masking failed, written in place of its own. */
    public static readonly MASKING_FAILED_MESSAGE: string = "[This record's message, context and extra were not written: masking its secrets failed]";

    private constructor(private readonly secretMasker: LogSecretMasker | null)
    {
    }

    /** A writer that hides the secrets `secretMasker` names. */
    public static masking(secretMasker: LogSecretMasker): LogRecordWriter
    {
        return new LogRecordWriter(secretMasker);
    }

    /** A writer that hides nothing, for `logging.masking.enabled: false`. */
    public static withoutMasking(): LogRecordWriter
    {
        return new LogRecordWriter(null);
    }

    /**
     * `text` with the secrets written inside it hidden, as a record's
     * message is: for text the framework writes outside a record, such as
     * a line on stderr about a record no transport wrote. Unchanged when
     * this writer masks nothing.
     */
    public maskText(text: string): string
    {
        return this.secretMasker === null ? text : this.secretMasker.maskText(text);
    }

    public write(record: LogRecord): WrittenLogRecord
    {
        const writtenFields = this.writeFields(record);

        return {
            level: record.level,
            levelName: record.levelName,
            channel: record.channel,
            message: writtenFields.message,
            context: writtenFields.context,
            extra: writtenFields.extra,
            timestamp: record.timestamp,
            asLogged: function(): LogRecord
            {
                return record;
            },
        };
    }

    private writeFields(record: LogRecord): WrittenFields
    {
        const writtenContext = LogValueNormaliser.normaliseRecord(record.context);
        const writtenExtra = LogValueNormaliser.normaliseRecord(record.extra);

        if (this.secretMasker === null)
        {
            return { message: record.message, context: writtenContext, extra: writtenExtra };
        }

        try
        {
            return {
                message: this.secretMasker.maskText(record.message),
                context: this.secretMasker.maskRecord(writtenContext),
                extra: this.secretMasker.maskRecord(writtenExtra),
            };
        }
        catch (maskingFailure)
        {
            // eslint-disable-next-line no-console -- the logger cannot log its own failure through itself
            console.error(
                `[Voltis][Logging] Masking a log record failed (channel='${record.channel}', level=${record.levelName}); ` +
                "the record is written without its message, context and extra:",
                maskingFailure
            );

            return { message: LogRecordWriter.MASKING_FAILED_MESSAGE, context: {}, extra: {} };
        }
    }
}
