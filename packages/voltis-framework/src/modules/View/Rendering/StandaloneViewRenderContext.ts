import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";

/**
 * The context of a render that is not for an HTTP response: a view
 * rendered to a string by a command, a job, or anything else that holds a
 * `ViewRenderer`. No response means no content security policy, so no
 * nonce.
 */
export class StandaloneViewRenderContext implements ViewRenderContext
{
    public readonly nonce: string | null = null;
}
