/**
 * What one page already links from the front end, kept for the length
 * of that page's render.
 *
 * A page can call `assets()` more than once: a layout for the entry
 * every page shares, a view for one of its own, a component used twenty
 * times. Two entries often share a chunk or a stylesheet, so each file
 * is claimed here before its tag is written, and a file claimed before
 * gets no second tag.
 */
export class PageAssetLinks
{
    public static readonly displayName: string = "PageAssetLinks";

    private readonly linkedUrls: Set<string> = new Set();
    private hasNonceMetaTag: boolean = false;

    /**
     * Record that the page links `url`. `true` the first time a URL is
     * claimed, when its tag is to be written, and `false` after.
     */
    public claim(url: string): boolean
    {
        if (this.linkedUrls.has(url))
        {
            return false;
        }

        this.linkedUrls.add(url);

        return true;
    }

    /**
     * Record that the page carries the meta tag Vite's code reads the
     * nonce from. `true` the first time, when the tag is to be written,
     * and `false` after: a page needs one.
     */
    public claimNonceMetaTag(): boolean
    {
        if (this.hasNonceMetaTag)
        {
            return false;
        }

        this.hasNonceMetaTag = true;

        return true;
    }
}
