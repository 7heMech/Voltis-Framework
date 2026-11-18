/**
 * What one render of a view can reach beyond the view's own props. The
 * renderer gives it to every view it renders, the nested ones included.
 *
 * The View module declares it and knows nothing of what stands behind
 * it, so a view renders the same way in an HTTP response and anywhere
 * else: whoever starts the render supplies the context.
 */
export interface ViewRenderContext
{
    /**
     * The content security policy nonce of the response being rendered,
     * or `null` when no nonce is in play: the policy does not use one,
     * or the render is not for a response.
     */
    readonly nonce: string | null;
}
