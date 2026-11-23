import type { ClientPage } from "@voltis/modules/Client/Types/ClientPage";

/**
 * The page `VoltisClient` reads, for its `page` option: an origin, and
 * a `csrf-token` meta tag when one is given. It answers only the one
 * selector the client asks, and records every selector it was asked,
 * so a case can show the client never read the page on a `GET`.
 */
export class FakeClientPage implements ClientPage
{
    public static readonly displayName: string = "FakeClientPage";

    private static readonly CSRF_META_SELECTOR: string = "meta[name=\"csrf-token\"]";

    public readonly location: { readonly origin: string };
    public readonly document: ClientPage["document"];

    /** Every selector the page was asked for, in order. */
    public readonly selectorsAsked: string[] = [];

    /**
     * `csrfToken` is the meta tag's `content`: `null` for a page with no
     * tag at all, and a string (empty included) for a page with one.
     */
    public constructor(options: { readonly origin?: string; readonly csrfToken?: string | null } = {})
    {
        const csrfToken = options.csrfToken ?? null;
        const selectorsAsked = this.selectorsAsked;

        this.location = { origin: options.origin ?? "https://app.example.com" };
        this.document = {
            querySelector: function (selectors: string)
            {
                selectorsAsked.push(selectors);

                if (selectors !== FakeClientPage.CSRF_META_SELECTOR || csrfToken === null)
                {
                    return null;
                }

                return {
                    getAttribute: function (attributeName: string): string | null
                    {
                        return attributeName === "content" ? csrfToken : null;
                    },
                };
            },
        };
    }
}
