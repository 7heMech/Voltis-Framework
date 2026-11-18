import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";
import type { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";

/**
 * What a view's helpers can reach while the view renders: the context of
 * the render, which whoever started the render supplied, and the services
 * the renderer itself holds.
 */
export type ViewRenderBinding = {
    readonly context: ViewRenderContext;
    readonly sanitiser: HtmlSanitiser;
};
