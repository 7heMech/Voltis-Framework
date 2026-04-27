import { describe, expect, test } from "bun:test";
import { EnvAccessError } from "@voltis/modules/Config/EnvAccessError";

describe("EnvAccessError", () => {
    test("extends the native Error so it can be caught as an Error in generic handlers", () => {
        const error = new EnvAccessError("APP_PORT");

        expect(error).toBeInstanceOf(Error);
        expect(error).toBeInstanceOf(EnvAccessError);
    });

    test("sets its name to 'EnvAccessError' so it is distinguishable in logs and error banners", () => {
        const error = new EnvAccessError("APP_PORT");

        expect(error.name).toBe("EnvAccessError");
    });

    test("exposes the variable name that triggered the access as a typed public property", () => {
        const error = new EnvAccessError("APP_PORT");

        expect(error.variableName).toBe("APP_PORT");
    });

    test("includes the variable name in the message so the developer can locate the offending call", () => {
        const error = new EnvAccessError("DATABASE_URL");

        expect(error.message).toContain("DATABASE_URL");
    });

    test("explains WHERE env() is legal (env.schema.ts and config/*.ts) to guide the developer to the fix", () => {
        const error = new EnvAccessError("APP_PORT");

        expect(error.message).toContain("env.schema.ts");
        expect(error.message).toContain("config/*.ts");
    });

    test("suggests config() as the runtime alternative so the message is actionable", () => {
        const error = new EnvAccessError("APP_PORT");

        expect(error.message).toContain("config()");
    });
});
