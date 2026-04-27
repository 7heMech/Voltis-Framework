import { describe, expect, test } from "bun:test";
import { ConfigKeyMissingError } from "@voltis/modules/Config/ConfigKeyMissingError";

describe("ConfigKeyMissingError", () => {
    test("extends the native Error so instanceof Error holds (regression: stack handling relies on this)", () => {
        const error = new ConfigKeyMissingError("app.name");

        expect(error).toBeInstanceOf(Error);
        expect(error).toBeInstanceOf(ConfigKeyMissingError);
    });

    test("sets its name to 'ConfigKeyMissingError' so banners and logs identify it by type, not by message", () => {
        const error = new ConfigKeyMissingError("database.connections.default");

        expect(error.name).toBe("ConfigKeyMissingError");
    });

    test("exposes the offending key as a typed public property for catch-blocks", () => {
        const error = new ConfigKeyMissingError("database.connections.default");

        expect(error.key).toBe("database.connections.default");
    });

    test("includes the missing key inside the human-readable message", () => {
        const error = new ConfigKeyMissingError("app.name");

        expect(error.message).toContain("app.name");
        expect(error.message).toContain("missing");
    });

    test("treats an empty key as a valid (if unusual) argument and surfaces it in the message", () => {
        const error = new ConfigKeyMissingError("");

        expect(error.key).toBe("");
        expect(error.message).toContain("''");
    });
});
