import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

// Minimal HTTP config for the bracket-key input-expansion feature suite.
// Direct-connection mode — no trusted proxies.
//
// The `bracketExpansion` limits are deliberately TINY (and well below the
// framework's secure defaults of maxDepth 16 / maxFields 1000) so the
// breach cases are cheap to trigger and, more importantly, prove the
// limits flow from THIS config file through to the assembled parser: a
// request that exceeds these specific numbers must be rejected, which only
// happens if `config/http.ts -> HttpFrameworkModule -> BracketKeyExpander`
// is wired end to end.
export const httpConfig: HttpConfigShape = {
    // The one required value — 16 MiB, matching the create-voltis default.
    maxBodySize: 16 * 1024 * 1024,
    trustedProxies: "",
    bracketExpansion: {
        maxDepth: 4,
        maxFields: 8,
    },
};
