import { describe, expect, test } from "bun:test";
import type { Context } from "#voltis/modules/Http/Context";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import type { RoutePlainHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { RequestValidation } from "#voltis/modules/Validation/Request/RequestValidation";
import { v } from "#voltis/modules/Validation/Helpers/v";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createJsonRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * A request whose body or query string holds a key that would change an
 * object's prototype, through the real `HttpKernel`: the refusal must
 * reach the client as the negotiated 400 `unsafe_input_key` before the
 * handler finishes, whichever reader met it first, telling the client
 * which key and which part of the request without echoing where in the
 * input it sat, and leaving `Object.prototype` untouched. `tryJson()`
 * must not turn the refusal into a branch the handler answers.
 *
 * The guard's rules and every reader's refusal are pinned in
 * `Inputs/Unit/RequestInputPrototypeKeys.test.ts`; this file pins only
 * the wiring that turns them into the rendered response.
 */

class CreateItemRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title: v.string().required(),
        });
    }
}

type DispatchResult = {
    readonly response: Response;
    readonly handlerCompleted: boolean;
};

type ErrorBody = {
    readonly code: string;
    readonly message: string;
};

async function dispatch(context: Context): Promise<DispatchResult>
{
    const router = new Router();
    let handlerCompleted = false;

    const rawJsonHandler: RoutePlainHandler = async (handlerContext) => {
        const parsed = await handlerContext.request.json<Record<string, unknown>>();
        handlerCompleted = true;
        return handlerContext.response.json({ received: parsed });
    };

    const validatedHandler: RoutePlainHandler = async (handlerContext) => {
        const validated = await handlerContext.request.validate(CreateItemRequest);
        handlerCompleted = true;
        return handlerContext.response.json(validated);
    };

    const tryJsonHandler: RoutePlainHandler = async (handlerContext) => {
        const result = await handlerContext.request.tryJson<Record<string, unknown>>();
        handlerCompleted = true;

        if (result.isError())
        {
            return handlerContext.response.json({ fallback: true });
        }

        return handlerContext.response.json({ received: result.value });
    };

    const queryHandler: RoutePlainHandler = async (handlerContext) => {
        const page = handlerContext.request.query.get("page");
        handlerCompleted = true;
        return handlerContext.response.json({ page: page });
    };

    router.post("/raw", rawJsonHandler);
    router.post("/validated", validatedHandler);
    router.post("/try", tryJsonHandler);
    router.get("/search", queryHandler);
    router.compile(createTestServiceContainer());

    const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null);

    const response = await kernel.handle(context);

    return { response: response, handlerCompleted: handlerCompleted };
}

function postContext(path: string, body: string, contentType: string = "application/json"): Context
{
    return createJsonRequestContext(path, {
        method: "POST",
        body: body,
        headers: { "Content-Type": contentType },
    });
}

async function expectUnsafeInputKeyJson(response: Response): Promise<ErrorBody>
{
    expect(response.status).toBe(HttpStatus.BAD_REQUEST);

    const errorBody = await response.json() as ErrorBody;
    expect(errorBody.code).toBe("unsafe_input_key");

    return errorBody;
}

function expectObjectPrototypeUntouched(): void
{
    expect(({} as Record<string, unknown>)["isAdmin"]).toBeUndefined();
}

describe("Unsafe input keys through the kernel", () => {
    test("a well-formed body dispatches normally, constructor and prototype keys included: the fixture's sanity check", async () => {
        const { response, handlerCompleted } = await dispatch(postContext("/raw", '{"title": "Launch", "constructor": "Event", "prototype": "draft"}'));

        expect(response.status).toBe(HttpStatus.OK);
        expect(handlerCompleted).toBe(true);
        expect(await response.json()).toEqual({ received: { title: "Launch", constructor: "Event", prototype: "draft" } });
    });

    test("a JSON body with a __proto__ key renders the 400 unsafe_input_key, and the handler never finishes", async () => {
        const { response, handlerCompleted } = await dispatch(postContext("/raw", '{"__proto__": {"isAdmin": true}}'));

        const errorBody = await expectUnsafeInputKeyJson(response);
        expect(errorBody.message).toBe('400 The request body has a "__proto__" key, which is not accepted.');
        expect(handlerCompleted).toBe(false);
        expectObjectPrototypeUntouched();
    });

    test("the response names the key, never where in the input it sat or what the client nested under it", async () => {
        const { response } = await dispatch(postContext("/raw", '{"events": [{"metadata": {"__proto__": {"isAdmin": "secretMarker"}}}]}'));

        const errorBody = await expectUnsafeInputKeyJson(response);
        expect(errorBody.message).not.toContain("$");
        expect(errorBody.message).not.toContain("events");
        expect(errorBody.message).not.toContain("secretMarker");
        expect(Object.keys(errorBody)).not.toContain("cause");
    });

    test("tryJson() does not hand the refusal to the handler: the 400 renders and the fallback branch never runs", async () => {
        const { response, handlerCompleted } = await dispatch(postContext("/try", '{"__proto__": {"isAdmin": true}}'));

        await expectUnsafeInputKeyJson(response);
        expect(handlerCompleted).toBe(false);
    });

    test("validate() over a JSON body renders the 400, not a 422 from the schema", async () => {
        const { response, handlerCompleted } = await dispatch(postContext("/validated", '{"title": "Launch", "constructor": {"prototype": {"isAdmin": true}}}'));

        const errorBody = await expectUnsafeInputKeyJson(response);
        expect(errorBody.message).toBe('400 The request body has a "constructor" key holding a "prototype" key, which is not accepted.');
        expect(handlerCompleted).toBe(false);
    });

    test("validate() over a form body renders the same 400", async () => {
        const { response, handlerCompleted } = await dispatch(
            postContext("/validated", "title=Launch&metadata[__proto__][isAdmin]=1", "application/x-www-form-urlencoded")
        );

        const errorBody = await expectUnsafeInputKeyJson(response);
        expect(errorBody.message).toBe('400 The request body has a "__proto__" key, which is not accepted.');
        expect(handlerCompleted).toBe(false);
        expectObjectPrototypeUntouched();
    });

    test("a query string with a __proto__ parameter renders the 400 naming the query string", async () => {
        const { response, handlerCompleted } = await dispatch(createJsonRequestContext("/search?page=2&__proto__[isAdmin]=1"));

        const errorBody = await expectUnsafeInputKeyJson(response);
        expect(errorBody.message).toBe('400 The query string has a "__proto__" key, which is not accepted.');
        expect(handlerCompleted).toBe(false);
        expectObjectPrototypeUntouched();
    });
});
