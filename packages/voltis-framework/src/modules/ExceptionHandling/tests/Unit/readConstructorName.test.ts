import { describe, expect, test } from "bun:test";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";

describe("readConstructorName", () => {
    describe("priority: displayName > name > '<anonymous>'", () => {
        test("returns the class name for a standard named class", () => {
            class MyExceptionHandler {}

            expect(readConstructorName(MyExceptionHandler)).toBe("MyExceptionHandler");
        });

        test("returns displayName when it is set — takes priority over name", () => {
            class MangledClass {}
            (MangledClass as unknown as { displayName: string }).displayName = "ValidationExceptionHandler";

            // Even though the class name is MangledClass, displayName wins.
            expect(readConstructorName(MangledClass)).toBe("ValidationExceptionHandler");
        });

        test("falls back to name when displayName is absent", () => {
            class ConcreteHandler {}

            expect(readConstructorName(ConcreteHandler)).toBe("ConcreteHandler");
        });

        test("an INHERITED displayName is ignored — a subclass without its own reports its real class name, not its base's label", () => {
            // Regression: statics are inherited, so before the own-property
            // check every subclass that never declared a displayName
            // surfaced its abstract base's label in diagnostics (e.g. two
            // conflicting userland handlers both reported as their shared
            // base in DuplicateExceptionMappingError).
            class AbstractHandlerBase
            {
                public static readonly displayName: string = "AbstractHandlerBase";
            }

            class AuditHandler extends AbstractHandlerBase {}

            expect(readConstructorName(AuditHandler)).toBe("AuditHandler");
        });

        test("a subclass's OWN displayName still wins over both its name and the inherited one", () => {
            class AbstractHandlerBase
            {
                public static readonly displayName: string = "AbstractHandlerBase";
            }

            class MangledSubclass extends AbstractHandlerBase
            {
                public static override readonly displayName: string = "RetryHandler";
            }

            expect(readConstructorName(MangledSubclass)).toBe("RetryHandler");
        });

        test("returns '<anonymous>' when the object has neither displayName nor name", () => {
            // Plain object literal — no .name property.
            expect(readConstructorName({ })).toBe("<anonymous>");
        });

        test("returns '<anonymous>' for null", () => {
            expect(readConstructorName(null)).toBe("<anonymous>");
        });

        test("returns '<anonymous>' for undefined", () => {
            expect(readConstructorName(undefined)).toBe("<anonymous>");
        });

        test("minification scenario — single-letter .name but descriptive .displayName", () => {
            // Minifiers rename classes to short identifiers. Simulate that by
            // crafting a function whose .name is a single letter, then set
            // displayName. The diagnostic message should use displayName.
            function a() {}
            (a as unknown as { displayName: string }).displayName = "AuditExceptionHandler";

            expect(readConstructorName(a)).toBe("AuditExceptionHandler");
        });
    });

    describe("named functions and arrow functions", () => {
        test("returns the function name for a plain named function", () => {
            function myHandler() {}

            expect(readConstructorName(myHandler)).toBe("myHandler");
        });

        test("does not throw for an arrow function (may return name or '<anonymous>')", () => {
            const arrowFn = () => {};

            // The exact value depends on whether the runtime populates .name
            // from the variable binding — what matters is it never throws.
            expect(() => readConstructorName(arrowFn)).not.toThrow();
            expect(typeof readConstructorName(arrowFn)).toBe("string");
        });
    });

    describe("always returns a string", () => {
        test("returns a string for any input", () => {
            for (const input of [null, undefined, 42, "string", true, {}, [], () => {}])
            {
                expect(typeof readConstructorName(input)).toBe("string");
            }
        });

        test("returns '<anonymous>' rather than throwing when reading a name throws: a name getter, or a revoked proxy", () => {
            // Regression: the name is read while another failure is being
            // handled, and a getter that threw here became a second failure.
            class NameGetterThrows
            {
                public static get displayName(): string
                {
                    throw new Error("displayName getter refused");
                }
            }

            const { proxy, revoke } = Proxy.revocable(function revoked() {}, {});

            revoke();

            expect(readConstructorName(NameGetterThrows)).toBe("<anonymous>");
            expect(readConstructorName(proxy)).toBe("<anonymous>");
        });
    });
});
