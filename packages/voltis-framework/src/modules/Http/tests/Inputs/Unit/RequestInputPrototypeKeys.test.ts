import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { afterEach, describe, expect, test } from "bun:test";

import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { RequestInputSurface } from "@voltis/modules/Http/Enums/RequestInputSurface";
import { UnsafeInputKeyException } from "@voltis/modules/Http/Exceptions/UnsafeInputKeyException";
import type { InputTransformRunner } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";
import { DangerousJsonKeyError } from "@voltis/modules/Utilities/PrototypeSafeJson/Errors/DangerousJsonKeyError";
import { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
import { v } from "@voltis/modules/Validation/Helpers/v";

/**
 * Every view of a request's input refuses a key that would change an
 * object's prototype once the input is merged into another object. A
 * JSON body, a form body (urlencoded and multipart) and a query string
 * can each carry one, and every reader built on those views (the raw
 * `json()`, the field accessors, `tryJson()` and `validate()`) must
 * refuse it with the same 400 before an input transform or a handler
 * sees it. The raw readers that hand back text or flat strings stay
 * open, since they never build an object that could be merged.
 *
 * Fixtures are raw wire text: `{ "__proto__": x }` written in source is
 * the prototype-setter syntax and never produces the own key a client
 * can send.
 */

class TitleRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title: v.string().required(),
        });
    }
}

function jsonRequest(bodyText: string): HttpRequest
{
    return testRequest(new Request("https://voltis.test/items", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    bodyText,
    }));
}

function urlencodedRequest(bodyText: string): HttpRequest
{
    return testRequest(new Request("https://voltis.test/items", {
        method:  "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body:    bodyText,
    }));
}

function multipartRequest(formData: FormData): HttpRequest
{
    return testRequest(new Request("https://voltis.test/upload", {
        method: "POST",
        body:   formData,
    }));
}

function queryRequest(queryString: string): HttpRequest
{
    return testRequest(new Request(`https://voltis.test/items?${queryString}`));
}

async function refusalOf(read: () => unknown): Promise<UnsafeInputKeyException>
{
    let thrown: unknown = null;

    try
    {
        await read();
    }
    catch (error)
    {
        thrown = error;
    }

    if (thrown instanceof UnsafeInputKeyException)
    {
        return thrown;
    }

    throw new Error(`Expected an UnsafeInputKeyException, and the read ended with: ${String(thrown)}`);
}

function locationOf(refusal: UnsafeInputKeyException): string
{
    return (refusal.cause as DangerousJsonKeyError).jsonPath;
}

// Every case must leave Object.prototype as it found it, refused or not.
afterEach(() => {
    const probe = {} as Record<string, unknown>;

    expect(probe["isAdmin"]).toBeUndefined();
    expect(probe["polluted"]).toBeUndefined();
});

