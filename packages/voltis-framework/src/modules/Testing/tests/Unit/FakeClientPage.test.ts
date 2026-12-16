import { describe, expect, test } from "bun:test";

import { FakeClientPage } from "#voltis/modules/Testing/Internal/Client/FakeClientPage";

/**
 * `voltis/client` reads its origin and its CSRF token from this page in
 * its suites, and writes the token an answer carried back into it. A
 * page that answered a selector other than the client's, or made up a
 * token, would let the token cases pass with no tag at all, and one that
 * accepted any element into its head would let a client that built the
 * wrong tag pass too.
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
        expect(page.document.querySelector("meta[name=\"csrf-token\"]")?.getAttribute("name")).toBe("csrf-token");
        expect(page.document.querySelector("meta[name=\"csrf-token\"]")?.getAttribute("charset")).toBeNull();
        expect(emptyPage.document.querySelector("meta[name=\"csrf-token\"]")?.getAttribute("content")).toBe("");
        expect([page.csrfTokenInMetaTag, emptyPage.csrfTokenInMetaTag, new FakeClientPage().csrfTokenInMetaTag]).toEqual(["token-1", "", null]);
    });

    test("a token written to the tag it has is what the tag holds afterwards, for every later read", () =>
    {
        const page = new FakeClientPage({ csrfToken: "token-1" });

        page.document.querySelector("meta[name=\"csrf-token\"]")?.setAttribute("content", "token-2");

        expect(page.csrfTokenInMetaTag).toBe("token-2");
        expect(page.document.querySelector("meta[name=\"csrf-token\"]")?.getAttribute("content")).toBe("token-2");
        expect(page.createdTagNames).toEqual([]);
    });

    test("an element it made is found as the csrf-token tag only once it is in the head, and only when it is named csrf-token", () =>
    {
        const page = new FakeClientPage();
        const metaTag = page.document.createElement("meta");
        const otherTag = page.document.createElement("meta");

        metaTag.setAttribute("name", "csrf-token");
        metaTag.setAttribute("content", "token-1");
        otherTag.setAttribute("name", "description");
        otherTag.setAttribute("content", "token-9");

        expect(page.csrfTokenInMetaTag).toBeNull();

        page.document.head?.appendChild(otherTag);

        expect(page.csrfTokenInMetaTag).toBeNull();

        page.document.head?.appendChild(metaTag);

        expect(page.csrfTokenInMetaTag).toBe("token-1");
        expect(page.createdTagNames).toEqual(["meta", "meta"]);
    });

    test("its head refuses an element the page did not make", () =>
    {
        const page = new FakeClientPage();
        const elementOfAnotherPage = new FakeClientPage().document.createElement("meta");

        expect(() => page.document.head?.appendChild({ getAttribute: () => "csrf-token" })).toThrow("did not make");
        expect(() => page.document.head?.appendChild(elementOfAnotherPage)).toThrow("did not make");
    });

    test("a page built with no head has none to add a tag to", () =>
    {
        expect(new FakeClientPage({ hasHead: false }).document.head).toBeNull();
        expect(new FakeClientPage().document.head).not.toBeNull();
    });

    test("a page with no token has no tag, and any other selector finds nothing; every selector asked is recorded", () =>
    {
        const page = new FakeClientPage({ csrfToken: "token-1" });

        expect(new FakeClientPage().document.querySelector("meta[name=\"csrf-token\"]")).toBeNull();
        expect(page.document.querySelector("meta[name=\"other\"]")).toBeNull();
        expect(page.selectorsAsked).toEqual(["meta[name=\"other\"]"]);
    });
});
