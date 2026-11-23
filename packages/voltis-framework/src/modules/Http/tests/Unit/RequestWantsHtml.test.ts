import { describe, expect, test } from "bun:test";

import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * `wantsHtml()` decides whether a request is a browser asking for a
 * page: its `Accept` names `text/html` itself, with a quality above
 * zero, and `wantsJson()` does not win. It is not the opposite of
 * `wantsJson()`: a client that states no preference wants neither. The
 * redirect back to a form and the fallback route both ask it, so a
 * client that only accepts anything must never be read as a browser.
 */
function requestWith(headers: Record<string, string>): HttpRequest
{
    return testRequest(new Request("https://voltis.test/page", { method: "GET", headers: headers }));
}

describe("wantsHtml() beside wantsJson()", () =>
{
    test.each([
        ["a browser's page request", { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" }, false, true],
        ["HTML alone", { Accept: "text/html" }, false, true],
        ["HTML in capitals", { Accept: "TEXT/HTML" }, false, true],
        ["JSON alone", { Accept: "application/json" }, true, false],
        ["no Accept at all", {}, false, false],
        ["anything", { Accept: "*/*" }, false, false],
        ["any text", { Accept: "text/*" }, false, false],
        ["HTML refused with q=0", { Accept: "text/html;q=0" }, false, false],
        ["HTML refused with q=0 beside anything", { Accept: "text/html;q=0, */*" }, true, false],
        ["HTML and JSON at one quality, HTML first", { Accept: "text/html, application/json" }, false, true],
        ["HTML and JSON at one quality, JSON first", { Accept: "application/json, text/html" }, true, false],
        ["JSON preferred by quality", { Accept: "text/html;q=0.5, application/json;q=0.9" }, true, false],
        ["HTML preferred by quality", { Accept: "application/json;q=0.5, text/html" }, false, true],
        ["an XHR asking for HTML", { Accept: "text/html", "X-Requested-With": "XMLHttpRequest" }, false, true],
        ["an XHR stating no preference", { Accept: "*/*", "X-Requested-With": "XMLHttpRequest" }, true, false],
    ])("%s: wantsJson %p, wantsHtml %p", (_label, headers, wantsJson, wantsHtml) =>
    {
        const request = requestWith(headers);

        expect(request.wantsJson()).toBe(wantsJson);
        expect(request.wantsHtml()).toBe(wantsHtml);
    });
});
