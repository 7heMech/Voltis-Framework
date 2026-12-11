import { describe, expect, test } from "bun:test";
import { bindController } from "#voltis/modules/Http/Controllers/ControllerBinder";
import { Controller } from "#voltis/modules/Http/Controllers/Controller";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Router } from "#voltis/modules/Http/Routing/Router";
import type { RouteHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";

class ExampleController extends Controller
{
    public index(): HttpResponse
    {
        return new HttpResponse();
    }
}

describe("Router handler validation at registration time", () => {
    describe("invalid handlers", () => {
        test("throws when a GET handler is undefined (common controller-method-typo symptom)", () => {
            const router = new Router();

            expect(() => {
                router.get("/foo", undefined as unknown as RouteHandler);
            }).toThrow(/Route handler for GET \/foo is undefined/);
        });

        test("throws when a POST handler is null", () => {
            const router = new Router();

            expect(() => {
                router.post("/foo", null as unknown as RouteHandler);
            }).toThrow(/Route handler for POST \/foo is null/);
        });

        test("throws when the handler is a non-function, non-reference value like a plain object", () => {
            const router = new Router();

            expect(() => {
                router.get("/foo", {} as unknown as RouteHandler);
            }).toThrow(/must be a function or a bound controller action reference/);
        });
    });

    describe("valid handlers", () => {
        test("accepts a plain function handler", () => {
            const router = new Router();

            expect(() => {
                router.get("/foo", (context) => context.response.empty());
            }).not.toThrow();
        });

        test("accepts a bound controller action reference", () => {
            const router = new Router();
            const boundController = bindController(ExampleController);

            expect(() => {
                router.get("/foo", boundController.index);
            }).not.toThrow();
        });
    });
});
