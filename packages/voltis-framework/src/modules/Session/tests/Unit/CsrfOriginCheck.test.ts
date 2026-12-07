import { describe, expect, test } from "bun:test";

import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { CsrfOriginCheck } from "@voltis/modules/Session/Csrf/CsrfOriginCheck";
import { RequestOrigin } from "@voltis/modules/Session/Enums/RequestOrigin";
import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * `CsrfOriginCheck` judges where a request that would change something
 * came from, before its CSRF token is read: one of the application's own
 * pages, another site, or unknown. It reads only the two headers a
 * browser sets itself (`Sec-Fetch-Site`, then `Origin`) and judges them
 * against `app.url`, never against the host the request names. These
 * cases pin each `Sec-Fetch-Site` value, each form of `Origin` when that
 * header is absent, an `app.url` that cannot be used, and that the values
 * a refusal's log record reads are the ones the request sent.
 */

const APPLICATION_URL: string = "http://app.test";

/** A `POST` to the application, addressed to `address` when one is given, carrying `headers`. */
function postWith(headers: Record<string, string>, address: string = `${APPLICATION_URL}/account`): HttpRequest
{
    return testRequest(new Request(address, { method: "POST", headers: headers }));
}

function originOf(headers: Record<string, string>, applicationUrl: string | null = APPLICATION_URL): RequestOrigin
{
    return new CsrfOriginCheck(applicationUrl).judge(postWith(headers)).origin;
}

describe("CsrfOriginCheck — Sec-Fetch-Site, when the request has one", () =>
{
    test.each([
        ["same-origin, a page of this application", "same-origin", RequestOrigin.OwnPage],
        ["none, the visitor acting directly", "none", RequestOrigin.OwnPage],
        ["same-site, a sibling subdomain, whose requests carry the session's cookie", "same-site", RequestOrigin.AnotherSite],
        ["cross-site", "cross-site", RequestOrigin.AnotherSite],
        ["a value this check does not know", "same-origin-ish", RequestOrigin.AnotherSite],
        ["same-origin in capitals, which no browser sends", "SAME-ORIGIN", RequestOrigin.AnotherSite],
        ["an empty value", "", RequestOrigin.AnotherSite],
        ["two values joined by a comma", "same-origin, cross-site", RequestOrigin.AnotherSite],
    ])("%s is judged %s", (_label, secFetchSite, expectedOrigin) =>
    {
        expect(originOf({ "Sec-Fetch-Site": secFetchSite })).toBe(expectedOrigin);
    });

    test.each([
        ["same-origin beside an Origin of another site", "same-origin", "http://evil.test", RequestOrigin.OwnPage],
        ["same-origin beside an Origin of null", "same-origin", "null", RequestOrigin.OwnPage],
        ["cross-site beside the application's own Origin", "cross-site", APPLICATION_URL, RequestOrigin.AnotherSite],
        ["cross-site beside an Origin of null", "cross-site", "null", RequestOrigin.AnotherSite],
        ["same-site beside the application's own Origin", "same-site", APPLICATION_URL, RequestOrigin.AnotherSite],
    ])("decides alone, whatever Origin says: %s", (_label, secFetchSite, originHeader, expectedOrigin) =>
    {
        expect(originOf({ "Sec-Fetch-Site": secFetchSite, "Origin": originHeader })).toBe(expectedOrigin);
    });
});

describe("CsrfOriginCheck — Origin, when the request has no Sec-Fetch-Site", () =>
{
    test.each([
        ["equal to app.url's origin", APPLICATION_URL],
        ["equal but for letter case", "HTTP://APP.TEST"],
        ["equal but for its default port written out", "http://app.test:80"],
        ["equal but for letter case and its default port written out", "HTTP://App.Test:80"],
        ["equal but for a trailing slash, which still names only the origin", "http://app.test/"],
    ])("an Origin %s is the application's own page", (_label, originHeader) =>
    {
        expect(originOf({ "Origin": originHeader })).toBe(RequestOrigin.OwnPage);
    });

    test.each([
        ["of another host", "http://evil.test"],
        ["of a sibling subdomain", "http://admin.app.test"],
        ["of another scheme", "https://app.test"],
        ["of another port", "http://app.test:8080"],
        ["whose host ends in a dot", "http://app.test."],
        ["that is empty", ""],
        ["that holds a path", "http://app.test/evil"],
        ["that holds a query", "http://app.test?next=1"],
        ["that holds a fragment", "http://app.test#top"],
        ["that holds a user name", "http://visitor@app.test"],
        ["that holds a user name and a password", "http://visitor:secret@app.test"],
        ["that is not an address", "app.test"],
        ["that is null in capitals, which no browser sends", "NULL"],
    ])("an Origin %s is another site", (_label, originHeader) =>
    {
        expect(originOf({ "Origin": originHeader })).toBe(RequestOrigin.AnotherSite);
    });

    test("an Origin of null is unknown, since a page served with no referrer sends null on its own forms", () =>
    {
        expect(originOf({ "Origin": "null" })).toBe(RequestOrigin.Unknown);
    });

    test("a request with neither header is unknown", () =>
    {
        expect(originOf({})).toBe(RequestOrigin.Unknown);
    });

    test.each([
        ["an internationalised host, which the URL parser writes in punycode", "http://b\u00FCcher.test", "http://xn--bcher-kva.test"],
        ["an IPv6 host, which the URL parser writes in its shortest form", "http://[0:0:0:0:0:0:0:1]:8080", "http://[::1]:8080"],
    ])("origins are compared as the URL parser writes them: %s", (_label, applicationUrl, originHeader) =>
    {
        expect(originOf({ "Origin": originHeader }, applicationUrl)).toBe(RequestOrigin.OwnPage);
    });

    test("an app.url with a path is judged by its origin alone", () =>
    {
        expect(originOf({ "Origin": APPLICATION_URL }, `${APPLICATION_URL}/shop/`)).toBe(RequestOrigin.OwnPage);
    });
});

