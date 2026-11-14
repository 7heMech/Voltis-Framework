import { describe, expect, test } from "bun:test";

import { ControlCharacterSanitiser } from "@voltis/modules/Console/Io/ControlCharacterSanitiser";
import { QueueWorkerOptionParser } from "@voltis/modules/Console/QueueControl/QueueWorkerOptionParser";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";

/**
 * The rules for the options a queue worker starts with, which `queue:work`
 * and `queue:start` share so a mistake is refused with one message, and
 * `queue:start` refuses it before it spawns anything.
 *
 * The parser decides only whether a value is refused, and with what
 * message: it hands the message to the `refuse` its caller gives it, which
 * must throw. The exit code is the caller's: `queue:work` refuses through
 * `Command.fail(message, Command.INVALID)`, so every refusal here ends the
 * command with exit code 2, which `Queue/tests/Live/QueueWorkCommand.test.ts`
 * pins on a real process.
 */

/** What the parser's `refuse` throws in these cases, carrying the message it was given. */
class OptionRefusal extends Error
{
    public constructor(message: string)
    {
        super(message);
        this.name = "OptionRefusal";
    }
}

/** A parser over a recording `refuse` and `sanitise`, with what each was given. */
type RecordingParser = {
    readonly parser: QueueWorkerOptionParser;
    readonly refusals: string[];
    readonly sanitisedTexts: string[];
};

/** The phrase every refused `--queue` entry's message starts with. */
const QUEUE_ENTRY_REFUSAL_PREFIX: string = "--queue takes queue names separated by commas, and ";

/** The largest `--max-seconds` a timer can arm: the timer window, in whole seconds. */
const MAXIMUM_SECONDS: number = Math.floor(QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS / 1000);

/**
 * A parser whose `refuse` records the message and throws, as a command's
 * `fail()` does, and whose `sanitise` records what it was asked to clean
 * before handing it to `sanitiseText` (the console's own sanitiser unless a
 * case marks the text instead).
 */
function recordingParser(sanitiseText: (text: string) => string = ControlCharacterSanitiser.sanitise): RecordingParser
{
    const refusals: string[] = [];
    const sanitisedTexts: string[] = [];

    function refuse(message: string): never
    {
        refusals.push(message);

        throw new OptionRefusal(message);
    }

    function sanitise(text: string): string
    {
        sanitisedTexts.push(text);

        return sanitiseText(text);
    }

    return { parser: new QueueWorkerOptionParser(refuse, sanitise), refusals: refusals, sanitisedTexts: sanitisedTexts };
}

/** Wraps each text it is given in brackets, so a case can see which text reached a message through `sanitise`. */
function markSanitised(text: string): string
{
    return `[sanitised:${text}]`;
}

/**
 * Runs one parse that must be refused, and returns the message, failing
 * when the parse returns instead, or when `refuse` was not called exactly
 * once.
 */
function refusalOf(recording: RecordingParser, parse: (parser: QueueWorkerOptionParser) => unknown): string
{
    let returnedValue: unknown;

    try
    {
        returnedValue = parse(recording.parser);
    }
    catch (parseError)
    {
        if (parseError instanceof OptionRefusal === false)
        {
            throw parseError;
        }

        expect(recording.refusals).toEqual([parseError.message]);

        return parseError.message;
    }

    throw new Error(`The parse was expected to be refused, but it returned ${Bun.inspect(returnedValue)}.`);
}

/** The message refusing `--queue=<rawQueues>`, read through a fresh parser over the console's own sanitiser. */
function queueRefusalOf(rawQueues: string): string
{
    return refusalOf(recordingParser(), (parser) => parser.queueSelection(rawQueues));
}

/** The message refusing `--max-jobs=<rawValue>`, read through a fresh parser over the console's own sanitiser. */
function maxJobsRefusalOf(rawValue: string): string
{
    return refusalOf(recordingParser(), (parser) => parser.positiveWholeNumber("max-jobs", rawValue));
}

/** The message refusing `--max-seconds=<rawValue>`, read through a fresh parser over the console's own sanitiser. */
function maxSecondsRefusalOf(rawValue: string): string
{
    return refusalOf(recordingParser(), (parser) => parser.maxSeconds(rawValue));
}

