import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { QueueSelection } from "@voltis/modules/Queue/Types/QueueSelection";

/** A character a queue name cannot hold, where it stands, and what kind of character it is. */
type RefusedQueueNameCharacter = {
    readonly codePoint: number;
    readonly position: number;
    readonly kind: string;
};

/**
 * The rules for the options a queue worker is started with, shared by
 * `queue:work`, which runs one, and `queue:start`, which hands them to
 * each worker it starts, so both refuse a mistake with the same message,
 * and `queue:start` refuses it before it spawns anything. A refusal goes
 * through the command's own `refuse`, which fails it as invalid input.
 *
 * A refused queue name is shown with every character a name cannot hold
 * written as an escape (`\u{200B}`), and each is named by its code point,
 * its kind and its position in the name, counted in characters from 1,
 * since a terminal shows an invisible formatting character as nothing at
 * all, and strips a control character from the echo.
 */
export class QueueWorkerOptionParser
{
    public static readonly displayName: string = "QueueWorkerOptionParser";

    /** How many of a refused name's characters its message names; the rest are counted. */
    public static readonly NAMED_CHARACTERS_LIMIT: number = 5;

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
                const shownName = this.sanitise(QueueWorkerOptionParser.escaped(queueName));

                this.refuse(
                    `--queue takes queue names separated by commas, and '${shownName}' ` +
                    `${QueueValueDomain.APP_QUEUE_NAME.requirement}${QueueWorkerOptionParser.describeRefusedName(queueName)}`
                );
            }
        }

        const repeatedName = queueNames.find((queueName, index) => queueNames.indexOf(queueName) !== index) ?? null;

        if (repeatedName !== null)
        {
            this.refuse(`--queue names '${this.sanitise(repeatedName)}' more than once: '${this.sanitise(rawQueues)}'.`);
        }

        return { kind: "named", queues: queueNames };
    }

    /**
     * The characters of `queueName` a queue name cannot hold, in order:
     * whitespace, control characters, invisible formatting characters
     * (`\p{Cf}`) and lone surrogates. Counted by character, so an emoji
     * is one position.
     */
    private static refusedCharactersOf(queueName: string): readonly RefusedQueueNameCharacter[]
    {
        const refusedCharacters: RefusedQueueNameCharacter[] = [];
        let position = 0;

        for (const character of queueName)
        {
            position += 1;

            const kind = QueueWorkerOptionParser.refusedKindOf(character);

            if (kind !== null)
            {
                refusedCharacters.push({ codePoint: character.codePointAt(0) ?? 0, position: position, kind: kind });
            }
        }

        return refusedCharacters;
    }

    private static refusedKindOf(character: string): string | null
    {
        if (character.isWellFormed() === false)
        {
            return "half of a surrogate pair with no other half";
        }

        if (/\p{Cc}/u.test(character))
        {
            return "a control character";
        }

        if (/\p{Cf}/u.test(character))
        {
            return "an invisible formatting character";
        }

        if (/\s/u.test(character))
        {
            return "a whitespace character";
        }

        return null;
    }

    /** `queueName` with every character a name cannot hold written as `\u{XXXX}`, so the terminal shows each one. */
    private static escaped(queueName: string): string
    {
        let shown = "";

        for (const character of queueName)
        {
            shown += QueueWorkerOptionParser.refusedKindOf(character) === null
                ? character
                : `\\u{${QueueWorkerOptionParser.hexOf(character.codePointAt(0) ?? 0)}}`;
        }

        return shown;
    }

    private static hexOf(codePoint: number): string
    {
        return codePoint.toString(16).toUpperCase().padStart(4, "0");
    }

    /**
     * What is wrong with a refused name, beyond the rule: that it is
     * empty, or which characters it cannot hold, and where. Nothing for a
     * name refused for being the framework's own queue, which the rule
     * names.
     */
    private static describeRefusedName(queueName: string): string
    {
        if (queueName === "")
        {
            return " The name is empty: two commas in a row, or a comma at the start or end of the list, leave an " +
                "empty name.";
        }

        const refusedCharacters = QueueWorkerOptionParser.refusedCharactersOf(queueName);

        if (refusedCharacters.length === 0)
        {
            return "";
        }

        const namedCharacters = refusedCharacters.slice(0, QueueWorkerOptionParser.NAMED_CHARACTERS_LIMIT).map(
            (refused) => `U+${QueueWorkerOptionParser.hexOf(refused.codePoint)}, ${refused.kind}, at position ${refused.position}`
        );
        const unnamedCount = refusedCharacters.length - namedCharacters.length;
        const listed = unnamedCount > 0
            ? `${namedCharacters.join("; ")}; and ${unnamedCount} more`
            : namedCharacters.join("; and ");
        const writtenAs = refusedCharacters.length === 1 ? "It is written above" : "Each is written above";

        return ` It holds ${listed}. ${writtenAs} as an escape, its code point inside \\u{}, since a terminal ` +
            "could show it as a blank or as nothing, or strip it.";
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
