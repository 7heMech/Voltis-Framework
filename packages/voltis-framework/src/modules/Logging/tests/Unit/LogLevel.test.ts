import { describe, expect, test } from "bun:test";

import { LogLevel, logLevelName, parseLogLevelName } from "#voltis/modules/Logging/LogLevel";

describe("LogLevel", () => {
    describe("numeric ordering", () => {
        test("severity is monotonically increasing from SILENT to FATAL", () => {
            // The level gate compares `record.level >= effectiveMinimum`, so the
            // numeric ordering is part of the public contract — every transport
            // and the Logger itself depend on it.
            expect(LogLevel.SILENT).toBe(0);
            expect(LogLevel.DEBUG).toBeGreaterThan(LogLevel.SILENT);
            expect(LogLevel.INFO).toBeGreaterThan(LogLevel.DEBUG);
            expect(LogLevel.NOTICE).toBeGreaterThan(LogLevel.INFO);
            expect(LogLevel.WARN).toBeGreaterThan(LogLevel.NOTICE);
            expect(LogLevel.ERROR).toBeGreaterThan(LogLevel.WARN);
            expect(LogLevel.FATAL).toBeGreaterThan(LogLevel.ERROR);
        });
    });

    describe("logLevelName", () => {
        test("returns the upper-case canonical name for every level", () => {
            expect(logLevelName(LogLevel.SILENT)).toBe("SILENT");
            expect(logLevelName(LogLevel.DEBUG)).toBe("DEBUG");
            expect(logLevelName(LogLevel.INFO)).toBe("INFO");
            expect(logLevelName(LogLevel.NOTICE)).toBe("NOTICE");
            expect(logLevelName(LogLevel.WARN)).toBe("WARN");
            expect(logLevelName(LogLevel.ERROR)).toBe("ERROR");
            expect(logLevelName(LogLevel.FATAL)).toBe("FATAL");
        });
    });

    describe("parseLogLevelName", () => {
        test("parses lowercase user-facing input to the numeric LogLevel", () => {
            // `LogLevelInput` is the `Lowercase<LogLevelName>` shape userland
            // writes in `config/logging.ts:level`. The parser maps that to the
            // numeric form the rest of the framework deals in.
            expect(parseLogLevelName("debug")).toBe(LogLevel.DEBUG);
            expect(parseLogLevelName("info")).toBe(LogLevel.INFO);
            expect(parseLogLevelName("notice")).toBe(LogLevel.NOTICE);
            expect(parseLogLevelName("warn")).toBe(LogLevel.WARN);
            expect(parseLogLevelName("error")).toBe(LogLevel.ERROR);
            expect(parseLogLevelName("fatal")).toBe(LogLevel.FATAL);
            expect(parseLogLevelName("silent")).toBe(LogLevel.SILENT);
        });

        test("accepts upper-case and mixed-case input — config errors should not block on capitalisation", () => {
            expect(parseLogLevelName("INFO")).toBe(LogLevel.INFO);
            expect(parseLogLevelName("Warn")).toBe(LogLevel.WARN);
            expect(parseLogLevelName("FaTaL")).toBe(LogLevel.FATAL);
        });

        test("throws an error listing every valid level when the input is unknown", () => {
            // Lists every valid level so the userland error message is
            // self-documenting; a typo in `config/logging.ts` should tell the
            // developer exactly what the alternatives are.
            expect(() => parseLogLevelName("verbose")).toThrow(
                /Unknown log level 'verbose'\. Valid levels are: silent, debug, info, notice, warn, error, fatal/u
            );
        });

        test("rejects empty string with the same message format", () => {
            expect(() => parseLogLevelName("")).toThrow(/Unknown log level/u);
        });
    });
});
