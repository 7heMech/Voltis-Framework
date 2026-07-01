import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { writeExceptionReport } from "@voltis/modules/Http/ExceptionHandling/writeExceptionReport";
import {
    ensureTestLoggerBootstrapped,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";

ensureTestLoggerBootstrapped();

function makeContext(path: string = "/test", method: string = "GET"): Context
{
    return testContext(new Request(`https://voltis.test${path}`, { method }));
}

describe("writeExceptionReport", () => {
    describe("suppressed report", () => {
        test("writes nothing when the report is suppressed", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeExceptionReport(ExceptionReport.suppress(), makeContext());

                await flushTestLogger();
                expect(installed.transport.records()).toHaveLength(0);
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("log level mapping", () => {
        test("error report writes at ERROR level", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeExceptionReport(ExceptionReport.error("Payment gateway timeout."), makeContext());

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.ERROR);
                expect(records[0]?.message).toBe("Payment gateway timeout.");
            }
            finally
            {
                installed.restore();
            }
        });

        test("warn report writes at WARN level", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeExceptionReport(ExceptionReport.warn("Degraded service path."), makeContext());

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.WARN);
                expect(records[0]?.message).toBe("Degraded service path.");
            }
            finally
            {
                installed.restore();
            }
        });

        test("info report writes at INFO level", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeExceptionReport(ExceptionReport.info("Expected client-error path."), makeContext());

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.INFO);
                expect(records[0]?.message).toBe("Expected client-error path.");
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("log channel", () => {
        test("always writes to the HTTP channel", async () => {
            const installed = installCapturingLogger();

            try
            {
                writeExceptionReport(ExceptionReport.error("test"), makeContext());

                await flushTestLogger();
                expect(installed.transport.records()[0]?.channel).toBe("HTTP");
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("request context enrichment", () => {
        test("adds method and url from the request to every log entry", async () => {
            const installed = installCapturingLogger();

            try
            {
                const context = makeContext("/api/orders", "POST");
                writeExceptionReport(ExceptionReport.error("Failed."), context);

                await flushTestLogger();
                const record = installed.transport.records()[0];
                expect(record?.context.method).toBe("POST");
                expect(record?.context.url).toBe("/api/orders");
            }
            finally
            {
                installed.restore();
            }
        });

        test("url includes the query string when present", async () => {
            const installed = installCapturingLogger();

            try
            {
                const context = testContext(
                    new Request("https://voltis.test/search?q=voltis&page=2")
                );
                writeExceptionReport(ExceptionReport.error("Failed."), context);

                await flushTestLogger();
                expect(installed.transport.records()[0]?.context.url).toBe("/search?q=voltis&page=2");
            }
            finally
            {
                installed.restore();
            }
        });

        test("merges the report's own context with the request method and url", async () => {
            const installed = installCapturingLogger();

            try
            {
                const context = makeContext("/orders/ord_123", "DELETE");
                const report = ExceptionReport.error(
                    "Order delete failed.",
                    { orderId: "ord_123", reason: "item_locked" }
                );
                writeExceptionReport(report, context);

                await flushTestLogger();
                const record = installed.transport.records()[0];
                expect(record?.context.method).toBe("DELETE");
                expect(record?.context.url).toBe("/orders/ord_123");
                expect(record?.context.orderId).toBe("ord_123");
                expect(record?.context.reason).toBe("item_locked");
            }
            finally
            {
                installed.restore();
            }
        });

        test("method and url are present even when the report has no custom context", async () => {
            const installed = installCapturingLogger();

            try
            {
                const context = makeContext("/health", "GET");
                writeExceptionReport(ExceptionReport.warn("Degraded."), context);

                await flushTestLogger();
                const record = installed.transport.records()[0];
                expect(record?.context.method).toBe("GET");
                expect(record?.context.url).toBe("/health");
            }
            finally
            {
                installed.restore();
            }
        });
    });
});
