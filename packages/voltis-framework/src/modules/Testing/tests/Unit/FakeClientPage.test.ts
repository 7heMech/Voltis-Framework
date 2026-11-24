import { describe, expect, test } from "bun:test";

import { FakeClientPage } from "@voltis/modules/Testing/Internal/Client/FakeClientPage";

/**
 * `voltis/client` reads its origin and its CSRF token from this page in
 * its suites. A page that answered a selector other than the client's,
 * or made up a token, would let the token cases pass with no tag at all.
 */
describe("FakeClientPage", () =>
{
    test("its origin is the one given, or an https default", () =>
    {
        expect(new FakeClientPage({ origin: "http://127.0.0.1:8080" }).location.origin).toBe("http://127.0.0.1:8080");
        expect(new FakeClientPage().location.origin).toBe("https://app.example.com");
    });

    test("the csrf-token meta tag answers its content, and an empty content is kept as it is", () =>
    {
        const page = new FakeClientPage({ csrfToken: "token-1" });
        const emptyPage = new FakeClientPage({ csrfToken: "" });

        expect(page.document.querySelector("meta[name=\"csrf-token\"]")?.getAttribute("content")).toBe("token-1");
        expect(page.document.querySelector("meta[name=\"csrf-token\"]")?.getAttribute("name")).toBeNull();
        expect(emptyPage.document.querySelector("meta[name=\"csrf-token\"]")?.getAttribute("content")).toBe("");
    });

    test("a page with no token has no tag, and any other selector finds nothing; every selector asked is recorded", () =>
    {
        const page = new FakeClientPage({ csrfToken: "token-1" });

        expect(new FakeClientPage().document.querySelector("meta[name=\"csrf-token\"]")).toBeNull();
        expect(page.document.querySelector("meta[name=\"other\"]")).toBeNull();
        expect(page.selectorsAsked).toEqual(["meta[name=\"other\"]"]);
    });
});
