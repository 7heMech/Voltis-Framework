import { describe, expect, test } from "bun:test";

import { CsrfTokenTags } from "@voltis/modules/View/Forms/CsrfTokenTags";

/**
 * The CSRF token reaches a form as a hidden `_token` field, and a
 * page's scripts as a `csrf-token` meta tag, which `voltis/client` reads.
 * The names are fixed: the server's check and the client read them. The
 * token is escaped, as any value written into an attribute is.
 */
describe("CsrfTokenTags", () =>
{
    test("the hidden field is named _token and carries the token", () =>
    {
        expect(CsrfTokenTags.FIELD_NAME).toBe("_token");
        expect(CsrfTokenTags.hiddenInputField("abc123").html).toBe("<input type=\"hidden\" name=\"_token\" value=\"abc123\">");
    });

    test("the meta tag is named csrf-token and carries the token", () =>
    {
        expect(CsrfTokenTags.META_NAME).toBe("csrf-token");
        expect(CsrfTokenTags.metaTag("abc123").html).toBe("<meta name=\"csrf-token\" content=\"abc123\">");
    });

    test("a token is escaped, so it can never end the attribute it is written in", () =>
    {
        expect(CsrfTokenTags.hiddenInputField("\"><script>").html).toBe("<input type=\"hidden\" name=\"_token\" value=\"&quot;&gt;&lt;script&gt;\">");
        expect(CsrfTokenTags.metaTag("'&").html).toBe("<meta name=\"csrf-token\" content=\"&#x27;&amp;\">");
    });
});
