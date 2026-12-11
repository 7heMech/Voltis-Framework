import { describe, expect, test } from "bun:test";
import {
    EnvValidationError,
    type EnvValidationIssue,
} from "#voltis/modules/Config/Env/EnvValidationError";

describe("EnvValidationError", () => {
    test("extends the native Error so it can be caught as an Error in generic handlers", () => {
        const error = new EnvValidationError([
            { variableName: "APP_PORT", message: "expected a number" },
        ]);

        expect(error).toBeInstanceOf(Error);
        expect(error).toBeInstanceOf(EnvValidationError);
    });

    test("sets its name to 'EnvValidationError' so banners and logs identify it by type", () => {
        const error = new EnvValidationError([
            { variableName: "APP_PORT", message: "expected a number" },
        ]);

        expect(error.name).toBe("EnvValidationError");
    });

    test("exposes the issues array as a readonly public property for programmatic inspection", () => {
        const issues: EnvValidationIssue[] = [
            { variableName: "APP_PORT", message: "expected a number" },
            { variableName: "APP_DEBUG", message: "expected boolean" },
        ];

        const error = new EnvValidationError(issues);

        expect(error.issues).toEqual(issues);
    });

    test("formats the message with the singular 'issue' for a single failing variable", () => {
        const error = new EnvValidationError([
            { variableName: "APP_PORT", message: "expected a number, received \"abc\"" },
        ]);

        expect(error.message).toContain("(1 issue)");
        expect(error.message).toContain("  - APP_PORT: expected a number, received \"abc\"");
    });

    test("formats the message with the plural 'issues' for multiple failing variables", () => {
        const error = new EnvValidationError([
            { variableName: "APP_PORT", message: "expected a number" },
            { variableName: "APP_DEBUG", message: "expected boolean" },
        ]);

        expect(error.message).toContain("(2 issues)");
    });

    test("lists every failing variable in the message, one per line, with a leading dash for readability", () => {
        // Voltis intentionally aggregates every failing env variable so developers
        // fix them all in one pass instead of running the app once per missing var.
        const error = new EnvValidationError([
            { variableName: "APP_PORT", message: "expected a number" },
            { variableName: "APP_DEBUG", message: "expected boolean" },
            { variableName: "APP_ENV", message: "expected one of [...]" },
        ]);

        expect(error.message).toContain("  - APP_PORT: expected a number");
        expect(error.message).toContain("  - APP_DEBUG: expected boolean");
        expect(error.message).toContain("  - APP_ENV: expected one of [...]");
    });

    test("handles an empty issue list by reporting 0 issues and an empty body (defensive edge case)", () => {
        const error = new EnvValidationError([]);

        expect(error.message).toContain("(0 issues)");
        expect(error.issues).toEqual([]);
    });
});
