import type { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";

/**
 * Whether the template compiler could follow an end tag: `followed` when
 * it knows which elements the tag closes, if any, and `refused` with the
 * reason when a browser could close other elements or ignore the tag.
 */
export type EndTagOutcome =
    | { readonly outcome: "followed" }
    | { readonly outcome: "refused"; readonly reason: TemplatePositionReason };
