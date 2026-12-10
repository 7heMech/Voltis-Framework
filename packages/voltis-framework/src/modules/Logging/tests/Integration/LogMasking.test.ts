import { describe, expect, test } from "bun:test";

import type { FormatterContract } from "@voltis/modules/Logging/Contracts/FormatterContract";
import type { ProcessorContract } from "@voltis/modules/Logging/Contracts/ProcessorContract";
import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { ImmediateWriteOutcome } from "@voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { LogValueNormaliser } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import { Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord, WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogRecordWriter } from "@voltis/modules/Logging/LogRecordWriter";
import { LogSecretMasker } from "@voltis/modules/Logging/Masking/LogSecretMasker";
import { AbstractTransport } from "@voltis/modules/Logging/Transports/AbstractTransport";
import { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Masking through the logger as a whole: a log call in, and what each
 * transport is handed out. The logger writes a record once, before the
 * first transport, so that a transport or a formatter an application
 * wrote receives the same masked values as the built-in ones and cannot
 * skip the masking. This file pins that on the queued path and the
 * synchronous one, that the values a log call passed are never changed,
 * and that a transport can still reach the live objects when it asks.
 */

const HIDDEN = LogSecretMasker.HIDDEN_VALUE;

function loggerWith(transports: readonly TransportContract[], processors: readonly ProcessorContract[] = []): Logger
{
    return new Logger({
        minimumLevel: LogLevel.DEBUG,
        defaultChannel: "app",
        transports: transports,
        processors: processors,
        queueMaxSize: 1_000,
    });
}

/** A transport an application wrote from the contract alone, which serialises each record's fields itself. */
class SerialisingTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel = LogLevel.DEBUG;
    public readonly bubble: boolean = true;
    public readonly lines: string[] = [];
    public readonly errorsReadFromLoggedRecords: unknown[] = [];

    public handle(record: WrittenLogRecord): Promise<void>
    {
        this.serialise(record);
        return Promise.resolve();
    }

    public writeImmediately(record: WrittenLogRecord): ImmediateWriteOutcome
    {
        this.serialise(record);

        return ImmediateWriteOutcome.Written;
    }

    private serialise(record: WrittenLogRecord): void
    {
        this.lines.push(JSON.stringify({ message: record.message, context: record.context, extra: record.extra }));
        this.errorsReadFromLoggedRecords.push(record.asLogged().context["error"]);
    }

    public flush(): Promise<void>
    {
        return Promise.resolve();
    }

    public close(): Promise<void>
    {
        return Promise.resolve();
    }
}

/** A formatter an application wrote, which escapes nothing and lays the record's values out itself. */
class KeyValueFormatter implements FormatterContract
{
    public readonly escapesUnsafeCharacters: boolean = false;

    public format(record: WrittenLogRecord): string
    {
        return `${record.message} ${JSON.stringify(record.context)}`;
    }
}

class LineCollectingTransport extends AbstractTransport
{
    public readonly lines: string[] = [];

    protected override writeFormattedRecord(_record: WrittenLogRecord, formattedLine: string): Promise<void>
    {
        this.lines.push(formattedLine);
        return Promise.resolve();
    }

    protected override writeFormattedRecordImmediately(
        _record: WrittenLogRecord,
        formattedLine: string
    ): ImmediateWriteOutcome
    {
        this.lines.push(formattedLine);

        return ImmediateWriteOutcome.Written;
    }
}