describe("a JSON body", () => {
    test("request.json() refuses an own __proto__ key at the root, naming the body", async () => {
        const refusal = await refusalOf(() => jsonRequest('{"__proto__": {"isAdmin": true}}').json());

        expect(refusal.keyName).toBe("__proto__");
        expect(refusal.surface).toBe(RequestInputSurface.Body);
        expect(locationOf(refusal)).toBe("$");
    });

    test("a key deep inside objects and arrays is found and located", async () => {
        const request = jsonRequest('{"events": [{"title": "a"}, {"metadata": {"__proto__": {"isAdmin": true}}}]}');

        expect(locationOf(await refusalOf(() => request.json()))).toBe("$.events[1].metadata");
    });

    test("a key spelt with JSON escapes is the same key once parsed, and is refused", async () => {
        // _ is "_": a check on the raw text would miss this spelling.
        const request = jsonRequest('{"metadata": {"\\u005f\\u005fproto__": {"isAdmin": true}}}');

        expect((await refusalOf(() => request.json())).keyName).toBe("__proto__");
    });

    test("a constructor key holding a prototype key is refused", async () => {
        const request = jsonRequest('{"settings": {"constructor": {"prototype": {"isAdmin": true}}}}');

        expect((await refusalOf(() => request.json())).keyName).toBe("constructor");
    });

    test("a top-level array holding the key is refused by json(), though the field view of an array is empty", async () => {
        const request = jsonRequest('[{"__proto__": {"isAdmin": true}}]');

        expect(locationOf(await refusalOf(() => request.json()))).toBe("$[0]");
    });

    test("constructor holding a plain value, a lone prototype key and look-alike names are ordinary data", async () => {
        const request = jsonRequest('{"constructor": "Event", "prototype": "draft", "__PROTO__": 1, "proto": 2}');

        expect(await request.json<Record<string, unknown>>()).toEqual({ constructor: "Event", prototype: "draft", __PROTO__: 1, proto: 2 });
        expect(await request.body.get("constructor")).toBe("Event");
    });

    test("the refusal is remembered with the parse: every later read throws the same exception", async () => {
        const request = jsonRequest('{"__proto__": {}}');

        const first = await refusalOf(() => request.json());
        const second = await refusalOf(() => request.json());

        expect(second).toBe(first);
    });

    test("every field accessor refuses the body, so no reader of the view can be handed the key", async () => {
        const body = '{"metadata": {"__proto__": {"isAdmin": true}}}';

        await refusalOf(() => jsonRequest(body).body.get("metadata"));
        await refusalOf(() => jsonRequest(body).body.has("metadata"));
        await refusalOf(() => jsonRequest(body).body.filled("metadata"));
        await refusalOf(() => jsonRequest(body).body.all());
        await refusalOf(() => jsonRequest(body).body.only(["metadata"]));
        await refusalOf(() => jsonRequest(body).body.except(["title"]));
        await refusalOf(() => jsonRequest(body).body.as("metadata", v.string()));
    });

    test("tryJson() lets the refusal unwind instead of handing it to the handler as a Result to fall back from", async () => {
        const request = jsonRequest('{"__proto__": {"isAdmin": true}}');

        expect((await refusalOf(() => request.tryJson())).keyName).toBe("__proto__");
    });

    test("validate() refuses the body with the 400, before the schema could answer with a 422", async () => {
        const request = jsonRequest('{"title": "Launch", "__proto__": {"isAdmin": true}}');

        expect((await refusalOf(() => request.validate(TitleRequest))).surface).toBe(RequestInputSurface.Body);
    });

    test("an input transform never runs on a refused body", async () => {
        let runnerCalls = 0;

        const countingRunner: InputTransformRunner = (value) =>
        {
            runnerCalls += 1;
            return value;
        };

        const request = jsonRequest('{"__proto__": {"isAdmin": true}}');
        request.applyInputTransforms(countingRunner);

        await refusalOf(() => request.json());

        expect(runnerCalls).toBe(0);
    });

    test("request.text() still returns the raw body: raw access builds no object, and parsing it is the app's own", async () => {
        const bodyText = '{"__proto__": {"isAdmin": true}}';
        const request = jsonRequest(bodyText);

        await refusalOf(() => request.json());

        expect(await request.text()).toBe(bodyText);
    });
});

