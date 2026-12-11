import { describe, expect, test } from "bun:test";

import { VoltisClient } from "#voltis/modules/Client/VoltisClient";
import type { ClientPage, ClientPageElement } from "#voltis/modules/Client/Types/ClientPage";
import { CsrfRequestNames } from "#voltis/modules/Http/Csrf/CsrfRequestNames";
import { CsrfTokenNames } from "#voltis/modules/Session/Csrf/CsrfTokenNames";
import { ScriptedFetch } from "#voltis/modules/Testing/Internal/Client/ScriptedFetch";
import { CsrfTokenTags } from "#voltis/modules/View/Forms/CsrfTokenTags";

/**
 * A CSRF token travels under three names: a form field, a meta tag and
 * a header. Four modules use them, and none may import the others' copy:
 * the View module writes the field and the tag, the client, which runs
 * in a browser, reads the tag and sends the header, the Session module's
 * middleware reads the header and the field, and the Http module refuses
 * the header in a CORS list and files a refused form's message under the
 * field. This guard holds every copy to the Session module's, which is
 * the one a token is checked by.
 */

/**
 * A page whose only element is the tag the server writes, found as a
 * browser's `querySelector()` finds it. The client only reads it here:
 * the answers these cases script carry no token to write back.
 */
function pageHoldingOnly(tagHtml: string): ClientPage
{
    const name = /<meta name="([^"]*)"/u.exec(tagHtml)?.[1];
    const content = /content="([^"]*)"/u.exec(tagHtml)?.[1] ?? null;
    const metaTag: ClientPageElement = {
        getAttribute: (attributeName: string) => (attributeName === "content" ? content : null),
        setAttribute: () =>
        {
            throw new Error("The client wrote to the page, though no answer carried a token.");
        },
    };

    return {
        location: { origin: "https://app.example.com" },
        document: {
            querySelector: function (selectors: string)
            {
                return selectors === `meta[name="${name}"]` ? metaTag : null;
            },
            createElement: function ()
            {
                throw new Error("The client made an element, though no answer carried a token.");
            },
            head: null,
        },
    };
}

describe("the CSRF names the client and the server share", () =>
{
    test("the meta tag the server writes is the one the client reads, and the token goes back in the header the middleware reads", async () =>
    {
        const scripted = new ScriptedFetch().answerEmpty(204);
        const page = pageHoldingOnly(CsrfTokenTags.metaTag("token-from-the-session").html);

        await new VoltisClient({ fetch: scripted.fetch, page: page }).post("/action/events", {});

        expect(scripted.latest.headers[CsrfTokenNames.HEADER_NAME.toLowerCase()]).toBe("token-from-the-session");
        expect(CsrfTokenNames.HEADER_NAME).toBe("X-CSRF-Token");
    });

    test("the form field and the meta tag the View module writes are the ones the middleware reads", () =>
    {
        expect(CsrfTokenTags.FIELD_NAME).toBe(CsrfTokenNames.FORM_FIELD_NAME);
        expect(CsrfTokenTags.META_NAME).toBe(CsrfTokenNames.META_TAG_NAME);
        expect([CsrfTokenNames.FORM_FIELD_NAME, CsrfTokenNames.META_TAG_NAME]).toEqual(["_token", "csrf-token"]);
    });

    test("the Http module's copies, for its CORS refusal and a refused form's message, are the middleware's", () =>
    {
        expect(CsrfRequestNames.HEADER_NAME).toBe(CsrfTokenNames.HEADER_NAME);
        expect(CsrfRequestNames.FORM_FIELD_NAME).toBe(CsrfTokenNames.FORM_FIELD_NAME);
    });
});
