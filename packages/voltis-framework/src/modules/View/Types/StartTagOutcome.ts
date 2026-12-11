import type { TagContent } from "#voltis/modules/View/Enums/TagContent";
import type { TemplatePositionReason } from "#voltis/modules/View/Enums/TemplatePositionReason";

/**
 * What a start tag means for the text after it, as the template compiler
 * works it out from where the tag sits: how its content is read, and
 * whether it opens a `<noscript>` that a browser with scripting on reads
 * as raw text. A tag that cannot be followed is refused with the reason.
 */
export type StartTagOutcome =
    | { readonly outcome: "read"; readonly content: TagContent; readonly opensNoscript: boolean }
    | { readonly outcome: "refused"; readonly reason: TemplatePositionReason };
