import type { ViewAssetWriter } from "@voltis/modules/View/Contracts/ViewAssetWriter";
import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";
import type { ViewStackWriter } from "@voltis/modules/View/Contracts/ViewStackWriter";
import type { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";

/**
 * What a view's helpers can reach while the view renders: the context of
 * the render, which whoever started the render supplied, the services
 * the renderer itself holds, and the stacks and the front-end tags of the
 * page being rendered.
 */
export type ViewRenderBinding = {
    readonly context: ViewRenderContext;
    readonly sanitiser: HtmlSanitiser;
    readonly stacks: ViewStackWriter;
    readonly assets: ViewAssetWriter;
};