describe("Masking through the logger (integration)", () => {
    describe("a logger no logging config has been applied to", () => {
        test("hides secrets with the rules a new app starts with, on the queued path", async () => {
            const transport = new CapturingTransport();
            const logger = loggerWith([transport]);

            logger.info("login failed: password=hunter2", { token: "tok_1", user: { newPassword: "hunter2", name: "Ada" } });
            await logger.flush();

            expect(transport.writtenRecords()).toHaveLength(1);
            expect(transport.writtenRecords()[0]?.message).toBe(`login failed: password=${HIDDEN}`);
            expect(transport.writtenRecords()[0]?.context).toEqual({ token: HIDDEN, user: { newPassword: HIDDEN, name: "Ada" } });
        });

        test("hides them on the synchronous path a fatal record takes, before the call returns", () => {
            const transport = new CapturingTransport();
            const logger = loggerWith([transport]);

            logger.fatal("crashed with Bearer eyJhbGciOi.payload.sig", { authorization: "Basic dXNlcjpwYXNz" });

            expect(transport.writtenRecords()).toHaveLength(1);
            expect(transport.writtenRecords()[0]?.message).toBe(`crashed with Bearer ${HIDDEN}`);
            expect(transport.writtenRecords()[0]?.context).toEqual({ authorization: HIDDEN });
        });

        test("hides them on a named channel as on the default one, and the record keeps its channel and level", async () => {
            const transport = new CapturingTransport();
            const logger = loggerWith([transport]);

            logger.channel("Billing").warn("charge refused", { apiKey: "sk_live_1" });
            await logger.flush();

            expect(transport.writtenRecords()[0]?.channel).toBe("Billing");
            expect(transport.writtenRecords()[0]?.level).toBe(LogLevel.WARN);
            expect(transport.writtenRecords()[0]?.context).toEqual({ apiKey: HIDDEN });
        });
    });

    describe("one written record for every transport", () => {
        test("each transport is handed the very same written record on the queued path", async () => {
            const first = new CapturingTransport();
            const second = new CapturingTransport();
            const logger = loggerWith([first, second]);

            logger.info("order placed", { token: "tok_1" });
            await logger.flush();

            expect(first.writtenRecords()[0]).toBeDefined();
            expect(second.writtenRecords()[0]).toBe(first.writtenRecords()[0]);
        });

        test("each transport is handed the very same written record on the synchronous path", () => {
            const first = new CapturingTransport();
            const second = new CapturingTransport();
            const logger = loggerWith([first, second]);

            logger.fatal("crashed", { token: "tok_1" });

            expect(first.writtenRecords()[0]).toBeDefined();
            expect(second.writtenRecords()[0]).toBe(first.writtenRecords()[0]);
        });

        test("each record of many is masked, in the order it was logged", async () => {
            const transport = new CapturingTransport();
            const logger = loggerWith([transport]);

            for (let orderNumber = 0; orderNumber < 200; orderNumber += 1)
            {
                logger.info(`order ${orderNumber}`, { orderNumber: orderNumber, token: `tok_${orderNumber}` });
            }

            await logger.flush();

            expect(transport.writtenRecords().map((record) => record.context["orderNumber"])).toEqual(
                Array.from({ length: 200 }, (_unused, orderNumber) => orderNumber)
            );
            expect(transport.writtenRecords().every((record) => record.context["token"] === HIDDEN)).toBe(true);
        });
    });

    describe("a transport and a formatter an application wrote", () => {
        test("a transport written from the contract alone, serialising the fields itself, writes no secret", async () => {
            const transport = new SerialisingTransport();
            const logger = loggerWith([transport]);
            const failure = Object.assign(new Error("401 from https://api:s3cret@pay.example"), {
                headers: { Authorization: "Bearer abc.def.ghi" },
            });

            logger.error("payment refused: token=abc123", { card: { token: "tok_1", last4: "4242" }, error: failure });
            await logger.flush();

            expect(transport.lines).toHaveLength(1);
            expect(transport.lines[0]).not.toMatch(/abc123|tok_1|s3cret|abc\.def\.ghi/u);

            const line = JSON.parse(transport.lines[0] ?? "{}");

            expect(line.message).toBe(`payment refused: token=${HIDDEN}`);
            expect(line.context.card).toEqual({ token: HIDDEN, last4: "4242" });
            expect(line.context.error.message).toBe(`401 from https://api:${HIDDEN}@pay.example`);
            expect(line.context.error.properties).toEqual({ headers: { Authorization: HIDDEN } });
        });

        test("a formatter that escapes nothing itself, on a transport over the shared base, writes no secret", async () => {
            const transport = new LineCollectingTransport({ formatter: new KeyValueFormatter() });
            const logger = loggerWith([transport]);

            logger.info("reset sent\nto ada: token=abc123", { resetToken: "kept by the lenient default", password: "hunter2" });
            logger.fatal("crashed: password=hunter2", { secret: "s1" });
            await logger.flush();

            expect(transport.lines).toEqual([
                `crashed: password=${HIDDEN} {"secret":"${HIDDEN}"}`,
                `reset sent\\nto ada: token=${HIDDEN} {"resetToken":"kept by the lenient default","password":"${HIDDEN}"}`,
            ]);
        });

        test("a transport reaches the Error that was thrown through asLogged(), while the written record holds its plain form", async () => {
            const transport = new SerialisingTransport();
            const capture = new CapturingTransport();
            const logger = loggerWith([transport, capture]);
            const thrown = new RangeError("out of range");

            logger.error("failed", { error: thrown });
            await logger.flush();

            expect(transport.errorsReadFromLoggedRecords).toEqual([thrown]);
            expect(transport.errorsReadFromLoggedRecords[0]).toBe(thrown);
            expect(capture.writtenRecords()[0]?.context["error"]).not.toBeInstanceOf(Error);
            expect(LogValueNormaliser.isSerialisedException(capture.writtenRecords()[0]?.context["error"])).toBe(true);
        });
    });

    describe("what a log call passed", () => {
        test("is not changed by masking: the caller's own object still holds its values", async () => {
            const transport = new CapturingTransport();
            const logger = loggerWith([transport]);
            const credentials = { token: "tok_1", nested: { password: "hunter2" }, headers: ["Cookie", "sid=abc123"] };

            logger.info("signing in", credentials);
            await logger.flush();

            expect(credentials).toEqual({ token: "tok_1", nested: { password: "hunter2" }, headers: ["Cookie", "sid=abc123"] });
            expect(transport.writtenRecords()[0]?.context["token"]).toBe(HIDDEN);
        });

        test("reaches a processor as it was logged, and what a processor adds is masked like the rest", async () => {
            const valuesSeenByProcessor: unknown[] = [];
            const processor: ProcessorContract = {
                process: function(record: LogRecord): LogRecord
                {
                    valuesSeenByProcessor.push(record.context["token"]);
                    record.extra["authorization"] = "Bearer abc.def.ghi";
                    record.extra["tenant"] = "acme";

                    return record;
                },
            };
            const transport = new CapturingTransport();
            const logger = loggerWith([transport], [processor]);

            logger.info("order placed", { token: "tok_1" });
            await logger.flush();

            expect(valuesSeenByProcessor).toEqual(["tok_1"]);
            expect(transport.writtenRecords()[0]?.extra).toEqual({ authorization: HIDDEN, tenant: "acme" });
        });

        test("is what the capturing transport's records() holds, beside the masked form in writtenRecords()", async () => {
            const transport = new CapturingTransport();
            const logger = loggerWith([transport]);
            const thrown = new Error("boom");

            logger.error("failed", { token: "tok_1", error: thrown });
            await logger.flush();

            expect(transport.records()[0]?.context).toEqual({ token: "tok_1", error: thrown });
            expect(transport.records()[0]).toBe(transport.writtenRecords()[0]?.asLogged());
        });
    });

    describe("setRecordWriter", () => {
        test("a writer without masking makes every value reach the transports as it was logged, in its plain form", async () => {
            const transport = new CapturingTransport();
            const logger = loggerWith([transport]).setRecordWriter(LogRecordWriter.withoutMasking());

            logger.info("login failed: password=hunter2", { token: "tok_1", when: new Date(0) });
            await logger.flush();

            expect(transport.writtenRecords()[0]?.message).toBe("login failed: password=hunter2");
            expect(transport.writtenRecords()[0]?.context).toEqual({ token: "tok_1", when: "1970-01-01T00:00:00.000Z" });
        });

        test("a writer with other rules replaces the default ones for the records written after it is set", async () => {
            const transport = new CapturingTransport();
            const logger = loggerWith([transport]);

            logger.fatal("before", { pin: "1234", token: "tok_1" });
            logger.setRecordWriter(LogRecordWriter.masking(new LogSecretMasker({
                namedFields: ["pin"],
                fieldsContaining: [],
                masksSecretsInText: false,
            })));
            logger.fatal("after", { pin: "1234", token: "tok_1" });

            expect(transport.writtenRecords().map((record) => record.context)).toEqual([
                { pin: "1234", token: HIDDEN },
                { pin: HIDDEN, token: "tok_1" },
            ]);
        });

        test("returns the logger, as the logger's other setters do", () => {
            const logger = loggerWith([]);

            expect(logger.setRecordWriter(LogRecordWriter.withoutMasking())).toBe(logger);
        });
    });

    describe("a transport's minimum level", () => {
        test("a record below it is not handed to that transport, and the others still receive it masked", async () => {
            const errorsOnly = new CapturingTransport();
            const everything = new CapturingTransport();

            Object.defineProperty(errorsOnly, "minimumLevel", { value: LogLevel.ERROR });

            const logger = loggerWith([errorsOnly, everything]);

            logger.info("order placed", { token: "tok_1" });
            await logger.flush();

            expect(errorsOnly.writtenRecords()).toEqual([]);
            expect(everything.writtenRecords()[0]?.context).toEqual({ token: HIDDEN });
        });
    });
});
