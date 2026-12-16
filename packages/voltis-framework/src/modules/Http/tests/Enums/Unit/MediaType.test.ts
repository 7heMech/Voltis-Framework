import { describe, expect, test } from "bun:test";
import { MediaType } from "#voltis/modules/Http/Enums/MediaType";

describe("MediaType", () =>
{
    describe("member values are the exact IANA media-type strings", () =>
    {
        // Content negotiation, response Content-Types, and route `produces`
        // declarations all compare against these literals. A typo in any one
        // of them silently breaks matching, so each is pinned to its exact
        // wire string rather than asserted as "a non-empty string".
        test("Json is the bare application/json media type with no charset parameter", () =>
        {
            // Bare on purpose: charset is appended by HttpResponse at encode
            // time, never carried on the negotiation constant.
            expect(MediaType.Json).toBe("application/json");
        });

        test("Html is text/html", () =>
        {
            expect(MediaType.Html).toBe("text/html");
        });

        test("Text is text/plain", () =>
        {
            expect(MediaType.Text).toBe("text/plain");
        });

        test("Xml is application/xml", () =>
        {
            expect(MediaType.Xml).toBe("application/xml");
        });

        test("XmlText is the legacy text/xml media type, distinct from application/xml", () =>
        {
            expect(MediaType.XmlText).toBe("text/xml");
            expect(MediaType.XmlText).not.toBe(MediaType.Xml);
        });

        test("Form is application/x-www-form-urlencoded", () =>
        {
            expect(MediaType.Form).toBe("application/x-www-form-urlencoded");
        });

        test("Multipart is multipart/form-data", () =>
        {
            expect(MediaType.Multipart).toBe("multipart/form-data");
        });

        test("OctetStream is application/octet-stream", () =>
        {
            expect(MediaType.OctetStream).toBe("application/octet-stream");
        });

        test("EventStream is text/event-stream", () =>
        {
            expect(MediaType.EventStream).toBe("text/event-stream");
        });

        test("Any is the bare wildcard */* used to express no preference", () =>
        {
            expect(MediaType.Any).toBe("*/*");
        });
    });

    describe("Regression: no charset parameter leaks into any negotiation constant", () =>
    {
        // Negotiation and matching must never see a charset (the file-level
        // contract). If a `; charset=...` ever crept onto a value, exact
        // media-type matching against an Accept header would break. This
        // canary fails the instant any member gains a parameter or any
        // whitespace — including a tab, which is whitespace HTTP permits
        // around parameters but which `AcceptHeader` does not strip from a
        // bare offered type.
        test("no member value contains a semicolon, space, tab, or charset token", () =>
        {
            for (const value of Object.values(MediaType))
            {
                expect(value).not.toContain(";");
                expect(value).not.toContain(" ");
                expect(value).not.toContain("\t");
                expect(value.toLowerCase()).not.toContain("charset");
            }
        });

        // `AcceptHeader.splitMediaType` splits an offered type on its single
        // `/`; a member missing the slash would degrade to `{ type, subtype:
        // "" }` and silently fail every exact match. This canary pins each
        // constant to a well-formed `type/subtype` shape so a malformed
        // value can never reach negotiation undetected. The wildcard `*/*`
        // satisfies the same shape, so it is not special-cased.
        test("every member splits into a non-empty type and subtype on exactly one slash", () =>
        {
            for (const value of Object.values(MediaType))
            {
                const slashCount = value.split("/").length - 1;

                expect(slashCount).toBe(1);

                const [type, subtype] = value.split("/");

                expect(type!.length).toBeGreaterThan(0);
                expect(subtype!.length).toBeGreaterThan(0);
            }
        });
    });

    describe("const-object shape and the derived union", () =>
    {
        test("exposes exactly the ten documented members and no more", () =>
        {
            // Locks the public surface: a stray extra key (or a removed one)
            // is a deliberate API change that should break this test.
            expect(Object.keys(MediaType).sort()).toEqual(
                [
                    "Any",
                    "EventStream",
                    "Form",
                    "Html",
                    "Json",
                    "Multipart",
                    "OctetStream",
                    "Text",
                    "Xml",
                    "XmlText",
                ].sort(),
            );
        });

        test("every member value is a unique string so no two names collide on the wire", () =>
        {
            const values = Object.values(MediaType);
            const uniqueValues = new Set(values);

            expect(uniqueValues.size).toBe(values.length);
        });

        test("a MediaType value is assignable to the derived union type", () =>
        {
            // Value-level smoke of the `typeof MediaType[keyof ...]` union:
            // the reference must satisfy the type that shares its name. This
            // is the refactor-safe path userland uses
            // (`request.accepts(MediaType.Json)`).
            const negotiated: MediaType = MediaType.Json;

            expect(negotiated).toBe("application/json");
        });

        test("an arbitrary registered media-type literal also inhabits the union", () =>
        {
            // The union is a convenience, not a constraint — a string literal
            // that happens to equal a member is still a valid MediaType, which
            // is why the negotiation methods accept any `string`. Asserting
            // membership of the value set (rather than equality to the very
            // member the literal was copied from) keeps this from collapsing
            // into a `"text/html" === "text/html"` tautology: it fails if the
            // literal ever stops corresponding to a real registered value.
            const custom: MediaType = "text/html";
            const registeredValues: readonly string[] = Object.values(MediaType);

            expect(registeredValues).toContain(custom);
        });
    });
});
