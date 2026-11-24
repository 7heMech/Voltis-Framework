import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { InvalidMethodSpoofingSettingError } from "@voltis/modules/Http/Config/InvalidMethodSpoofingSettingError";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { FormMethodOverride } from "@voltis/modules/Http/FormMethodOverride";
import { HttpFrameworkModule } from "@voltis/modules/Http/HttpFrameworkModule";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { clearGlobalConfigState, installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * With `http.allowMethodSpoofing` on, a form's POST is handled as the
 * method its `_method` names: `request.method` is that method, and so is
 * every predicate and the route that runs. `request.sentMethod` is always
 * the method that came over the wire. The setting is off unless turned
 * on, and a value that is not a boolean fails the boot.
 */
function postTo(queryString: string, allowMethodSpoofing: boolean | undefined): HttpRequest
{
    return testRequest(
        new Request(`https://app.test/events${queryString}`, { method: "POST" }),
        allowMethodSpoofing === undefined ? {} : { allowMethodSpoofing: allowMethodSpoofing }
    );
}

/** Every predicate that names a method, read from the request. */
function predicatesOf(request: HttpRequest): Record<string, boolean>
{
    return {
        GET: request.isGet(),
        HEAD: request.isHead(),
        POST: request.isPost(),
        PUT: request.isPut(),
        PATCH: request.isPatch(),
        DELETE: request.isDelete(),
        OPTIONS: request.isOptions(),
    };
}

describe("method spoofing on a request", () =>
{
    afterEach(() =>
    {
        clearGlobalConfigState();
    });

    test.each([
        ["PUT", HttpMethod.PUT],
        ["PATCH", HttpMethod.PATCH],
        ["DELETE", HttpMethod.DELETE],
    ])("with the setting on, a POST naming %s is handled as it, and every predicate agrees with method", (named, resolved) =>
    {
        const request = postTo(`?_method=${named.toLowerCase()}`, true);
        const predicates = predicatesOf(request);

        expect(request.method).toBe(resolved);
        expect(request.sentMethod).toBe(HttpMethod.POST);
        expect(request.isMethod(resolved)).toBe(true);
        expect(Object.entries(predicates).filter(([, isMethod]) => isMethod).map(([method]) => method)).toEqual([resolved]);
    });

    test.each([
        ["the setting off", false],
        ["the setting absent", undefined],
    ])("with %s, a POST naming PUT stays a POST", (_label, allowMethodSpoofing) =>
    {
        const request = postTo("?_method=PUT", allowMethodSpoofing);

        expect([request.method, request.sentMethod, request.isPost(), request.isPut()]).toEqual([HttpMethod.POST, HttpMethod.POST, true, false]);
    });

    test("a refused override leaves method and sentMethod both the method that was sent", () =>
    {
        const request = postTo("?_method=TRACE", true);

        expect([request.method, request.sentMethod]).toEqual([HttpMethod.POST, HttpMethod.POST]);
    });

    test("the method is resolved once, however many times it is read", () =>
    {
        const resolve = spyOn(FormMethodOverride, "resolve");

        try
        {
            const request = postTo("?_method=PUT", true);

            void [request.method, request.method, request.isPut(), request.isPost()];

            expect(resolve).toHaveBeenCalledTimes(1);
        }
        finally
        {
            resolve.mockRestore();
        }
    });

    test("a query string the expanding query view refuses still resolves the method, so reading it cannot throw", () =>
    {
        const deeplyNested = `a${"[x]".repeat(40)}=1`;
        const request = postTo(`?_method=DELETE&${deeplyNested}`, true);

        expect(FailureCapture.thrown(() => request.query.all())).toBeInstanceOf(Error);
        expect(request.method).toBe(HttpMethod.DELETE);
    });

    test("methodIfSentAs() resolves another method on the same URL by the same rules, and leaves an OPTIONS alone", () =>
    {
        const request = testRequest(new Request("https://app.test/events?_method=PATCH", { method: "OPTIONS" }), { allowMethodSpoofing: true });

        expect(request.method).toBe(HttpMethod.OPTIONS);
        expect(request.methodIfSentAs(HttpMethod.POST)).toBe(HttpMethod.PATCH);
        expect(request.methodIfSentAs(HttpMethod.GET)).toBe(HttpMethod.GET);
        expect(postTo("?_method=PATCH", false).methodIfSentAs(HttpMethod.POST)).toBe(HttpMethod.POST);
    });

    test.each([
        ["the text \"false\"", "false"],
        ["null", null],
        ["the number 1", 1],
    ])("the setting given %s fails the boot, naming it", (_label, value) =>
    {
        const repository = new ConfigRepository();

        repository.set("http", { maxBodySize: 1024, trustedProxies: "", allowMethodSpoofing: value });
        repository.set("app", { url: "https://app.test" });
        installTestConfigRepository(repository);

        const failure = FailureCapture.thrown(() => new HttpFrameworkModule().register(createTestServiceContainer()));

        expect(failure).toBeInstanceOf(InvalidMethodSpoofingSettingError);
        expect((failure as Error).message).toContain("allowMethodSpoofing");
    });
});

describe("method spoofing through routing", () =>
{
    SessionTestWiring.installIsolation();

    test("the route for the resolved method runs, and a refused override gets the 405 with the methods allowed", async () =>
    {
        const harness = SessionKernelHarness.create({ allowMethodSpoofing: true });

        harness.plainRoute("PUT", "/events/1", (context) => context.response.json({ method: context.request.method, sentMethod: context.request.sentMethod }));
        harness.plainRoute("DELETE", "/events/1", (context) => context.response.json({ method: context.request.method }));

        const spoofed = await harness.send("/events/1?_method=PUT", { method: "POST" });
        const refused = await harness.send("/events/1?_method=TRACE", { method: "POST" });

        expect(await spoofed.response.json()).toEqual({ method: "PUT", sentMethod: "POST" });
        expect(refused.response.status).toBe(405);
        expect(refused.response.headers.get("Allow")).toBe("PUT, DELETE, OPTIONS");
    });
});