describe("a form body", () => {
    test("an urlencoded field named __proto__ at the root is refused, naming the body", async () => {
        const refusal = await refusalOf(() => urlencodedRequest("__proto__[isAdmin]=1").body.all());

        expect(refusal.surface).toBe(RequestInputSurface.Body);
        expect(locationOf(refusal)).toBe("$");
    });

    test("a nested __proto__ segment is refused at the object that would hold it", async () => {
        const refusal = await refusalOf(() => urlencodedRequest("title=Launch&metadata[__proto__][isAdmin]=1").body.get("title"));

        expect(locationOf(refusal)).toBe("$.metadata");
    });

    test("percent-encoded brackets and underscores decode to the same key before expansion, and are refused", async () => {
        const request = urlencodedRequest("metadata%5B%5F%5Fproto%5F%5F%5D%5BisAdmin%5D=1");

        expect((await refusalOf(() => request.body.all())).keyName).toBe("__proto__");
    });

    test("constructor[prototype] is refused, while plain constructor and prototype fields are accepted", async () => {
        expect((await refusalOf(() => urlencodedRequest("constructor[prototype][isAdmin]=1").body.all())).keyName).toBe("constructor");

        const accepted = urlencodedRequest("constructor=Event&prototype=draft");

        expect(await accepted.body.get("constructor")).toBe("Event");
        expect(await accepted.body.get("prototype")).toBe("draft");
    });

    test("validate() refuses a form body with the 400, not a 422", async () => {
        const request = urlencodedRequest("title=Launch&__proto__[isAdmin]=1");

        expect((await refusalOf(() => request.validate(TitleRequest))).keyName).toBe("__proto__");
    });

    test("an input transform never runs on a refused form body", async () => {
        let runnerCalls = 0;

        const countingRunner: InputTransformRunner = (value) =>
        {
            runnerCalls += 1;
            return value;
        };

        const request = urlencodedRequest("metadata[__proto__][isAdmin]=1");
        request.applyInputTransforms(countingRunner);

        await refusalOf(() => request.body.all());

        expect(runnerCalls).toBe(0);
    });

    test("a multipart string part named with a __proto__ segment is refused", async () => {
        const formData = new FormData();
        formData.set("title", "Launch");
        formData.set("metadata[__proto__][isAdmin]", "1");

        expect(locationOf(await refusalOf(() => multipartRequest(formData).body.all()))).toBe("$.metadata");
    });

    test("a multipart file part named __proto__ is refused, whatever the part holds", async () => {
        const formData = new FormData();
        formData.set("__proto__", new File(["x"], "avatar.png"));

        expect((await refusalOf(() => multipartRequest(formData).body.all())).keyName).toBe("__proto__");
    });
});

describe("a query string", () => {
    test("a __proto__ parameter refuses every reader of the expanded view, naming the query string", async () => {
        const request = queryRequest("page=2&__proto__[isAdmin]=1");

        const refusal = await refusalOf(() => request.query.get("page"));

        expect(refusal.surface).toBe(RequestInputSurface.Query);
        await refusalOf(() => request.query.all());
        await refusalOf(() => request.query.only(["page"]));
        await refusalOf(() => request.query.except(["page"]));
    });

    test("a nested __proto__ segment and constructor[prototype] are both refused", async () => {
        expect(locationOf(await refusalOf(() => queryRequest("filter[__proto__][isAdmin]=1").query.all()))).toBe("$.filter");
        expect((await refusalOf(() => queryRequest("constructor[prototype][isAdmin]=1").query.all())).keyName).toBe("constructor");
    });

    test("a flat __proto__ parameter is refused too, since the own key is the vector whatever it holds", async () => {
        expect((await refusalOf(() => queryRequest("__proto__=1").query.all())).keyName).toBe("__proto__");
    });

    test("a refused view is never cached: a second read refuses again", async () => {
        const request = queryRequest("__proto__[isAdmin]=1");

        await refusalOf(() => request.query.get("page"));
        await refusalOf(() => request.query.get("page"));
    });

    test("the flat readers stay open, since they return strings and never an object that could be merged", async () => {
        const request = queryRequest("__proto__=1&page=2");

        expect(request.query.getAll("__proto__")).toEqual(["1"]);
        expect(request.query.has("page")).toBe(true);
        expect(await request.query.as("page", v.number())).toBe(2);
    });

    test("plain constructor and prototype parameters are ordinary data", () => {
        const request = queryRequest("constructor=Event&prototype=draft");

        expect(request.query.get("constructor")).toBe("Event");
        expect(request.query.get("prototype")).toBe("draft");
    });
});
