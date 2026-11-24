import { describe, expect, test } from "bun:test";

import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { FormMethodOverride } from "@voltis/modules/Http/FormMethodOverride";

/**
 * A browser's form can only send GET and POST, so a form's POST may name
 * the method it is handled as, in the `_method` query parameter. The
 * override is narrow on purpose: only a real POST, only to PUT, PATCH or
 * DELETE, only from the raw query string, and only when the name appears
 * once. Anything else leaves the request as the method that was sent.
 */
describe("FormMethodOverride.resolve()", () =>
{
    test.each([
        ["PUT", "_method=PUT", HttpMethod.PUT],
        ["PATCH in lower case", "_method=patch", HttpMethod.PATCH],
        ["DELETE in mixed case", "_method=DeLeTe", HttpMethod.DELETE],
        ["a value percent-encoded", "_method=%50%55%54", HttpMethod.PUT],
        ["a name percent-encoded", "%5Fmethod=DELETE", HttpMethod.DELETE],
        ["beside other parameters", "a=1&_method=PUT&b=2", HttpMethod.PUT],
    ])("a POST naming %s is handled as that method", (_label, queryString, resolved) =>
    {
        expect(FormMethodOverride.resolve(HttpMethod.POST, queryString)).toBe(resolved);
    });

    test.each([
        ["another method", "_method=GET"],
        ["OPTIONS", "_method=OPTIONS"],
        ["TRACE", "_method=TRACE"],
        ["an empty value", "_method="],
        ["the name given twice, even with one value", "_method=PUT&_method=PUT"],
        ["the name in another case", "_METHOD=PUT"],
        ["the bracket form", "_method[]=PUT"],
        ["a value with a space", "_method=PUT%20"],
        ["a value with a control character", "_method=PUT%00"],
        ["a value whose letters only upper-case to a method", "_method=d%C4%B0lete"],
        ["a value with the long s, which upper-cases to S", "_method=%C5%BFput"],
        ["no query string at all", ""],
    ])("a POST naming %s is left a POST", (_label, queryString) =>
    {
        expect(FormMethodOverride.resolve(HttpMethod.POST, queryString)).toBe(HttpMethod.POST);
    });

    test.each([HttpMethod.GET, HttpMethod.HEAD, HttpMethod.PUT, HttpMethod.OPTIONS, HttpMethod.DELETE])(
        "a %s on the wire is never overridden",
        (sentMethod) =>
        {
            expect(FormMethodOverride.resolve(sentMethod, "_method=DELETE")).toBe(sentMethod);
        }
    );

    test("the override is off unless an application turns it on", () =>
    {
        expect(FormMethodOverride.ALLOWED_BY_DEFAULT).toBe(false);
        expect(FormMethodOverride.QUERY_PARAMETER).toBe("_method");
    });
});
