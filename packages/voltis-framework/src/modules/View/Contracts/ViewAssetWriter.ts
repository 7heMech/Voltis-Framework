import type { TrustedHtml } from "@voltis/modules/View/TrustedHtml";

/**
 * What a view's `assets()` writes through: the front-end tags of the
 * page being rendered. The render pass implements it, so the tags carry
 * the nonce of that render, and a file two calls both need is linked
 * once in the page.
 */
export interface ViewAssetWriter
{
    /**
     * The tags that load the front-end entry `entry` in the page.
     * Throws `AssetEntryNotFoundError` for an entry the front end does
     * not have, and `AssetManifestMissingError` when there is no build
     * to read.
     */
    assetTags(entry: unknown): TrustedHtml;
}
