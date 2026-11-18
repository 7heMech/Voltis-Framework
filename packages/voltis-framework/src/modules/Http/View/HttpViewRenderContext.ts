import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";

/**
 * The context of a view rendered for an HTTP response: what the view's
 * render can reach of the request it answers.
 */
export class HttpViewRenderContext implements ViewRenderContext
{
    // No response carries a content security policy nonce yet.
    // TODO: read the request's nonce here once the policy can hold one.
    public readonly nonce: string | null = null;
}
