import { describe, expect, test } from "bun:test";

import { LoggerError } from "@voltis/modules/Logging/Errors/LoggerError";

describe("LoggerError", () => {
    test("is a subclass of Error so userland can `catch (error: Error)`", () => {
        const loggerError = new LoggerError("boom");

        expect(loggerError).toBeInstanceOf(Error);
        expect(loggerError).toBeInstanceOf(LoggerError);
    });

    test("preserves the message verbatim", () => {
        const loggerError = new LoggerError("invalid log level 'verbose'");

        expect(loggerError.message).toBe("invalid log level 'verbose'");
    });

    test("sets `name` to 'LoggerError' so toString() and stack output is identifiable", () => {
        const loggerError = new LoggerError("boom");

        expect(loggerError.name).toBe("LoggerError");
        expect(String(loggerError)).toBe("LoggerError: boom");
    });
});
