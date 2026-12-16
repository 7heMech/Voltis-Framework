import { describe, expect, test } from "bun:test";
import type { Context } from "#voltis/modules/Http/Context";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import type { RoutePlainHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { RequestValidation } from "#voltis/modules/Validation/Request/RequestValidation";
import { v } from "#voltis/modules/Validation/Helpers/v";
import type { SchemaValidator } from "#voltis/modules/Validation/SchemaValidator";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createJsonRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * End-to-end malformed-body handling through the real `HttpKernel`:
 * route resolution → handler dispatch → a body accessor rejecting with
 * `MalformedBodyException` → the negotiated 400 from the exception
 * pipeline.
 *
 * The layered contract under test:
 *
 *   - A body that cannot be parsed — via the raw whole-body accessor
 *     (`request.json()`), the field accessors (`request.body.*`), or
 *     `request.validate(...)` — renders as the framework's negotiated
 *     400 JSON `{ code: "malformed_body", message: "400 …" }`, never
 *     as an unhandled 500.
 *   - A request whose declared Content-Type the endpoint does not
 *     consume renders as the negotiated 415
 *     `{ code: "unsupported_media_type", message: "415 …" }` — the
 *     media-type refusal is a different client mistake from broken
 *     content and carries its own status.
 *   - The response message is the safe top-level wording only; the
 *     underlying parser error held on `cause` never leaks into the
 *     response body.
 *   - The body-size cap outranks the malformed wrap: an oversized body
 *     is a 413 even when its content is also garbage.
 *   - `tryJson()` keeps the handler in control: a malformed body
 *     surfaces as a Result branch inside the handler, and the
 *     exception pipeline never runs.
 *
 * Unit-level rules live in `HttpRequestBody.test.ts` (the typed wrap),
 * `HttpRequest.test.ts` (accessor contracts), and
 * `Inputs/Unit/BodyInputs.test.ts` (field accessors); this file asserts
 * only the kernel wiring that ties them to the rendered response.
 */
class CreateItemRequest extends RequestValidation
{
    public override schema(): SchemaValidator<{ title: ReturnType<typeof v.string> }>
    {
        return v.schema({
            title: v.string().required().min(2),
        });
    }
}

type DispatchResult = {
    readonly response: Response;
    readonly handlerCompleted: boolean;
};

// One kernel shape for the suite: one route per body-reading style, plus
// a tightly-capped route for the 413-precedence case. The context's own
// path picks the route.
async function dispatch(context: Context): Promise<DispatchResult>
{
    const router = new Router();
    let handlerCompleted = false;

    const rawJsonHandler: RoutePlainHandler = async (handlerContext) => {
        const parsed = await handlerContext.request.json<Record<string, unknown>>();
        handlerCompleted = true;
        return handlerContext.response.json({ received: parsed });
    };

    const fieldHandler: RoutePlainHandler = async (handlerContext) => {
        const title = await handlerContext.request.body.get("title");
        handlerCompleted = true;
        return handlerContext.response.json({ title: title });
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

    router.post("/raw", rawJsonHandler);
    router.post("/fields", fieldHandler);
    router.post("/validated", validatedHandler);
    router.post("/try", tryJsonHandler);
    router.post("/capped", rawJsonHandler).maxBodySize(16);
    router.compile(createTestServiceContainer());

    const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null);

    const response = await kernel.handle(context);

    return { response: response, handlerCompleted: handlerCompleted };
}

function postJsonContext(path: string, body: string, extraHeaders: Record<string, string> = {}): Context
{
    return createJsonRequestContext(path, {
        method: "POST",
        body: body,
        headers: { "Content-Type": "application/json", ...extraHeaders },
    });
}

async function expectMalformedBodyJson(response: Response): Promise<string>
{
    expect(response.status).toBe(HttpStatus.BAD_REQUEST);

    const errorBody = await response.json() as { code: string; message: string };
    expect(errorBody.code).toBe("malformed_body");
    expect(errorBody.message).toStartWith("400 ");

    return errorBody.message;
}

async function expectUnsupportedMediaTypeJson(response: Response): Promise<string>
{
    expect(response.status).toBe(HttpStatus.UNSUPPORTED_MEDIA_TYPE);

    const errorBody = await response.json() as { code: string; message: string };
    expect(errorBody.code).toBe("unsupported_media_type");
    expect(errorBody.message).toStartWith("415 ");

    return errorBody.message;
}

describe("Malformed-body handling through the kernel", () => {
    describe("the raw whole-body accessor (request.json())", () => {
        test("a well-formed JSON body dispatches normally — the fixture's sanity check", async () => {
            const { response, handlerCompleted } = await dispatch(postJsonContext("/raw", JSON.stringify({ title: "Standup" })));

            expect(response.status).toBe(HttpStatus.OK);
            expect(handlerCompleted).toBe(true);
            expect(await response.json()).toEqual({ received: { title: "Standup" } });
        });

        test("Regression: malformed JSON renders as the negotiated 400 malformed_body JSON, not a 500", async () => {
            // The core end-to-end case for the typed-wrap contract: a
            // bare JSON.parse SyntaxError escaping the handler would land
            // in DefaultExceptionHandler as an unclaimed exception → 500.
            // The typed MalformedBodyException renders as a client error.
            const { response, handlerCompleted } = await dispatch(postJsonContext("/raw", "{ this is not json"));

            const message = await expectMalformedBodyJson(response);
            expect(message).toContain("not valid JSON");
            expect(handlerCompleted).toBe(false);
        });

        test("the response carries the safe top-level message only — the SyntaxError on cause never leaks to the client", async () => {
            // The exact message is pinned with toBe: anything appended to
            // it (engine parse details, positions, snippets of the body)
            // would be information leakage and must fail here.
            const { response } = await dispatch(postJsonContext("/raw", "{ \"secretField\": oops"));

            const errorBody = await response.json() as { code: string; message: string };
            expect(errorBody.message).toBe("400 The request body is not valid JSON.");

            const renderedKeys = Object.keys(errorBody);
            expect(renderedKeys).not.toContain("cause");
        });

        test("an empty body renders the empty-body 400 reason, distinct from the invalid-JSON wording", async () => {
            const { response } = await dispatch(postJsonContext("/raw", ""));

            const message = await expectMalformedBodyJson(response);
            expect(message).toContain("the body is empty");
            expect(message).not.toContain("not valid JSON");
        });
    });

    describe("the field accessors (request.body.*)", () => {
        test("Regression: a field read on a malformed JSON body renders the same negotiated 400, not a 500", async () => {
            const { response, handlerCompleted } = await dispatch(postJsonContext("/fields", "{ this is not json"));

            const message = await expectMalformedBodyJson(response);
            expect(message).toContain("not valid JSON");
            expect(handlerCompleted).toBe(false);
        });
    });

    describe("the validate() path", () => {
        test("malformed JSON under a correct Content-Type renders the invalid-body 400", async () => {
            const { response } = await dispatch(postJsonContext("/validated", "{ this is not json"));

            const message = await expectMalformedBodyJson(response);
            expect(message).toContain("not valid JSON");
        });

        test("an unsupported Content-Type renders the negotiated 415 naming the offending type — a distinct status from the parse failure's 400", async () => {
            // The kernel wiring under test: UnsupportedMediaTypeException
            // unwinds from the Content-Type guard through the exception
            // pipeline and renders with its own status and code — proving
            // the 415/400 split survives end to end, not just at the
            // accessor layer. JSON and the two form encodings are consumed
            // by validate(), so the guard fires for everything else.
            const { response, handlerCompleted } = await dispatch(
                postJsonContext("/validated", "just some text", { "Content-Type": "text/plain" })
            );

            const message = await expectUnsupportedMediaTypeJson(response);
            expect(message).toContain("Expected request body to be JSON or form data");
            expect(message).toContain("text/plain");
            expect(message).not.toContain("not valid JSON");
            expect(handlerCompleted).toBe(false);
        });

        test("a form-encoded body validates end to end — the form-aware validate() path through the kernel", async () => {
            // The inverse of the 415 case above, pinned at the same tier: the
            // two form encodings are consumed, so a plain HTML-form post to a
            // validate() route dispatches, validates, and responds 200. The
            // coercion mechanics are owned by the unit tiers — this proves
            // only the kernel-level wiring.
            const { response, handlerCompleted } = await dispatch(
                postJsonContext("/validated", "title=Standup", { "Content-Type": "application/x-www-form-urlencoded" })
            );

            expect(response.status).toBe(HttpStatus.OK);
            expect(handlerCompleted).toBe(true);
            expect(await response.json()).toEqual({ title: "Standup" });
        });

        test("a malformed multipart body renders the negotiated 400 malformed_body — the form path fails loud like the JSON path", async () => {
            // The form-path twin of the malformed-JSON case: a declared
            // multipart boundary that never appears in the body is broken
            // content under an acceptable type, so it must render as the
            // 400 malformed_body JSON — with the form-specific wording,
            // never the JSON wording and never an unhandled 500.
            const { response, handlerCompleted } = await dispatch(
                postJsonContext("/validated", "this is not multipart at all", { "Content-Type": "multipart/form-data; boundary=boundary" })
            );

            const message = await expectMalformedBodyJson(response);
            expect(message).toContain("not valid form data");
            expect(message).not.toContain("not valid JSON");
            expect(handlerCompleted).toBe(false);
        });
    });

    describe("tryJson() keeps the handler in control", () => {
        test("a malformed body surfaces as the handler's own Result branch — the exception pipeline never renders", async () => {
            const { response, handlerCompleted } = await dispatch(postJsonContext("/try", "{ this is not json"));

            expect(response.status).toBe(HttpStatus.OK);
            expect(handlerCompleted).toBe(true);
            expect(await response.json()).toEqual({ fallback: true });
        });

        test("a well-formed body takes the ok branch", async () => {
            const { response } = await dispatch(postJsonContext("/try", JSON.stringify({ title: "Standup" })));

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.json()).toEqual({ received: { title: "Standup" } });
        });
    });

    describe("precedence against the body-size cap", () => {
        test("Regression: an oversized body that is ALSO malformed renders the 413, never re-labelled as a malformed 400", async () => {
            // Both rejections are plausible for this fixture: the body is
            // over /capped's 16-byte limit AND it is not valid JSON. The
            // size cap fires at the body read, before any parse — so the
            // client sees payload_too_large, and the malformed wrap never
            // gets the chance to mask the security limit.
            const oversizedGarbage = "{ this is not json and it is also far too long for the capped route";
            const { response, handlerCompleted } = await dispatch(postJsonContext("/capped", oversizedGarbage));

            expect(response.status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);

            const errorBody = await response.json() as { code: string; message: string };
            expect(errorBody.code).toBe("payload_too_large");
            expect(handlerCompleted).toBe(false);
        });
    });
});
