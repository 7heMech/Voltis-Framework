import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { Instant } from "@voltis/modules/DateTime/Instant";
import { LogValueNormaliser } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import type { NormalisedLogRecord, SerialisedException } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogRecordWriter } from "@voltis/modules/Logging/LogRecordWriter";
import { LogSecretMasker } from "@voltis/modules/Logging/Masking/LogSecretMasker";
import { createTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The step that turns a record a log call made into the record every
 * transport receives. It is the one place a record's values are put in
 * their plain form and its secrets hidden, so a transport or a formatter
 * an application wrote cannot receive a value the masking rules hide.
 * This file pins what a written record holds, that the record as it was
 * logged stays reachable and unchanged, and that a failure while masking
 * writes nothing of the record's contents.
 */

const HIDDEN = LogSecretMasker.HIDDEN_VALUE;

function maskingWriter(): LogRecordWriter
{
    return LogRecordWriter.masking(LogSecretMasker.withDefaultRules());
}

/** A masker whose every call throws, standing in for a fault inside the masking code. */
class FailingSecretMasker extends LogSecretMasker
{
    public constructor(private readonly failure: unknown)
    {
        super({ namedFields: [], fieldsContaining: [], masksSecretsInText: false });
    }

    public override maskRecord(_record: NormalisedLogRecord): NormalisedLogRecord
    {
        throw this.failure;
    }
}

describe("LogRecordWriter", () => {
    describe("what a written record holds", () => {
        test("the level, the level's name, the channel and the timestamp of the record as it was logged", () => {
            const timestamp = Instant.fromIso("2026-12-08T09:30:00.000Z");
            const logged = createTestLogRecord({ level: LogLevel.WARN, channel: "Billing", timestamp: timestamp });
            const record = maskingWriter().write(logged);

            expect(record.level).toBe(LogLevel.WARN);
            expect(record.levelName).toBe(logged.levelName);
            expect(record.channel).toBe("Billing");
            expect(record.timestamp).toBe(timestamp);
        });

        test("each context and extra value in the plain form a log writes", () => {
            class Money
            {
                public readonly pence = 450;
            }

            const record = maskingWriter().write(createTestLogRecord({
                context: { when: new Date(0), price: new Money(), count: 2n ** 64n, missing: undefined },
                extra: { memory: { rss: 1024 }, seen: new Set([1, 2]) },
            }));

            expect(record.context).toEqual({
                when: "1970-01-01T00:00:00.000Z",
                price: { "@class": "Money", pence: 450 },
                count: "18446744073709551616",
                missing: "[undefined]",
            });
            expect(record.extra).toEqual({ memory: { rss: 1024 }, seen: { "@class": "Set", values: [1, 2] } });
        });

        test("an error as its name, message and stack frames, recognised as an error", () => {
            const record = maskingWriter().write(createTestLogRecord({ context: { error: new RangeError("out of range") } }));
            const writtenError = record.context["error"];

            expect(LogValueNormaliser.isSerialisedException(writtenError)).toBe(true);
            expect((writtenError as SerialisedException).name).toBe("RangeError");
            expect((writtenError as SerialisedException).message).toBe("out of range");
            expect(writtenError).not.toBeInstanceOf(Error);
        });

        test("exactly the fields a transport reads, and no others", () => {
            const record = maskingWriter().write(createTestLogRecord());

            expect(Object.keys(record).sort()).toEqual(
                ["asLogged", "channel", "context", "extra", "level", "levelName", "message", "timestamp"]
            );
        });
    });

    describe("masking", () => {
        test("hides the secrets in the context, the extra and the message", () => {
            const record = maskingWriter().write(createTestLogRecord({
                message: "login failed: password=hunter2",
                context: { token: "tok_1", user: { newPassword: "hunter2", name: "Ada" } },
                extra: { authorization: "Bearer abc.def.ghi", requestId: "r-1" },
            }));

            expect(record.message).toBe(`login failed: password=${HIDDEN}`);
            expect(record.context).toEqual({ token: HIDDEN, user: { newPassword: HIDDEN, name: "Ada" } });
            expect(record.extra).toEqual({ authorization: HIDDEN, requestId: "r-1" });
        });

        test("hides the secrets an error carries, in its message and its log details", () => {
            const error = Object.assign(new Error("401 from https://api:s3cret@pay.example"), {
                config: { headers: { Authorization: "Bearer abc.def.ghi" } },
            });
            const writtenError = maskingWriter().write(createTestLogRecord({ context: { error: error } })).context["error"] as SerialisedException;

            expect(writtenError.message).toBe(`401 from https://api:${HIDDEN}@pay.example`);
            expect(writtenError.properties).toEqual({ config: { headers: { Authorization: HIDDEN } } });
        });

        test("uses the rules of the masker it was given, not the defaults", () => {
            const writer = LogRecordWriter.masking(new LogSecretMasker({
                namedFields: ["pin"],
                fieldsContaining: [],
                masksSecretsInText: false,
            }));
            const record = writer.write(createTestLogRecord({
                message: "password=hunter2",
                context: { pin: "1234", token: "tok_1" },
            }));

            expect(record.message).toBe("password=hunter2");
            expect(record.context).toEqual({ pin: HIDDEN, token: "tok_1" });
        });

        test("withoutMasking() writes every value readable and hides nothing", () => {
            const record = LogRecordWriter.withoutMasking().write(createTestLogRecord({
                message: "login failed: password=hunter2",
                context: { token: "tok_1", when: new Date(0) },
                extra: { authorization: "Bearer abc.def.ghi" },
            }));

            expect(record.message).toBe("login failed: password=hunter2");
            expect(record.context).toEqual({ token: "tok_1", when: "1970-01-01T00:00:00.000Z" });
            expect(record.extra).toEqual({ authorization: "Bearer abc.def.ghi" });
        });

        test("maskText() hides the secrets written inside text under the same rules a record's message is masked by", () => {
            expect(maskingWriter().maskText("login failed: password=hunter2")).toBe(`login failed: password=${HIDDEN}`);
        });

        test("maskText() follows the rules of the masker it was given, and leaves text alone without one", () => {
            const textMaskingOff = LogRecordWriter.masking(new LogSecretMasker({
                namedFields: ["pin"],
                fieldsContaining: [],
                masksSecretsInText: false,
            }));

            expect(textMaskingOff.maskText("password=hunter2")).toBe("password=hunter2");
            expect(LogRecordWriter.withoutMasking().maskText("password=hunter2")).toBe("password=hunter2");
        });
    });

    describe("the record as it was logged", () => {
        test("asLogged() hands back the very record that was written from, holding the live values", () => {
            const thrown = new Error("boom");
            const logged = createTestLogRecord({ context: { error: thrown, token: "tok_1" } });
            const record = maskingWriter().write(logged);

            expect(record.asLogged()).toBe(logged);
            expect(record.asLogged().context["error"]).toBe(thrown);
            expect(record.asLogged().context["token"]).toBe("tok_1");
        });

        test("writing does not change it, even when it is frozen", () => {
            const context = Object.freeze({ token: "tok_1", nested: Object.freeze({ password: "hunter2" }) });
            const logged: LogRecord = Object.freeze(createTestLogRecord({ message: "token=abc123", context: context }));

            maskingWriter().write(logged);

            expect(logged.message).toBe("token=abc123");
            expect(logged.context).toBe(context);
            expect(context).toEqual({ token: "tok_1", nested: { password: "hunter2" } });
        });

        test("is not part of the record when the record is serialised or copied by its values", () => {
            const record = maskingWriter().write(createTestLogRecord({ context: { token: "tok_1", note: "kept" } }));
            const serialised = JSON.stringify({ ...record, timestamp: null });

            expect(serialised).not.toContain("asLogged");
            expect(serialised).not.toContain("tok_1");
            expect(JSON.parse(serialised).context).toEqual({ token: HIDDEN, note: "kept" });
        });

        test("a copy of the written record made by spreading it still reaches the logged record", () => {
            const logged = createTestLogRecord();
            const copy = { ...maskingWriter().write(logged), message: "another message" };

            expect(copy.asLogged()).toBe(logged);
        });

        test("each write of one record gives a new written record over the same logged one", () => {
            const logged = createTestLogRecord({ context: { token: "tok_1" } });
            const writer = maskingWriter();
            const first = writer.write(logged);
            const second = writer.write(logged);

            expect(first).not.toBe(second);
            expect(first.context).toEqual(second.context);
            expect(first.asLogged()).toBe(second.asLogged());
        });
    });

    describe("a value that cannot be read", () => {
        test("is written as a placeholder naming the failure, and the rest of the record is written", () => {
            const hostile = Object.defineProperty({}, "explosive", {
                enumerable: true,
                get: function(): never { throw new Error("getter failed"); },
            });
            const record = maskingWriter().write(createTestLogRecord({ context: { hostile: hostile, token: "tok_1", note: "kept" } }));

            expect(record.context["note"]).toBe("kept");
            expect(record.context["token"]).toBe(HIDDEN);
            expect(JSON.stringify(record.context["hostile"])).toContain("[Unreadable: ");
        });
    });

    describe("a failure while masking", () => {
        let consoleErrorSpy: ReturnType<typeof spyOn>;
        let reportedFailures: unknown[][];

        beforeEach(() => {
            reportedFailures = [];
            consoleErrorSpy = spyOn(console, "error").mockImplementation((...report: unknown[]) => {
                reportedFailures.push(report);
            });
        });

        afterEach(() => {
            consoleErrorSpy.mockRestore();
        });

        test("writes the record with a fixed message and no context or extra, so no unmasked value is written", () => {
            const writer = LogRecordWriter.masking(new FailingSecretMasker(new Error("masker fault")));
            const record = writer.write(createTestLogRecord({
                level: LogLevel.ERROR,
                channel: "Billing",
                message: "password=hunter2",
                context: { token: "tok_1" },
                extra: { authorization: "Bearer abc.def.ghi" },
            }));

            expect(record.message).toBe(LogRecordWriter.MASKING_FAILED_MESSAGE);
            expect(record.context).toEqual({});
            expect(record.extra).toEqual({});
            expect(record.level).toBe(LogLevel.ERROR);
            expect(record.channel).toBe("Billing");
            expect(JSON.stringify({ ...record, timestamp: null })).not.toMatch(/hunter2|tok_1|abc\.def\.ghi/u);
        });

        test("reports the failure once on the error output, naming the record's channel and level, with the failure itself", () => {
            const failure = new Error("masker fault");

            LogRecordWriter.masking(new FailingSecretMasker(failure)).write(createTestLogRecord({ level: LogLevel.WARN, channel: "Billing" }));

            expect(reportedFailures).toHaveLength(1);
            expect(String(reportedFailures[0]?.[0])).toContain("Masking a log record failed (channel='Billing', level=WARN)");
            expect(reportedFailures[0]?.[1]).toBe(failure);
        });

        test("the report on the error output holds none of the record's values", () => {
            LogRecordWriter.masking(new FailingSecretMasker(new Error("masker fault"))).write(createTestLogRecord({
                message: "password=hunter2",
                context: { token: "tok_1" },
            }));

            expect(String(reportedFailures[0]?.[0])).not.toMatch(/hunter2|tok_1/u);
        });

        test.each([
            ["a string", "a thrown string"],
            ["null", null],
            ["undefined", undefined],
            ["an object", { code: "E1" }],
        ])("does not throw when what the masker threw is %s", (_kind, thrown) => {
            const record = LogRecordWriter.masking(new FailingSecretMasker(thrown)).write(createTestLogRecord({ context: { token: "tok_1" } }));

            expect(record.message).toBe(LogRecordWriter.MASKING_FAILED_MESSAGE);
            expect(record.context).toEqual({});
        });

        test("the record as it was logged is still reachable, so a later look can find what failed", () => {
            const logged = createTestLogRecord({ context: { token: "tok_1" } });
            const record = LogRecordWriter.masking(new FailingSecretMasker(new Error("masker fault"))).write(logged);

            expect(record.asLogged()).toBe(logged);
        });

        test("no failure is reported when masking succeeds", () => {
            maskingWriter().write(createTestLogRecord({ context: { token: "tok_1" } }));

            expect(reportedFailures).toEqual([]);
        });
    });
});