/** The message refusing `--connection=<rawConnection>`, read through a fresh parser over the console's own sanitiser. */
function connectionRefusalOf(rawConnection: string): string
{
    return refusalOf(recordingParser(), (parser) => parser.connectionName(rawConnection));
}

/** The message refusing an empty `--connection`, or one of whitespace alone. */
const EMPTY_CONNECTION_REFUSAL: string = "--connection must name a queue connection from config/queue.ts.";

/** The phrase every `--connection` refused for its characters starts with. */
const CONNECTION_REFUSAL_PREFIX: string = "--connection takes the name of a queue connection from config/queue.ts, and ";

/** What a refused entry's message adds for an empty name. */
const EMPTY_NAME_DETAIL: string =
    " The name is empty: two commas in a row, or a comma at the start or end of the list, leave an empty name.";

/** How a refused entry's message ends once it has named the characters a name cannot hold. */
function writtenAsEscapes(characterCount: number): string
{
    return `${characterCount === 1 ? "It is written above" : "Each is written above"} as an escape, its code point ` +
        "inside \\u{}, since a terminal could show it as a blank or as nothing, or strip it.";
}

/** What a refused entry's message adds for the characters a name cannot hold, each as `U+XXXX, kind, at position N`. */
function refusedCharactersDetail(...namedCharacters: readonly string[]): string
{
    return ` It holds ${namedCharacters.join("; and ")}. ${writtenAsEscapes(namedCharacters.length)}`;
}

/** The message the queue-name rule writes for one refused entry, as the console shows it. */
function entryRefusalMessageFor(shownEntry: string, detail: string = ""): string
{
    return `${QUEUE_ENTRY_REFUSAL_PREFIX}'${shownEntry}' ${QueueValueDomain.APP_QUEUE_NAME.requirement}${detail}`;
}

/**
 * The message refusing a `--connection` for its characters, as the console
 * shows it: judged by the rule for any queue name, the framework's own
 * included, since a connection may be called anything a queue can.
 */
function connectionRefusalMessageFor(shownName: string, detail: string = ""): string
{
    return `${CONNECTION_REFUSAL_PREFIX}'${shownName}' ${QueueValueDomain.QUEUE_NAME.requirement}${detail}`;
}

