import type { ViewUrlBuilder } from "@voltis/modules/View/Contracts/ViewUrlBuilder";

/** What a `ScriptedViewRenderContext` answers with. */
export type ScriptedRenderContextOptions = {
    /** The request's nonce, or `null` for a policy with none. */
    readonly nonce?: string | null;

    /** The session a form helper reads, or `null` for a render with no session. */
    readonly session?: {
        readonly oldInput?: Readonly<Record<string, unknown>>;
        readonly errors?: Readonly<Record<string, readonly string[]>>;
        readonly csrfToken?: string;
    } | null;

    /** What builds a link, or `null` for a render with no URL generator. */
    readonly links?: ViewUrlBuilder | null;
};
