import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { QueueSelection } from "@voltis/modules/Queue/Types/QueueSelection";

/**
 * The rules for the options a queue worker is started with, shared by
 * `queue:work`, which runs one, and `queue:start`, which hands them to
 * each worker it starts, so both refuse a mistake with the same message,
 * and `queue:start` refuses it before it spawns anything. A refusal goes
 * through the command's own `refuse`, which fails it as invalid input.
 */
export class QueueWorkerOptionParser
{
    public static readonly displayName: string = "QueueWorkerOptionParser";

    public constructor(
        private readonly refuse: (message: string) => never,
        private readonly sanitise: (text: string) => string
    ) {}

    /**
     * Every queue, oldest job first, when no list is given; otherwise the
     * named queues, in the order given, each a valid queue name and named
     * once. The framework's own queue cannot be named: every worker serves
     * it already.
     */
    public queueSelection(rawQueues: string | undefined): QueueSelection
    {
        if (rawQueues === undefined)
        {
            return { kind: "every-queue" };
        }

        const queueNames = rawQueues.split(",").map((queueName) => queueName.trim());

        for (const queueName of queueNames)
        {
            if (QueueValueDomain.APP_QUEUE_NAME.accepts(queueName) === false)
            {
                this.refuse(
                    `--queue takes queue names separated by commas, and '${this.sanitise(queueName)}' ` +
                    `${QueueValueDomain.APP_QUEUE_NAME.requirement}`
                );
            }
        }

        if (new Set(queueNames).size !== queueNames.length)
        {
            this.refuse(`--queue names a queue more than once: '${this.sanitise(rawQueues)}'.`);
        }

        return { kind: "named", queues: queueNames };
    }

    /**
     * `null` when the option is absent; otherwise digits only, from 1 to
     * the largest safe integer.
     */
    public positiveWholeNumber(optionName: string, rawValue: string | undefined): number | null
    {
        if (rawValue === undefined)
        {
            return null;
        }

        const parsedValue = /^[1-9]\d*$/u.test(rawValue) ? Number(rawValue) : Number.NaN;

        if (Number.isSafeInteger(parsedValue) === false)
        {
            this.refuse(`--${optionName} must be a whole number of at least 1, got '${this.sanitise(rawValue)}'.`);
        }

        return parsedValue;
    }

    /**
     * `--max-seconds`, or `null` when it is absent. It is bounded at the
     * longest wait a timer can arm, as every wait a worker times is.
     */
    public maxSeconds(rawValue: string | undefined): number | null
    {
        const maxSeconds = this.positiveWholeNumber("max-seconds", rawValue);
        const maximumSeconds = Math.floor(QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS / 1000);

        if (maxSeconds !== null && maxSeconds > maximumSeconds)
        {
            this.refuse(
                `--max-seconds can be at most ${maximumSeconds} (about 24 days), the longest a timer can arm, ` +
                `got ${maxSeconds}.`
            );
        }

        return maxSeconds;
    }
}
