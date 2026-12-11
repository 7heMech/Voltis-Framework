import { MailTextRules } from "#voltis/modules/Mail/Composition/MailTextRules";
import { InvalidMailQueueOptionError } from "#voltis/modules/Mail/Errors/InvalidMailQueueOptionError";
import type { MailSettings } from "#voltis/modules/Mail/MailSettings";
import type { MailClass } from "#voltis/modules/Mail/Types/MailClass";
import type { ResolvedMailQueueOptions } from "#voltis/modules/Mail/Types/ResolvedMailQueueOptions";
import { QueueValueDomain } from "#voltis/modules/Queue/Internal/QueueValueDomain";
import type { QueueOptions } from "#voltis/modules/Queue/Types/QueueOptions";
import type { QueueValueRule } from "#voltis/modules/Queue/Types/QueueValueRule";

/** Where an option's value came from: the `queue()` call, or the mail class. */
type OptionOrigin = "call" | "class";

/**
 * Merges a queued mail's options: the call, then the mail class's
 * statics, then the `queue` block of `config/mail.ts`. What none of them
 * says is left to `config/queue.ts`, which the queue applies.
 *
 * Each value is checked here, by the queue's own rules, before the
 * queue sees it: the queue would refuse the same values, but naming the
 * framework's delivery job, which the application never wrote. A refusal
 * here names the mail, and says when the value is the class's.
 *
 * The number of attempts decides which job carries the mail. One
 * attempt, the default, is carried by the job that never runs twice, so
 * the mail is never sent twice.
 */
export class MailQueueOptionResolver
{
    public static readonly displayName: string = "MailQueueOptionResolver";

    /** How much of an option name that is not one of a queued mail's an error repeats. */
    private static readonly MAXIMUM_QUOTED_NAME_LENGTH: number = 64;

    private static readonly CALL_OPTION_NAMES: ReadonlySet<string> = new Set<string>([
        "delay",
        "queue",
        "connection",
        "maxAttempts",
        "backoff",
    ]);

    // Only the name's shape is checked here. Whether config/queue.ts
    // declares it is the queue's to decide, when the mail is pushed.
    private static readonly CONNECTION_NAME: QueueValueRule = {
        requirement: "must be a queue connection's name: text that is not empty.",
        accepts: (value: unknown): boolean => typeof value === "string" && value.trim() !== "",
    };

    /** `mailClass` is `null` for an inline mail, which declares nothing. */
    public static resolve(
        mailClass: MailClass | null,
        callOptions: unknown,
        settings: MailSettings,
        mailLabel: string
    ): ResolvedMailQueueOptions
    {
        const fromCall = MailQueueOptionResolver.readCallOptions(callOptions, mailLabel);

        MailQueueOptionResolver.requireValidOptions(fromCall, mailLabel, "call");

        if (mailClass !== null)
        {
            MailQueueOptionResolver.requireValidOptions(mailClass, mailLabel, "class");
        }

        const queue = fromCall.queue ?? mailClass?.queue ?? settings.queueName ?? undefined;
        const connection = fromCall.connection ?? mailClass?.connection ?? settings.queueConnectionName ?? undefined;
        const delay = fromCall.delay ?? mailClass?.delay;
        const backoff = fromCall.backoff ?? mailClass?.backoff ?? settings.queuedBackoff ?? undefined;
        const maxAttempts = fromCall.maxAttempts ?? mailClass?.maxAttempts ?? settings.queuedMaxAttempts;
        // `null` is a value here: it means an attempt has no time limit.
        const timeout = mailClass?.timeout;
        const runsOnce = maxAttempts === 1;

        return {
            runsOnce: runsOnce,
            connectionOrigin: MailQueueOptionResolver.connectionOriginOf(fromCall, mailClass, settings),
            queueOptions: {
                ...(queue === undefined ? {} : { queue: queue }),
                ...(connection === undefined ? {} : { connection: connection }),
                ...(delay === undefined ? {} : { delay: delay }),
                ...(backoff === undefined ? {} : { backoff: backoff }),
                ...(timeout === undefined ? {} : { timeout: timeout }),
                // The job that runs once allows one attempt by itself.
                ...(runsOnce ? {} : { maxAttempts: maxAttempts }),
            },
        };
    }

    private static connectionOriginOf(
        fromCall: QueueOptions,
        mailClass: MailClass | null,
        settings: MailSettings
    ): ResolvedMailQueueOptions["connectionOrigin"]
    {
        if (fromCall.connection !== undefined)
        {
            return "call";
        }
        else if (mailClass?.connection !== undefined)
        {
            return "class";
        }
        else if (settings.queueConnectionName !== null)
        {
            return "config";
        }

        return null;
    }

    private static readCallOptions(callOptions: unknown, mailLabel: string): QueueOptions
    {
        if (callOptions === undefined)
        {
            return {};
        }

        if (typeof callOptions !== "object" || callOptions === null || Array.isArray(callOptions))
        {
            throw new InvalidMailQueueOptionError(
                mailLabel,
                "options",
                "must be an object, such as { delay: Duration.ofMinutes(10) }."
            );
        }

        for (const optionName of Object.keys(callOptions))
        {
            if (MailQueueOptionResolver.CALL_OPTION_NAMES.has(optionName) === false)
            {
                throw new InvalidMailQueueOptionError(
                    mailLabel,
                    MailTextRules.excerptForMessage(optionName, MailQueueOptionResolver.MAXIMUM_QUOTED_NAME_LENGTH),
                    "is not an option of a queued mail. queue() takes delay, queue, connection, maxAttempts and backoff."
                );
            }
        }

        return callOptions;
    }

    /**
     * Refuses the first option of one source that the queue would not
     * accept: the call's options, or the statics a mail class declares.
     * `timeout` is checked for a class alone, since a call cannot pass
     * one.
     */
    private static requireValidOptions(options: QueueOptions, mailLabel: string, origin: OptionOrigin): void
    {
        MailQueueOptionResolver.requireValidOption(
            options.queue, mailLabel, origin, "queue", QueueValueDomain.APP_QUEUE_NAME
        );

        MailQueueOptionResolver.requireValidOption(
            options.connection, mailLabel, origin, "connection", MailQueueOptionResolver.CONNECTION_NAME
        );

        MailQueueOptionResolver.requireValidOption(
            options.delay, mailLabel, origin, "delay", QueueValueDomain.FIXED_DURATION
        );

        MailQueueOptionResolver.requireValidOption(
            options.backoff, mailLabel, origin, "backoff", QueueValueDomain.BACKOFF
        );

        MailQueueOptionResolver.requireValidOption(
            options.maxAttempts, mailLabel, origin, "maxAttempts", QueueValueDomain.MAX_ATTEMPTS
        );

        if (origin === "class")
        {
            MailQueueOptionResolver.requireValidOption(
                options.timeout, mailLabel, origin, "timeout", QueueValueDomain.TIMEOUT
            );
        }
    }

    /**
     * Refuses one option's value when the queue's rule for it does not
     * accept it, naming the mail and the option, and saying when the
     * value is the class's. An option that was left out is not checked.
     */
    private static requireValidOption(
        value: unknown,
        mailLabel: string,
        origin: OptionOrigin,
        option: string,
        rule: QueueValueRule
    ): void
    {
        if (value !== undefined && rule.accepts(value) === false)
        {
            throw new InvalidMailQueueOptionError(
                mailLabel,
                option,
                `${origin === "class" ? "(declared on its class) " : ""}${rule.requirement}`
            );
        }
    }
}
