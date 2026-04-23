import { describe, expect, test } from "bun:test";
import { Controller } from "@voltis/modules/Http/Controllers/Controller";

describe("Controller", () => {
    test("can be subclassed", () => {
        class ExampleController extends Controller
        {
            public index(): string
            {
                return "hello";
            }
        }

        const controllerInstance = new ExampleController();

        expect(controllerInstance).toBeInstanceOf(Controller);
        expect(controllerInstance.index()).toBe("hello");
    });

    test("is a constructable class (used as a DI token)", () => {
        class ExampleController extends Controller {}

        expect(typeof ExampleController).toBe("function");
        expect(typeof ExampleController.prototype).toBe("object");
    });
});
