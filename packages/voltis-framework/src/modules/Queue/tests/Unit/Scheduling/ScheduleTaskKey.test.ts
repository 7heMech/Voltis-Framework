import { describe, expect, test } from "bun:test";

import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { JobPayloadValue } from "@voltis/modules/Job/Types/JobPayloadValue";
import type { QueuedWorkKind } from "@voltis/modules/Job/Types/QueuedWorkKind";
import { ScheduleTaskKey } from "@voltis/modules/Queue/Scheduling/Internal/ScheduleTaskKey";
import { ScheduleOccurrences } from "@voltis/modules/Queue/Scheduling/ScheduleOccurrences";
import type { QueueableWork } from "@voltis/modules/Queue/Types/QueueableWork";
import type { ResolvedJobOptions } from "@voltis/modules/Queue/Types/ResolvedJobOptions";

/**
 * `ScheduleTaskKey`, the key a schedule entry's record is kept under in
 * the store: every worker works out the same key for the same entry,
 * which is what lets one worker's claim of a run stop every other
 * worker queueing it, and an entry that changes in what makes it the
 * one it is gets a new key, so it starts afresh rather than inheriting
 * a record that described another schedule.
 *
 * What makes an entry the one it is: its kind, its job's class key, its
 * connection, its expression, its time zone and its payload, the
 * payload's keys sorted so the order it was written in never matters.
 * The key is a SHA-256 of those, as hexadecimal; one of the framework's
 * own entries carries a `voltis:` prefix, which no application's bare
 * hash can.
 */

const OPTIONS: ResolvedJobOptions = {
    connection: "database",
    queue: "default",
    delayMs: 0,
    maxAttempts: 3,
    timeoutMs: null,
    backoff: { kind: "fixed", everyMs: 1_000 },
    onLeaseLost: LeaseLost.Retry,
    runOnce: false,
};

const REPORT_WORK: QueueableWork = {
    kind: "job",
    classKey: "modules/Reports/Application/Jobs/CompileReportJob.ts#CompileReportJob",
    className: "CompileReportJob",
    encodedPayload: { audience: "board", copies: 2 },
    options: OPTIONS,
};

const DAILY_IN_LONDON = new ScheduleOccurrences("0 9 * * *", "Europe/London");

const BARE_HASH = /^[0-9a-f]{64}$/u;

/** What an entry's work is made of, as a case varies it. */
type WorkVariation = {
    readonly kind?: QueuedWorkKind;
    readonly classKey?: string;
    readonly className?: string;
    readonly encodedPayload?: JobPayloadValue;
    readonly options?: Partial<ResolvedJobOptions>;
};

/** The report entry's work, with `variation` over it. */
function workWith(variation: WorkVariation = {}): QueueableWork
{
    return {
        kind: variation.kind ?? REPORT_WORK.kind,
        classKey: variation.classKey ?? REPORT_WORK.classKey,
        className: variation.className ?? REPORT_WORK.className,
        encodedPayload: variation.encodedPayload === undefined ? REPORT_WORK.encodedPayload : variation.encodedPayload,
        options: { ...OPTIONS, ...variation.options },
    };
}

/** The key of the report entry, with `variation` over its work, read in `occurrences`. */
function keyOf(variation: WorkVariation = {}, occurrences: ScheduleOccurrences = DAILY_IN_LONDON): string
{
    return ScheduleTaskKey.of(workWith(variation), occurrences);
}