describe("CsrfOriginCheck — an app.url that cannot be used", () =>
{
    const UNUSABLE_APPLICATION_URLS: readonly (readonly [string, string | null])[] = [
        ["missing", null],
        ["empty", ""],
        ["not an address", "app.test"],
        ["of the ftp scheme", "ftp://app.test"],
        ["of the file scheme", "file:///srv/app"],
        ["of the mailto scheme", "mailto:admin@app.test"],
        ["an http address with no host", "http://"],
    ];

    test.each(UNUSABLE_APPLICATION_URLS)("with an app.url %s, no Origin matches, its own included", (_label, applicationUrl) =>
    {
        const check = new CsrfOriginCheck(applicationUrl);
        const reading = check.judge(postWith({ "Origin": APPLICATION_URL }));

        expect(reading.origin).toBe(RequestOrigin.AnotherSite);
        expect(reading.comparedOrigins.applicationOrigin).toBeNull();
    });

    test.each(UNUSABLE_APPLICATION_URLS)("with an app.url %s, Sec-Fetch-Site still decides and a request with neither header is still unknown", (_label, applicationUrl) =>
    {
        expect(originOf({ "Sec-Fetch-Site": "same-origin" }, applicationUrl)).toBe(RequestOrigin.OwnPage);
        expect(originOf({ "Sec-Fetch-Site": "cross-site" }, applicationUrl)).toBe(RequestOrigin.AnotherSite);
        expect(originOf({ "Origin": "null" }, applicationUrl)).toBe(RequestOrigin.Unknown);
        expect(originOf({}, applicationUrl)).toBe(RequestOrigin.Unknown);
    });
});

describe("CsrfOriginCheck — the host the request names is never the application's origin", () =>
{
    test("a request addressed to another host, whose Origin names that host, is another site", () =>
    {
        const reading = new CsrfOriginCheck(APPLICATION_URL).judge(postWith({ "Origin": "http://evil.test" }, "http://evil.test/account"));

        expect(reading.origin).toBe(RequestOrigin.AnotherSite);
        expect(reading.comparedOrigins.applicationOrigin).toBe(APPLICATION_URL);
    });

    test("a request whose Origin matches the host it is addressed to, but not app.url, is another site", () =>
    {
        const check = new CsrfOriginCheck("https://shop.example.test");

        expect(check.judge(postWith({ "Origin": APPLICATION_URL })).origin).toBe(RequestOrigin.AnotherSite);
    });

    test("a forwarded host header changes nothing about the origin it is judged against", () =>
    {
        const reading = new CsrfOriginCheck(APPLICATION_URL).judge(postWith({ "Origin": "http://evil.test", "X-Forwarded-Host": "evil.test" }));

        expect(reading.origin).toBe(RequestOrigin.AnotherSite);
        expect(reading.comparedOrigins.applicationOrigin).toBe(APPLICATION_URL);
    });
});

describe("CsrfOriginCheck — what a refusal's log record is given", () =>
{
    test("the two headers as the request sent them, beside app.url's origin as the URL parser writes it", () =>
    {
        const reading = new CsrfOriginCheck("HTTP://App.Test:80/shop").judge(postWith({ "Sec-Fetch-Site": "cross-site", "Origin": "HTTP://Evil.Test:80" }));

        expect(reading).toEqual({
            origin: RequestOrigin.AnotherSite,
            comparedOrigins: { secFetchSite: "cross-site", originHeader: "HTTP://Evil.Test:80", applicationOrigin: APPLICATION_URL },
        });
    });

    test("a header the request did not send reads null, not an empty value", () =>
    {
        expect(new CsrfOriginCheck(APPLICATION_URL).judge(postWith({})).comparedOrigins).toEqual({
            secFetchSite: null,
            originHeader: null,
            applicationOrigin: APPLICATION_URL,
        });
    });
});
