import { describe, expect, test } from "bun:test";
import {
    controllerActionReferenceBrand,
    isControllerActionReference,
} from "@voltis/modules/Http/Controllers/ControllerActionReference";
import { Controller } from "@voltis/modules/Http/Controllers/Controller";

class ExampleController extends Controller
{
    public index(): void
    {
        // no-op
    }
}

describe("ControllerActionReference", () => {
    describe("controllerActionReferenceBrand", () => {
        test("is a symbol produced by Symbol.for so identity is stable across imports", () => {
            expect(typeof controllerActionReferenceBrand).toBe("symbol");
            expect(Symbol.for("voltis.controller-action-reference")).toBe(controllerActionReferenceBrand);
        });
    });

    describe("isControllerActionReference guard", () => {
        test("returns true for an object carrying the brand symbol with value true", () => {
            const branded = {
                [controllerActionReferenceBrand]: true,
                controllerClass: ExampleController,
                methodName: "index",
            };

            expect(isControllerActionReference(branded)).toBe(true);
        });

        test("returns false for a plain object with controllerClass and methodName but no brand", () => {
            const unbranded = {
                controllerClass: ExampleController,
                methodName: "index",
            };

            expect(isControllerActionReference(unbranded)).toBe(false);
        });

        test("returns false for primitives, null, undefined, and functions", () => {
            expect(isControllerActionReference(null)).toBe(false);
            expect(isControllerActionReference(undefined)).toBe(false);
            expect(isControllerActionReference(42)).toBe(false);
            expect(isControllerActionReference("string")).toBe(false);
            expect(isControllerActionReference(true)).toBe(false);
            expect(isControllerActionReference(() => {})).toBe(false);
        });

        test("returns false when the brand property is present but not strictly true", () => {
            const partial = {
                [controllerActionReferenceBrand]: false as const,
                controllerClass: ExampleController,
                methodName: "index",
            };

            expect(isControllerActionReference(partial)).toBe(false);
        });
    });
});
