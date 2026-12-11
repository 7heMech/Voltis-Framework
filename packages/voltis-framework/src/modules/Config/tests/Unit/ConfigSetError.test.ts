import { describe, expect, test } from "bun:test";
import { ConfigSetError } from "#voltis/modules/Config/ConfigSetError";

describe("ConfigSetError", () => {
    test("extends the native Error so instanceof Error holds", () => {
        const error = new ConfigSetError("app.port.secure", "app.port");

        expect(error).toBeInstanceOf(Error);
        expect(error).toBeInstanceOf(ConfigSetError);
    });

    test("sets its name to 'ConfigSetError' so logs identify it by type", () => {
        const error = new ConfigSetError("app.port.secure", "app.port");

        expect(error.name).toBe("ConfigSetError");
    });

    test("exposes the attempted key and blocked path as typed public properties", () => {
        const error = new ConfigSetError("app.port.secure", "app.port");

        expect(error.key).toBe("app.port.secure");
        expect(error.blockedPath).toBe("app.port");
    });

    test("points developers to the explicit overwrite option in the message", () => {
        const error = new ConfigSetError("app.port.secure", "app.port");

        expect(error.message).toContain("{ overwrite: true }");
    });
});