/** A SHA-256 of `text`, as hexadecimal. */
function sha256Of(text: string): string
{
    return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

describe("the key is a stable hash of what makes an entry the one it is", () =>
{
    test("an application's entry is keyed by a bare SHA-256, as 64 hexadecimal digits", () =>
    {
        expect(keyOf()).toMatch(BARE_HASH);
    });

    test("the key of a given entry never changes, since a store keeps records under it across deployments", () =>
    {
        // Pinned to its value: a change to how the key is worked out gives
        // every deployed entry a new key, so each starts afresh, its missed
        // run not caught up and its old record left behind. Such a change
        // must be made on purpose, never by accident.
        expect(keyOf()).toBe("dd28c24e7aa432fdc8e94b0213a31934b25b659d5317a138348b58b4ed697d86");
        expect(keyOf()).toBe(sha256Of(JSON.stringify([
            "job",
            "modules/Reports/Application/Jobs/CompileReportJob.ts#CompileReportJob",
            "database",
            // The expression goes in by its canonical form, so it is keyed by
            // when it comes due rather than by how it is written.
            "minutes=0|hours=9|months=*|days=every",
            "Europe/London",
            { audience: "board", copies: 2 },
        ])));
    });

    test("two workers work out the same key for the same entry, from separately built values", () =>
    {
        const firstWorker = ScheduleTaskKey.of(workWith(), new ScheduleOccurrences("0 9 * * *", "Europe/London"));
        const secondWorker = ScheduleTaskKey.of(
            workWith({ encodedPayload: { audience: "board", copies: 2 } }),
            new ScheduleOccurrences("0 9 * * *", "Europe/London")
        );

        expect(secondWorker).toBe(firstWorker);
    });

    test.each([
        ["its kind", { kind: "listener" }, DAILY_IN_LONDON],
        ["its job's class key", { classKey: "modules/Reports/Application/Jobs/ArchiveReportJob.ts#ArchiveReportJob" }, DAILY_IN_LONDON],
        ["its connection, so the same entry on another connection is another entry", { options: { connection: "reports" } }, DAILY_IN_LONDON],
        ["its expression", {}, new ScheduleOccurrences("0 10 * * *", "Europe/London")],
        ["its time zone", {}, new ScheduleOccurrences("0 9 * * *", "Europe/Dublin")],
        ["a payload value", { encodedPayload: { audience: "board", copies: 3 } }, DAILY_IN_LONDON],
        ["a payload number written as a string", { encodedPayload: { audience: "board", copies: "2" } }, DAILY_IN_LONDON],
        ["a payload with one key fewer", { encodedPayload: { audience: "board" } }, DAILY_IN_LONDON],
        ["no payload at all", { encodedPayload: null }, DAILY_IN_LONDON],
    ] as const)("changing %s gives another key", (_label, variation, occurrences) =>
    {
        expect(keyOf(variation as WorkVariation, occurrences)).not.toBe(keyOf());
    });

    test.each([
        ["its queue", { queue: "reports" }],
        ["its number of attempts", { maxAttempts: 9 }],
        ["its delay", { delayMs: 60_000 }],
        ["its timeout", { timeoutMs: 30_000 }],
        ["its backoff", { backoff: { kind: "exponential", fromMs: 1_000, upToMs: 60_000 } }],
        ["what becomes of it when its lease is lost", { onLeaseLost: LeaseLost.Fail }],
    ] as const)("changing %s keeps the key: the entry is the same one, queued with other options", (_label, options) =>
    {
        expect(keyOf({ options: options as Partial<ResolvedJobOptions> })).toBe(keyOf());
    });

    test.each([
        ["with every weekday listed", "0 9 * * 0-6"],
        ["with leading zeros", "00 09 * * *"],
        ["with its spacing changed", "  0   9 * * *  "],
        ["with every month named", "0 9 * JAN-DEC *"],
        ["with every day of the month listed", "0 9 1-31 * *"],
    ])("the expression written otherwise, %s, keeps the key: it comes due at the same times", (_label, expression) =>
    {
        expect(keyOf({}, new ScheduleOccurrences(expression, "Europe/London"))).toBe(keyOf());
    });

    test("changing the class's name alone keeps the key: a worker finds the class by its key, never its name", () =>
    {
        expect(keyOf({ className: "RenamedForLogs" })).toBe(keyOf());
    });
});

describe("the payload's keys are sorted, so the order a payload was written in never makes another entry", () =>
{
    test("the same data with its keys in another order has the same key", () =>
    {
        expect(keyOf({ encodedPayload: { copies: 2, audience: "board" } })).toBe(keyOf());
    });

    test("keys are sorted at every depth, inside nested objects and inside objects held in lists", () =>
    {
        const written = { report: { sections: [{ title: "Q3", pages: 4 }], owner: { name: "Finance", id: 7 } }, region: "EMEA" };
        const reordered = { region: "EMEA", report: { owner: { id: 7, name: "Finance" }, sections: [{ pages: 4, title: "Q3" }] } };

        expect(keyOf({ encodedPayload: reordered })).toBe(keyOf({ encodedPayload: written }));
    });

    test("the order of a list is kept: a list is data in order, not a set", () =>
    {
        expect(keyOf({ encodedPayload: { regions: ["EMEA", "APAC"] } }))
            .not.toBe(keyOf({ encodedPayload: { regions: ["APAC", "EMEA"] } }));
    });

    test("keys that look like numbers, which an object always lists first, still never make the written order matter", () =>
    {
        expect(keyOf({ encodedPayload: { "10": "ten", "2": "two", b: "bee", a: "ay" } }))
            .toBe(keyOf({ encodedPayload: { a: "ay", "2": "two", b: "bee", "10": "ten" } }));
    });

    test("negative zero and zero are one value, as JSON writes them", () =>
    {
        expect(keyOf({ encodedPayload: { offset: -0 } })).toBe(keyOf({ encodedPayload: { offset: 0 } }));
    });

    test("text is hashed as given: a precomposed é and an e with a combining accent are two payloads", () =>
    {
        expect(keyOf({ encodedPayload: { title: "café" } })).not.toBe(keyOf({ encodedPayload: { title: "café" } }));
    });

    test("a payload holding emoji and text outside the Basic Multilingual Plane hashes, and as itself", () =>
    {
        const withEmoji = keyOf({ encodedPayload: { title: "Quarterly \u{1F4C8}" } });

        expect(withEmoji).toMatch(BARE_HASH);
        expect(withEmoji).not.toBe(keyOf({ encodedPayload: { title: "Quarterly \u{1F4C9}" } }));
    });

    test("bare values at the top of a payload are kept as they are", () =>
    {
        expect(keyOf({ encodedPayload: "board" })).not.toBe(keyOf({ encodedPayload: ["board"] }));
        expect(keyOf({ encodedPayload: true })).not.toBe(keyOf({ encodedPayload: "true" }));
    });

    // Regression: sorting into a plain object assigned an own `__proto__`
    // key as the object's prototype, so `{"__proto__": {...}}` hashed as
    // `{}`. The payload codec refuses such keys today; the key keeps them
    // whatever reaches it.
    test("an own __proto__ key is kept and hashed as data, never set as a prototype, at the top and nested", () =>
    {
        const withOwnProtoKey = JSON.parse('{"__proto__": {"audience": "board"}}') as { readonly [key: string]: never };
        const nestedOwnProtoKey = JSON.parse('{"filters": {"__proto__": {"audience": "board"}}}') as { readonly [key: string]: never };

        expect(Object.hasOwn(withOwnProtoKey, "__proto__")).toBe(true);
        expect(keyOf({ encodedPayload: withOwnProtoKey })).not.toBe(keyOf({ encodedPayload: {} }));
        expect(keyOf({ encodedPayload: nestedOwnProtoKey })).not.toBe(keyOf({ encodedPayload: { filters: {} } }));
        expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    });
});

describe("fields cannot run into one another", () =>
{
    test("text moved from one field into the next is another entry, since each field is quoted on its own", () =>
    {
        const splitOneWay = ScheduleTaskKey.of(
            workWith({ classKey: "modules/A.ts#A", options: { connection: "b,c" } }),
            DAILY_IN_LONDON
        );
        const splitTheOtherWay = ScheduleTaskKey.of(
            workWith({ classKey: "modules/A.ts#A\",\"b", options: { connection: "c" } }),
            DAILY_IN_LONDON
        );

        expect(splitOneWay).not.toBe(splitTheOtherWay);
    });

    test("a payload whose text spells out the next field is still another entry", () =>
    {
        expect(keyOf({ encodedPayload: "board\"]" })).not.toBe(keyOf({ encodedPayload: "board" }));
    });
});

describe("one of the framework's own entries is keyed apart from every application's", () =>
{
    test("a framework entry's key is its hash under the voltis: prefix", () =>
    {
        const frameworkKey = keyOf({ kind: "framework", classKey: "voltis#PruneFinishedJobsJob", encodedPayload: null });

        expect(frameworkKey).toMatch(/^voltis:[0-9a-f]{64}$/u);
        expect(frameworkKey).toBe(`voltis:${sha256Of(JSON.stringify([
            "framework",
            "voltis#PruneFinishedJobsJob",
            "database",
            "minutes=0|hours=9|months=*|days=every",
            "Europe/London",
            null,
        ]))}`);
    });

    test("an application's entry never carries the prefix, whatever its class key or payload holds", () =>
    {
        const applicationKeys = [
            keyOf({ classKey: "voltis#PruneFinishedJobsJob", encodedPayload: null }),
            keyOf({ classKey: "voltis:" }),
            keyOf({ encodedPayload: "voltis:" }),
            keyOf({ kind: "listener" }),
        ];

        for (const applicationKey of applicationKeys)
        {
            expect(applicationKey).toMatch(BARE_HASH);
        }
    });

    test("the same entry as one of the framework's and as an application's job has two keys, not one prefixed", () =>
    {
        const asFramework = keyOf({ kind: "framework" });
        const asApplication = keyOf();

        expect(asFramework).not.toBe(`voltis:${asApplication}`);
    });
});
