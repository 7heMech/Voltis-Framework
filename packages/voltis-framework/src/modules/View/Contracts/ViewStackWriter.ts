/**
 * What a view's `pushTo()` writes through: the stacks of the page being
 * rendered. The render pass implements it, so what is pushed is rendered
 * by the same pass, with the same context, as the page itself.
 */
export interface ViewStackWriter
{
    /**
     * Add `content` to the stack named `stackName`, to be written where
     * the page places that stack. Throws `ViewStackError` for a name that
     * is not text, or content that is not an html template or trusted
     * HTML.
     */
    pushTo(stackName: unknown, content: unknown): void;
}
