import { describe, expect, test } from "bun:test";
import { ConfigNamespaceCollisionError } from "@voltis/modules/Config/ConfigNamespaceCollisionError";

describe("ConfigNamespaceCollisionError", () => {
    test("extends the native Error so instanceof Error holds", () => {
        const error = new ConfigNamespaceCollisionError("calendar");

        expect(error).toBeInstanceOf(Error);
        expect(error).toBeInstanceOf(ConfigNamespaceCollisionError);
    });

    test("sets its name to 'ConfigNamespaceCollisionError' so logs identify it by type", () => {
        const error = new ConfigNamespaceCollisionError("calendar");

        expect(error.name).toBe("ConfigNamespaceCollisionError");
    });

    test("exposes the duplicate namespace as a typed public property", () => {
        const error = new ConfigNamespaceCollisionError("calendar");

        expect(error.namespace).toBe("calendar");
    });

    test("explains that top-level config namespaces must be unique", () => {
        const error = new ConfigNamespaceCollisionError("calendar");

        expect(error.message).toContain("calendar");
        expect(error.message).toContain("already been registered");
        expect(error.message).toContain("must be unique");
    });
});
