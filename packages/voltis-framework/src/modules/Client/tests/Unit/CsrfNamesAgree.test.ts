import { describe, expect, test } from "bun:test";

import { VoltisClient } from "@voltis/modules/Client/VoltisClient";
import type { ClientPage } from "@voltis/modules/Client/Types/ClientPage";
import { ScriptedFetch } from "@voltis/modules/Testing/Internal/Client/ScriptedFetch";
import { CsrfTokenTags } from "@voltis/modules/View/Forms/CsrfTokenTags";

/**
 * The client reads the CSRF token from the meta tag a view's
 * `csrfMetaTag()` writes, and sends it back in a header. The two halves
 * live apart, the client in the browser and the tag on the server, so
 * this guard holds them to each other: a page made of the tag the
 * server writes gives the client the token. The header's name is pinned
 * as `X-CSRF-Token`. Nothing on the server reads that header yet: the
 * middleware that enforces CSRF comes with the auth module (VOLT-153),
 * which must read the same name, and whose own tests join this guard
 * when it lands.
 */

/** A page whose only element is the tag the server writes, found as a browser's `querySelector()` finds it. */
function pageHoldingOnly(tagHtml: string): ClientPage
{
    const name = /<meta name="([^"]*)"/u.exec(tagHtml)?.[1];
    const content = /content="([^"]*)"/u.exec(tagHtml)?.[1] ?? null;

    return {
        location: { origin: "https://app.example.com" },
        document: {
            querySelector: function (selectors: string)
            {
                return selectors === `meta[name="${name}"]`
                    ? { getAttribute: (attributeName: string) => (attributeName === "content" ? content : null) }
                    : null;
            },
        },
    };
}

describe("the CSRF names the client and the server share", () =>
{
    test("the meta tag the server writes is the one the client reads, and the token goes back as X-CSRF-Token", async () =>
    {
        const scripted = new ScriptedFetch().answerEmpty(204);
        const page = pageHoldingOnly(CsrfTokenTags.metaTag("token-from-the-session").html);

        await new VoltisClient({ fetch: scripted.fetch, page: page }).post("/action/events", {});

        expect(scripted.latest.headers["x-csrf-token"]).toBe("token-from-the-session");
        expect(CsrfTokenTags.META_NAME).toBe("csrf-token");
    });
});
