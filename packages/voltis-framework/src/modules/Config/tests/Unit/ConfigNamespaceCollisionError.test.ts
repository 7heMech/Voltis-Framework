import { describe, expect, test } from "bun:test";
import { ConfigNamespaceCollisionError } from "@voltis/modules/Config/ConfigNamespaceCollisionError";

describe("ConfigNamespaceCollisionError", () => {
    test("extends the native Error so instanceof Error holds", () => {
        const error = new ConfigNamespaceCollisionError("calendar", "config/calendar.ts");

        expect(error).toBeInstanceOf(Error);
        expect(error).toBeInstanceOf(ConfigNamespaceCollisionError);
    });

    test("sets its name to 'ConfigNamespaceCollisionError' so logs identify it by type", () => {
        const error = new ConfigNamespaceCollisionError("calendar", "config/calendar.ts");

        expect(error.name).toBe("ConfigNamespaceCollisionError");
    });

    test("exposes the duplicate namespace as a typed public property", () => {
        const error = new ConfigNamespaceCollisionError("calendar", "config/calendar.ts");

        expect(error.namespace).toBe("calendar");
    });

    test("exposes the first registration source as a typed public property so callers can report it", () => {
        const error = new ConfigNamespaceCollisionError("calendar", "config/calendar.ts");

        expect(error.registeredBy).toBe("config/calendar.ts");
    });

    test("includes the first registration source in the message so the developer knows where to look", () => {
        const error = new ConfigNamespaceCollisionError(
            "calendar",
            "modules/Calendar/CalendarModule.ts (config() hook)"
        );

        expect(error.message).toContain("calendar");
        expect(error.message).toContain("modules/Calendar/CalendarModule.ts (config() hook)");
        expect(error.message).toContain("must be unique");
    });
});
