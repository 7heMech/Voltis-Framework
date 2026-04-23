import { describe, expect, test } from "bun:test";
import { ContentTypeHeader } from "@voltis/modules/Http/Headers/ContentTypeHeader";

describe("ContentTypeHeader", () =>
{
    describe("parse() - media type", () =>
    {
        test("extracts a simple media type with no parameters", () =>
        {
            const header = ContentTypeHeader.parse("application/json");

            expect(header.mediaType).toBe("application/json");
        });

        test("lowercases the media type to normalise casing variants", () =>
        {
            const header = ContentTypeHeader.parse("APPLICATION/Json");

            expect(header.mediaType).toBe("application/json");
        });

        test("trims whitespace around the media type", () =>
        {
            const header = ContentTypeHeader.parse("  text/plain  ");

            expect(header.mediaType).toBe("text/plain");
        });

        test("separates the media type from parameters correctly", () =>
        {
            const header = ContentTypeHeader.parse("multipart/form-data; boundary=abc");

            expect(header.mediaType).toBe("multipart/form-data");
        });
    });

    describe("parse() - parameters", () =>
    {
        test("returns undefined for parameters that are not present", () =>
        {
            const header = ContentTypeHeader.parse("application/json");

            expect(header.parameter("charset")).toBeUndefined();
        });

        test("reads unquoted parameter values", () =>
        {
            const header = ContentTypeHeader.parse("text/plain; charset=utf-8");

            expect(header.charset).toBe("utf-8");
        });

        test("reads multiple parameters from the same header", () =>
        {
            const header = ContentTypeHeader.parse("multipart/form-data; charset=utf-8; boundary=abc");

            expect(header.charset).toBe("utf-8");
            expect(header.boundary).toBe("abc");
        });

        test("lowercases parameter names but preserves parameter value casing", () =>
        {
            const header = ContentTypeHeader.parse("text/plain; CharSet=UTF-8");

            expect(header.charset).toBe("UTF-8");
        });

        test("tolerates extra whitespace around parameter separators and equals", () =>
        {
            const header = ContentTypeHeader.parse("multipart/form-data ;  boundary = xyz ");

            expect(header.boundary).toBe("xyz");
        });

        test("allows parameter lookup by any casing via parameter()", () =>
        {
            const header = ContentTypeHeader.parse("text/plain; charset=utf-8");

            expect(header.parameter("CHARSET")).toBe("utf-8");
        });
    });

    describe("parse() - multipart boundary", () =>
    {
        test("reads an unquoted multipart boundary", () =>
        {
            // Standard browser shape, no quoting necessary because the boundary
            // itself contains only token-safe characters.
            const header = ContentTypeHeader.parse("multipart/form-data; boundary=----WebKitFormBoundaryXYZ");

            expect(header.boundary).toBe("----WebKitFormBoundaryXYZ");
        });

        test("strips surrounding quotes from an RFC 2046 quoted boundary", () =>
        {
            // RFC 2046 / 9110 permit the boundary parameter to be quoted. The
            // previous regex-based reader let the literal quote characters leak
            // into the boundary which caused Bun's multipart parser to fail to
            // find delimiters in the body. This test locks that fix in place.
            const header = ContentTypeHeader.parse("multipart/form-data; boundary=\"----WebKitFormBoundaryXYZ\"");

            expect(header.boundary).toBe("----WebKitFormBoundaryXYZ");
        });

        test("unescapes backslash-escaped characters inside a quoted boundary", () =>
        {
            // Reads: boundary="a\"b" → boundary value is a"b
            const header = ContentTypeHeader.parse("multipart/form-data; boundary=\"a\\\"b\"");

            expect(header.boundary).toBe("a\"b");
        });

        test("accepts quoted boundaries containing characters that are not token-safe", () =>
        {
            // Semicolons are the parameter separator outside of a quoted string,
            // so this content-type is only parseable if the quoted-string rules
            // are honoured correctly.
            const header = ContentTypeHeader.parse("multipart/form-data; boundary=\"boundary;with;semicolons\"");

            expect(header.boundary).toBe("boundary;with;semicolons");
        });
    });

    describe("parse() - malformed input", () =>
    {
        test("returns an empty media type and no parameters for an empty header", () =>
        {
            const header = ContentTypeHeader.parse("");

            expect(header.mediaType).toBe("");
            expect(header.boundary).toBeUndefined();
        });

        test("ignores a parameter with no equals sign rather than throwing", () =>
        {
            const header = ContentTypeHeader.parse("text/plain; malformedparam; charset=utf-8");

            expect(header.parameter("malformedparam")).toBeUndefined();
            expect(header.charset).toBe("utf-8");
        });

        test("accepts a trailing semicolon after the media type", () =>
        {
            const header = ContentTypeHeader.parse("text/plain;");

            expect(header.mediaType).toBe("text/plain");
            expect(header.charset).toBeUndefined();
        });

        test("accepts a parameter with an explicitly empty value", () =>
        {
            const header = ContentTypeHeader.parse("text/plain; foo=");

            expect(header.parameter("foo")).toBe("");
        });

        test("does not hang on an unterminated quoted value at end of string", () =>
        {
            // Defensive behaviour for malformed client headers: the parser must
            // still terminate rather than loop forever, and should treat the
            // remainder of the string as the value.
            const header = ContentTypeHeader.parse("multipart/form-data; boundary=\"unterminated");

            expect(header.boundary).toBe("unterminated");
        });
    });
});