describe("QueueWorkerOptionParser", () =>
{
    describe("queueSelection, with no --queue", () =>
    {
        test("no list is every queue, so a worker started without --queue takes the oldest job from any queue", () =>
        {
            const recording = recordingParser();

            expect(recording.parser.queueSelection(undefined)).toEqual({ kind: "every-queue" });
            expect(recording.refusals).toEqual([]);
            expect(recording.sanitisedTexts).toEqual([]);
        });
    });

    describe("queueSelection, accepting a list", () =>
    {
        test("one name is a named selection of that queue alone", () =>
        {
            expect(recordingParser().parser.queueSelection("emails")).toEqual({ kind: "named", queues: ["emails"] });
        });

        test("the names keep the order given, since a worker reserves from them in that order of priority", () =>
        {
            const parser = recordingParser().parser;

            expect(parser.queueSelection("high,default,low")).toEqual({ kind: "named", queues: ["high", "default", "low"] });
            expect(parser.queueSelection("low,default,high")).toEqual({ kind: "named", queues: ["low", "default", "high"] });
        });

        test("whitespace around each name is dropped, so 'high, low' from a shell reads as two queues", () =>
        {
            expect(recordingParser().parser.queueSelection(" high ,\tlow\n")).toEqual({
                kind: "named",
                queues: ["high", "low"],
            });
        });

        test("whitespace as String.prototype.trim() defines it is dropped at the edges, the no-break space, the line separator and the byte order mark included", () =>
        {
            const queueSelection = recordingParser().parser.queueSelection("\u00A0high\u2028,\uFEFFlow\u3000");

            expect(queueSelection).toEqual({ kind: "named", queues: ["high", "low"] });

            if (queueSelection.kind === "named")
            {
                expect(queueSelection.queues.map((queueName) => queueName.length)).toEqual([4, 3]);
            }
        });

        test("names that read as object keys are plain queue names, never looked up on an object", () =>
        {
            expect(recordingParser().parser.queueSelection("__proto__,constructor,toString")).toEqual({
                kind: "named",
                queues: ["__proto__", "constructor", "toString"],
            });
        });

        test("emoji, accented and non-Latin names are queue names, a surrogate pair kept whole", () =>
        {
            const queueSelection = recordingParser().parser.queueSelection("📨,caf\u00E9,메일");

            expect(queueSelection).toEqual({ kind: "named", queues: ["📨", "caf\u00E9", "메일"] });

            if (queueSelection.kind === "named")
            {
                expect(queueSelection.queues[0]?.length).toBe(2);
            }
        });

        test("a name is not normalised, so a decomposed and a precomposed '\u00E9' are two queues, as the queue column compares them", () =>
        {
            const decomposed = "cafe\u0301";
            const precomposed = "caf\u00E9";

            expect(recordingParser().parser.queueSelection(`${decomposed},${precomposed}`)).toEqual({
                kind: "named",
                queues: [decomposed, precomposed],
            });
        });

        test("only the exact name 'voltis' is the framework's queue, so 'Voltis' and 'VOLTIS' are the application's own", () =>
        {
            expect(recordingParser().parser.queueSelection("Voltis,VOLTIS,voltis-mail")).toEqual({
                kind: "named",
                queues: ["Voltis", "VOLTIS", "voltis-mail"],
            });
        });

        test("a long name has no length bound here, since the queue column is text", () =>
        {
            const longName = "q".repeat(10_000);

            expect(recordingParser().parser.queueSelection(longName)).toEqual({ kind: "named", queues: [longName] });
        });

        test("an accepted list asks for nothing to be sanitised, since nothing is echoed", () =>
        {
            const recording = recordingParser();

            recording.parser.queueSelection("high,low");

            expect(recording.sanitisedTexts).toEqual([]);
            expect(recording.refusals).toEqual([]);
        });
    });

    describe("queueSelection, refusing an entry", () =>
    {
        test("an empty --queue is one empty name, refused, never read as every queue, and the message says it is empty", () =>
        {
            expect(queueRefusalOf("")).toBe(entryRefusalMessageFor("", EMPTY_NAME_DETAIL));
        });

        test("an empty entry between, before or after the commas is refused as an empty name", () =>
        {
            for (const rawQueues of ["high,,low", "high,", ",high", ","])
            {
                expect(queueRefusalOf(rawQueues)).toBe(entryRefusalMessageFor("", EMPTY_NAME_DETAIL));
            }
        });

        test("an entry of whitespace alone is refused as empty, once its whitespace is dropped", () =>
        {
            expect(queueRefusalOf("high, \t ,low")).toBe(entryRefusalMessageFor("", EMPTY_NAME_DETAIL));
        });

        test("whitespace inside a name is refused, written as an escape and named with its position, the tab and the no-break space included", () =>
        {
            // A no-break space looks like a space, and a tab is stripped
            // from the echo, so only the escape tells them apart.
            expect(queueRefusalOf("high priority,low")).toBe(entryRefusalMessageFor(
                "high\\u{0020}priority",
                refusedCharactersDetail("U+0020, a whitespace character, at position 5")
            ));
            expect(queueRefusalOf("high\u00A0priority")).toBe(entryRefusalMessageFor(
                "high\\u{00A0}priority",
                refusedCharactersDetail("U+00A0, a whitespace character, at position 5")
            ));
            expect(queueRefusalOf("high\tpriority")).toBe(entryRefusalMessageFor(
                "high\\u{0009}priority",
                refusedCharactersDetail("U+0009, a control character, at position 5")
            ));
        });

        test("a name holding a control character is refused, the character written as an escape, so none reaches the terminal", () =>
        {
            const cases: readonly (readonly [string, string, string])[] = [
                ["mail\x00box", "mail\\u{0000}box", "U+0000"],
                ["mail\x1b[31mbox", "mail\\u{001B}[31mbox", "U+001B"],
                ["mail\x7Fbox", "mail\\u{007F}box", "U+007F"],
                ["mail\x9Bbox", "mail\\u{009B}box", "U+009B"],
            ];

            for (const [rawQueues, shownEntry, codePoint] of cases)
            {
                const message = queueRefusalOf(rawQueues);

                expect(message).toBe(entryRefusalMessageFor(
                    shownEntry,
                    refusedCharactersDetail(`${codePoint}, a control character, at position 5`)
                ));
                expect(message).not.toMatch(/[\x00-\x1F\x7F-\x9F]/u);
            }
        });

        test("regression: a name holding an invisible formatting character is shown with it written as an escape, so the name a terminal shows is not the one refused", () =>
        {
            // The sanitiser keeps formatting characters by design, so the
            // echo of 'mail<zero-width space>box' read as 'mailbox', a name
            // the rule accepts.
            const cases: readonly (readonly [string, string])[] = [
                ["\u200B", "200B"],
                ["\u202E", "202E"],
                ["\u00AD", "00AD"],
                ["\u2060", "2060"],
                ["\uFEFF", "FEFF"],
            ];

            for (const [formattingCharacter, hex] of cases)
            {
                const message = queueRefusalOf(`mail${formattingCharacter}box`);

                expect(message).toBe(entryRefusalMessageFor(
                    `mail\\u{${hex}}box`,
                    refusedCharactersDetail(`U+${hex}, an invisible formatting character, at position 5`)
                ));
                expect(message).not.toMatch(/\p{Cf}/u);
            }
        });

        test("a name holding a lone surrogate is refused, at either end of it, the surrogate written as an escape", () =>
        {
            expect(queueRefusalOf("mail\uD800")).toBe(entryRefusalMessageFor(
                "mail\\u{D800}",
                refusedCharactersDetail("U+D800, half of a surrogate pair with no other half, at position 5")
            ));
            expect(queueRefusalOf("\uDC00mail")).toBe(entryRefusalMessageFor(
                "\\u{DC00}mail",
                refusedCharactersDetail("U+DC00, half of a surrogate pair with no other half, at position 1")
            ));
        });

        test("positions count characters, not code units, so an emoji before the character is one position", () =>
        {
            expect(queueRefusalOf("\u{1F4E8}\u200Bmail")).toBe(entryRefusalMessageFor(
                "\u{1F4E8}\\u{200B}mail",
                refusedCharactersDetail("U+200B, an invisible formatting character, at position 2")
            ));
        });

        test("every character a name cannot hold is named in order, and the message says each is written as an escape", () =>
        {
            expect(queueRefusalOf("a\tb\u202Ec")).toBe(entryRefusalMessageFor(
                "a\\u{0009}b\\u{202E}c",
                refusedCharactersDetail(
                    "U+0009, a control character, at position 2",
                    "U+202E, an invisible formatting character, at position 4"
                )
            ));
        });

        test(`a name with more than ${QueueWorkerOptionParser.NAMED_CHARACTERS_LIMIT} such characters names the first ${QueueWorkerOptionParser.NAMED_CHARACTERS_LIMIT} and counts the rest, though every one is written as an escape`, () =>
        {
            const limit = QueueWorkerOptionParser.NAMED_CHARACTERS_LIMIT;
            const named = Array.from({ length: limit }, (_, index) => `U+200B, an invisible formatting character, at position ${index + 2}`);

            expect(queueRefusalOf(`a${"\u200B".repeat(limit + 2)}b`)).toBe(entryRefusalMessageFor(
                `a${"\\u{200B}".repeat(limit + 2)}b`,
                ` It holds ${named.join("; ")}; and 2 more. ${writtenAsEscapes(limit + 2)}`
            ));
            expect(queueRefusalOf(`a${"\u200B".repeat(limit)}b`)).toBe(entryRefusalMessageFor(
                `a${"\\u{200B}".repeat(limit)}b`,
                refusedCharactersDetail(...named)
            ));
        });

        test("the framework's own queue is refused by name, saying the framework keeps it for its own jobs", () =>
        {
            const message = queueRefusalOf("voltis");

            expect(message).toBe(entryRefusalMessageFor("voltis"));
            expect(message).toContain(`and not '${QueueValueDomain.INTERNAL_QUEUE_NAME}', the queue the framework keeps for its own jobs.`);
        });

        test("the framework's queue is refused wherever it stands in the list, and with whitespace around it", () =>
        {
            expect(queueRefusalOf("high,voltis,low")).toBe(entryRefusalMessageFor("voltis"));
            expect(queueRefusalOf(" voltis ")).toBe(entryRefusalMessageFor("voltis"));
        });

        test("the first refused entry is the one named, so the message points at one mistake", () =>
        {
            expect(queueRefusalOf("high priority,mail\x00box,voltis")).toBe(entryRefusalMessageFor(
                "high\\u{0020}priority",
                refusedCharactersDetail("U+0020, a whitespace character, at position 5")
            ));
        });

        test("the entry, with its escapes, is what is sanitised for the echo, not the whole list", () =>
        {
            const recording = recordingParser(markSanitised);
            const message = refusalOf(recording, (parser) => parser.queueSelection("high,mail\x1bbox,low"));

            expect(recording.sanitisedTexts).toEqual(["mail\\u{001B}box"]);
            expect(message).toBe(
                `${QUEUE_ENTRY_REFUSAL_PREFIX}'[sanitised:mail\\u{001B}box]' ${QueueValueDomain.APP_QUEUE_NAME.requirement}` +
                refusedCharactersDetail("U+001B, a control character, at position 5")
            );
        });
    });

    describe("queueSelection, refusing a name given twice", () =>
    {
        test("a name given twice is refused, naming the name and quoting the list as given", () =>
        {
            expect(queueRefusalOf("high,high")).toBe("--queue names 'high' more than once: 'high,high'.");
            expect(queueRefusalOf("high,low,high")).toBe("--queue names 'high' more than once: 'high,low,high'.");
            expect(queueRefusalOf("low,high,mail,high,low")).toBe("--queue names 'high' more than once: 'low,high,mail,high,low'.");
        });

        test("two entries that differ only by the whitespace dropped around them are one name given twice", () =>
        {
            expect(queueRefusalOf("high, high ")).toBe("--queue names 'high' more than once: 'high, high '.");
        });

        test("the name and the list in the message are sanitised, so a tab around a repeated name does not reach the terminal", () =>
        {
            const recording = recordingParser(markSanitised);
            const message = refusalOf(recording, (parser) => parser.queueSelection("high,\thigh"));

            expect(recording.sanitisedTexts).toEqual(["high", "high,\thigh"]);
            expect(message).toBe("--queue names '[sanitised:high]' more than once: '[sanitised:high,\thigh]'.");
            expect(queueRefusalOf("high,\thigh")).toBe("--queue names 'high' more than once: 'high,high'.");
        });

        test("each entry is judged before the list is checked for repeats, so a repeated bad name is refused as a bad name", () =>
        {
            expect(queueRefusalOf("voltis,voltis")).toBe(entryRefusalMessageFor("voltis"));
            expect(queueRefusalOf("high,,,high")).toBe(entryRefusalMessageFor("", EMPTY_NAME_DETAIL));
        });

        test("names that differ only in case are two queues, not a repeat", () =>
        {
            expect(recordingParser().parser.queueSelection("mail,Mail")).toEqual({ kind: "named", queues: ["mail", "Mail"] });
        });
    });

    describe("connectionName (--connection)", () =>
    {
        test("an absent option is null, so the worker takes the default connection", () =>
        {
            expect(recordingParser().parser.connectionName(undefined)).toBeNull();
        });

        test("a name of any characters a queue name can hold is accepted as it is, the framework's own queue name and an emoji included", () =>
        {
            // Whether config/queue.ts declares the name is the worker's to
            // find once the app boots; the parser judges only its characters.
            for (const connection of ["database", "reports-2", "voltis", "Caf\u00E9", "\u{1F4E8}queue", "constructor"])
            {
                const recording = recordingParser();

                expect(recording.parser.connectionName(connection)).toBe(connection);
                expect(recording.refusals).toEqual([]);
            }
        });

        test("an empty name, or one of whitespace alone, names no connection, so it is refused, never read as the default", () =>
        {
            for (const connection of ["", "   ", "\t", "\u00A0", "\u2028", "\uFEFF", " \n "])
            {
                expect(connectionRefusalOf(connection)).toBe(EMPTY_CONNECTION_REFUSAL);
            }
        });

        // Regression: only an empty name was refused, so a name of
        // invisible characters alone passed queue:start, which spawned a
        // supervisor whose every worker then failed as it booted.
        test("regression: a name of invisible formatting characters alone is refused, each written as an escape and named, since the terminal would show it as nothing", () =>
        {
            const message = connectionRefusalOf("\u200B\u2060");

            expect(message).toBe(connectionRefusalMessageFor(
                "\\u{200B}\\u{2060}",
                refusedCharactersDetail(
                    "U+200B, an invisible formatting character, at position 1",
                    "U+2060, an invisible formatting character, at position 2"
                )
            ));
            expect(message).not.toMatch(/\p{Cf}/u);
        });

        test("a name holding a control character, a line break or a lone surrogate is refused, the character written as an escape, so none reaches the terminal", () =>
        {
            const cases: readonly (readonly [string, string, string])[] = [
                ["data\x1B[31mbase", "data\\u{001B}[31mbase", "U+001B, a control character, at position 5"],
                ["data\nbase", "data\\u{000A}base", "U+000A, a control character, at position 5"],
                ["data\x9Bbase", "data\\u{009B}base", "U+009B, a control character, at position 5"],
                ["data\uD800", "data\\u{D800}", "U+D800, half of a surrogate pair with no other half, at position 5"],
            ];

            for (const [connection, shownName, namedCharacter] of cases)
            {
                const message = connectionRefusalOf(connection);

                expect(message).toBe(connectionRefusalMessageFor(shownName, refusedCharactersDetail(namedCharacter)));
                expect(message).not.toMatch(/[\x00-\x1F\x7F-\x9F]/u);
            }
        });

        test("whitespace around or inside a name is refused rather than dropped, so a stray space is shown where it stands", () =>
        {
            expect(connectionRefusalOf(" database")).toBe(connectionRefusalMessageFor(
                "\\u{0020}database",
                refusedCharactersDetail("U+0020, a whitespace character, at position 1")
            ));
            expect(connectionRefusalOf("data base")).toBe(connectionRefusalMessageFor(
                "data\\u{0020}base",
                refusedCharactersDetail("U+0020, a whitespace character, at position 5")
            ));
        });

        test("a comma is refused by the rule, which names commas, with no character listed, since a comma shows as itself", () =>
        {
            expect(connectionRefusalOf("database,reports")).toBe(connectionRefusalMessageFor("database,reports"));
        });

        test("the name, with its escapes, is what is sanitised for the echo", () =>
        {
            const recording = recordingParser(markSanitised);
            const message = refusalOf(recording, (parser) => parser.connectionName("data\x07base"));

            expect(recording.sanitisedTexts).toEqual(["data\\u{0007}base"]);
            expect(message).toBe(connectionRefusalMessageFor(
                "[sanitised:data\\u{0007}base]",
                refusedCharactersDetail("U+0007, a control character, at position 5")
            ));
        });
    });

    describe("positiveWholeNumber (--max-jobs)", () =>
    {
        test("an absent option is null, so the worker takes jobs without a limit", () =>
        {
            const recording = recordingParser();

            expect(recording.parser.positiveWholeNumber("max-jobs", undefined)).toBeNull();
            expect(recording.refusals).toEqual([]);
        });

        test("whole numbers from 1 up to the largest safe integer are accepted as they are", () =>
        {
            const parser = recordingParser().parser;

            expect(parser.positiveWholeNumber("max-jobs", "1")).toBe(1);
            expect(parser.positiveWholeNumber("max-jobs", "250")).toBe(250);
            expect(parser.positiveWholeNumber("max-jobs", String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
        });

        test("zero and negative values are refused, since a worker that may take no jobs is a mistake", () =>
        {
            expect(maxJobsRefusalOf("0")).toBe("--max-jobs must be a whole number of at least 1, got '0'.");
            expect(maxJobsRefusalOf("-1")).toBe("--max-jobs must be a whole number of at least 1, got '-1'.");
            expect(maxJobsRefusalOf("-0")).toBe("--max-jobs must be a whole number of at least 1, got '-0'.");
        });

        test("values past the largest safe integer are refused, where a count could no longer be told apart from its neighbour", () =>
        {
            expect(maxJobsRefusalOf("9007199254740992")).toBe(
                "--max-jobs must be a whole number of at least 1, got '9007199254740992'."
            );
            expect(maxJobsRefusalOf("99999999999999999999999")).toBe(
                "--max-jobs must be a whole number of at least 1, got '99999999999999999999999'."
            );
        });

        test("anything but plain digits is refused, the forms Number() would read as a whole number included", () =>
        {
            for (const rawValue of ["1.5", "1.0", "1e3", "0x10", "0b1", "+1", "01", " 1", "1 ", "1_000", "Infinity", "NaN", "abc", ""])
            {
                expect(maxJobsRefusalOf(rawValue)).toBe(`--max-jobs must be a whole number of at least 1, got '${rawValue}'.`);
            }
        });

        test("digits from other scripts are refused, so only ASCII digits count", () =>
        {
            for (const rawValue of ["\u0661", "\uFF11", "\u0967"])
            {
                expect(maxJobsRefusalOf(rawValue)).toBe(`--max-jobs must be a whole number of at least 1, got '${rawValue}'.`);
            }
        });

        test("the refused value is sanitised for the echo", () =>
        {
            const recording = recordingParser(markSanitised);
            const message = refusalOf(recording, (parser) => parser.positiveWholeNumber("max-jobs", "5\x1b[2J"));

            expect(recording.sanitisedTexts).toEqual(["5\x1b[2J"]);
            expect(message).toBe("--max-jobs must be a whole number of at least 1, got '[sanitised:5\x1b[2J]'.");
            expect(maxJobsRefusalOf("5\x1b[2J")).toBe("--max-jobs must be a whole number of at least 1, got '5[2J'.");
        });

        test("the message names the option it was asked about", () =>
        {
            expect(refusalOf(recordingParser(), (parser) => parser.positiveWholeNumber("workers", "0"))).toBe(
                "--workers must be a whole number of at least 1, got '0'."
            );
        });
    });

    describe("maxSeconds (--max-seconds)", () =>
    {
        test("an absent option is null, so the worker runs without a time limit", () =>
        {
            expect(recordingParser().parser.maxSeconds(undefined)).toBeNull();
        });

        test("1 second and the longest whole number of seconds a timer can arm are accepted", () =>
        {
            const parser = recordingParser().parser;

            expect(MAXIMUM_SECONDS).toBe(2_147_483);
            expect(parser.maxSeconds("1")).toBe(1);
            expect(parser.maxSeconds(String(MAXIMUM_SECONDS))).toBe(MAXIMUM_SECONDS);
            // The worker arms the limit in milliseconds, which still fits.
            expect(MAXIMUM_SECONDS * 1000).toBeLessThanOrEqual(QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS);
        });

        test("a second past the timer's ceiling is refused by the ceiling, naming the most allowed and the value given", () =>
        {
            expect(maxSecondsRefusalOf(String(MAXIMUM_SECONDS + 1))).toBe(
                `--max-seconds can be at most ${MAXIMUM_SECONDS} (about 24 days), the longest a timer can arm, ` +
                `got ${MAXIMUM_SECONDS + 1}.`
            );
        });

        test("the largest safe integer is a whole number, so it is refused by the ceiling", () =>
        {
            expect(maxSecondsRefusalOf(String(Number.MAX_SAFE_INTEGER))).toBe(
                `--max-seconds can be at most ${MAXIMUM_SECONDS} (about 24 days), the longest a timer can arm, ` +
                `got ${Number.MAX_SAFE_INTEGER}.`
            );
        });

        test("zero, negative, fractional, non-numeric and past-2^53 values are refused as not whole numbers, before the ceiling is looked at", () =>
        {
            for (const rawValue of ["0", "-1", "1.5", "NaN", "Infinity", "9007199254740992", ""])
            {
                expect(maxSecondsRefusalOf(rawValue)).toBe(
                    `--max-seconds must be a whole number of at least 1, got '${rawValue}'.`
                );
            }
        });
    });
});
