import { describe, expect, test } from "bun:test";

import { ScriptedViewRenderContext } from "#voltis/modules/Testing/Internal/View/ScriptedViewRenderContext";

/**
 * The View module's form and link helpers are tested over this context,
 * with nothing from Http. A context that answered what it was not
 * scripted to, or recorded a call it was not given, would let a helper
 * read a session or build a link the case never meant it to.
 */
describe("ScriptedViewRenderContext", () =>
{
    test("with nothing scripted it has no nonce, no session reader and no URL builder, as a render outside a request has none", () =>
    {
        const context = new ScriptedViewRenderContext();

        expect(context.nonce).toBeNull();
        expect(context.sessionReader()).toBeNull();
        expect(context.urlBuilder()).toBeNull();
        expect(context.calledMethods()).toEqual(["sessionReader", "urlBuilder"]);
    });

    test("a scripted session answers its old input, errors and token, and each read is recorded in order", () =>
    {
        const context = new ScriptedViewRenderContext({
            nonce: "abc123",
            session: { oldInput: { title: "Tea" }, errors: { title: ["Too short."] }, csrfToken: "token-1" },
        });
        const session = context.sessionReader();

        expect(context.nonce).toBe("abc123");
        expect(session?.oldInput()).toEqual({ title: "Tea" });
        expect(session?.errors()).toEqual({ title: ["Too short."] });
        expect(session?.csrfToken()).toBe("token-1");
        expect(context.calledMethods()).toEqual(["sessionReader", "oldInput", "errors", "csrfToken"]);
    });

    test("a session scripted with no values answers empty input, no errors and a stand-in token", () =>
    {
        const session = new ScriptedViewRenderContext({ session: {} }).sessionReader();

        expect(session?.oldInput()).toEqual({});
        expect(session?.errors()).toEqual({});
        expect(session?.csrfToken()).toBe("scripted-csrf-token");
    });

    test("a scripted URL builder is called with what the helper gave, and each call is recorded with its arguments", () =>
    {
        const context = new ScriptedViewRenderContext({
            links: {
                route: (name, parameters, options) => `/named/${name}/${String(parameters?.["id"])}/${String(options.absolute)}`,
                to: (path, _query, options) => `${options.absolute ? "https://app.test" : ""}${path}`,
            },
        });
        const links = context.urlBuilder();

        expect(links?.route("users.show", { id: 7 }, { absolute: false })).toBe("/named/users.show/7/false");
        expect(links?.to("/about", undefined, { absolute: true })).toBe("https://app.test/about");
        expect(context.calls.slice(1)).toEqual([
            { method: "route", name: "users.show", parameters: { id: 7 }, absolute: false },
            { method: "to", path: "/about", query: undefined, absolute: true },
        ]);
    });

    test("null for the session and the links answers null, as a render with no session or no URL generator does", () =>
    {
        const context = new ScriptedViewRenderContext({ session: null, links: null });

        expect(context.sessionReader()).toBeNull();
        expect(context.urlBuilder()).toBeNull();
    });
});
