import { describe, expect, test } from "bun:test";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";

describe("ExceptionReport", () => {
    describe("factory methods — level and suppression", () => {
        test("error() produces a non-suppressed report at error level", () => {
            const report = ExceptionReport.error("Payment gateway timeout.");

            expect(report.isSuppressed).toBe(false);
            expect(report.level).toBe("error");
        });

        test("warn() produces a non-suppressed report at warn level", () => {
            const report = ExceptionReport.warn("Degraded service path taken.");

            expect(report.isSuppressed).toBe(false);
            expect(report.level).toBe("warn");
        });

        test("info() produces a non-suppressed report at info level", () => {
            const report = ExceptionReport.info("Expected client-error path.");

            expect(report.isSuppressed).toBe(false);
            expect(report.level).toBe("info");
        });

        test("suppress() produces a suppressed report — logging is explicitly opted out", () => {
            const report = ExceptionReport.suppress();

            expect(report.isSuppressed).toBe(true);
        });

        test("only suppress() sets isSuppressed = true", () => {
            expect(ExceptionReport.error("x").isSuppressed).toBe(false);
            expect(ExceptionReport.warn("x").isSuppressed).toBe(false);
            expect(ExceptionReport.info("x").isSuppressed).toBe(false);
            expect(ExceptionReport.suppress().isSuppressed).toBe(true);
        });
    });

    describe("factory methods — message", () => {
        test("message is preserved exactly as provided", () => {
            expect(ExceptionReport.error("Payment failed.").message).toBe("Payment failed.");
            expect(ExceptionReport.warn("Rate limit approaching.").message).toBe("Rate limit approaching.");
            expect(ExceptionReport.info("User exceeded quota.").message).toBe("User exceeded quota.");
        });

        test("message on suppress() is an empty string (not meaningful — suppress has no log)", () => {
            // suppress() has no log to write, so the message is irrelevant —
            // but the contract is that it returns an ExceptionReport and the
            // property must exist without throwing.
            expect(typeof ExceptionReport.suppress().message).toBe("string");
        });
    });

    describe("factory methods — context", () => {
        test("context defaults to an empty object when not provided", () => {
            expect(ExceptionReport.error("msg").context).toEqual({});
            expect(ExceptionReport.warn("msg").context).toEqual({});
            expect(ExceptionReport.info("msg").context).toEqual({});
        });

        test("context is preserved when provided", () => {
            const ctx = { orderId: "ord_123", userId: 42 };
            const report = ExceptionReport.error("Order failed.", ctx);

            expect(report.context).toEqual(ctx);
        });

        test("context reference is the same object passed in — no defensive copy", () => {
            const ctx = { key: "value" };
            const report = ExceptionReport.warn("msg", ctx);

            expect(report.context).toBe(ctx);
        });

        test("context can contain nested values", () => {
            const ctx = { error: "msg", metadata: { attempt: 3, service: "payments" } };
            const report = ExceptionReport.error("Retries exhausted.", ctx);

            expect(report.context).toEqual(ctx);
        });
    });

    describe("instances", () => {
        test("every factory returns an ExceptionReport instance", () => {
            expect(ExceptionReport.error("x")).toBeInstanceOf(ExceptionReport);
            expect(ExceptionReport.warn("x")).toBeInstanceOf(ExceptionReport);
            expect(ExceptionReport.info("x")).toBeInstanceOf(ExceptionReport);
            expect(ExceptionReport.suppress()).toBeInstanceOf(ExceptionReport);
        });

        test("each factory call produces a distinct instance", () => {
            const a = ExceptionReport.error("same");
            const b = ExceptionReport.error("same");

            expect(a).not.toBe(b);
        });
    });
});
