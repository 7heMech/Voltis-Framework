import { describe, expect, test } from "bun:test";
import { bindController } from "#voltis/modules/Http/Controllers/ControllerBinder";
import {
    isControllerActionReference,
} from "#voltis/modules/Http/Controllers/ControllerActionReference";
import { Controller } from "#voltis/modules/Http/Controllers/Controller";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";

class SampleController extends Controller
{
    public index(): HttpResponse
    {
        return new HttpResponse();
    }

    public show(): HttpResponse
    {
        return new HttpResponse();
    }
}

describe("ControllerBinder", () => {
    describe("bindController proxy", () => {
        test("returns a ControllerActionReference when a valid method name is accessed", () => {
            const bound = bindController(SampleController);

            const indexReference = bound.index;

            expect(isControllerActionReference(indexReference)).toBe(true);
            expect(indexReference.controllerClass).toBe(SampleController);
            expect(indexReference.methodName).toBe("index");
        });

        test("produces distinct references for different methods", () => {
            const bound = bindController(SampleController);

            expect(bound.index.methodName).toBe("index");
            expect(bound.show.methodName).toBe("show");
        });
    });

    describe("disallowed string keys", () => {
        test.each([
            ["constructor"],
            ["prototype"],
            ["__proto__"],
            ["name"],
            ["length"],
            ["apply"],
            ["bind"],
            ["call"],
            ["toString"],
            ["valueOf"],
        ])("throws when the disallowed property '%p' is accessed", (disallowedKey) => {
            const bound = bindController(SampleController) as unknown as Record<string, unknown>;

            expect(() => bound[disallowedKey]).toThrow(
                new RegExp(`'${disallowedKey}' on 'SampleController' is not a valid controller action reference`)
            );
        });
    });

    describe("naming the controller in the disallowed-key error", () => {
        test("names a controller by its own static displayName when a minifier has mangled its class name", () => {
            class InvoiceController extends Controller
            {
                public static readonly displayName = "InvoiceController";
            }

            // A minifier renames class identifiers but leaves string literals alone: the
            // bundled controller reports a mangled `.name` such as `a`, and only its
            // displayName still reads as the class it was written as.
            Object.defineProperty(InvoiceController, "name", { value: "a" });
            expect(InvoiceController.name).toBe("a");

            const bound = bindController(InvoiceController) as unknown as Record<string, unknown>;

            expect(() => bound["constructor"]).toThrow(
                "Property 'constructor' on 'InvoiceController' is not a valid controller action reference."
            );
        });

        test("names a controller without its own displayName by its class name, never by a displayName inherited from its base controller", () => {
            // Statics are inherited, so every subclass can see the base's displayName;
            // only a displayName the controller declares itself may name it.
            abstract class ApiController extends Controller
            {
                public static readonly displayName = "ApiController";
            }

            class InvoiceController extends ApiController {}

            const bound = bindController(InvoiceController) as unknown as Record<string, unknown>;

            expect(() => bound["constructor"]).toThrow(
                "Property 'constructor' on 'InvoiceController' is not a valid controller action reference."
            );
        });
    });

    describe("non-method string keys (typos)", () => {
        test("returns undefined (does not throw) for a non-method string key — regression for Promise.resolve compatibility", () => {
            const bound = bindController(SampleController) as unknown as Record<string, unknown>;

            expect(bound["indx"]).toBeUndefined();
        });

        test("returns undefined for the 'then' key so Promise.resolve(boundController) does not reject", async () => {
            const bound = bindController(SampleController) as unknown as Record<string, unknown>;

            expect(bound["then"]).toBeUndefined();

            await expect(Promise.resolve(bound)).resolves.toBe(bound);
        });

        test("returning a bound controller from an async function resolves without throwing", async () => {
            const bound = bindController(SampleController);

            const resolved = await (async (): Promise<typeof bound> => bound)();

            expect(resolved).toBe(bound);
        });
    });

    describe("symbol keys", () => {
        test("Symbol.toPrimitive, Symbol.toStringTag, and Node inspect symbol access returns undefined (no throw)", () => {
            const bound = bindController(SampleController) as unknown as Record<symbol, unknown>;

            expect(bound[Symbol.toPrimitive]).toBeUndefined();
            expect(bound[Symbol.toStringTag]).toBeUndefined();
            expect(bound[Symbol.for("nodejs.util.inspect.custom")]).toBeUndefined();
        });

        test("isControllerActionReference returns false for a bound controller (symbol brand access returns undefined)", () => {
            const bound = bindController(SampleController);

            expect(isControllerActionReference(bound)).toBe(false);
        });
    });
});
