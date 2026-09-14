/**
 * The absolute URLs continuing a keyset walk from either end of a page —
 * `null` where the walk ends. A link exists exactly when the cursor it
 * continues from does.
 */
export type KeysetPageLinks = {
    readonly next: string | null;
    readonly previous: string | null;
};
