import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";
import type { ViewSessionReader } from "@voltis/modules/View/Contracts/ViewSessionReader";
import type { ViewUrlBuilder } from "@voltis/modules/View/Contracts/ViewUrlBuilder";
import { RenderKind } from "@voltis/modules/View/Enums/RenderKind";

/**
 * The context of a render that is not for an HTTP response: a view
 * rendered to a string by a command, a job, or anything else that holds a
 * `ViewRenderer`. No response means no content security policy, so no
 * nonce, and no request means no session to read and nothing to build
 * links with.
 */
export class StandaloneViewRenderContext implements ViewRenderContext
{
    public readonly kind: RenderKind = RenderKind.Page;

    public readonly nonce: string | null = null;

    public sessionReader(): ViewSessionReader | null
    {
        return null;
    }

    public urlBuilder(): ViewUrlBuilder | null
    {
        return null;
    }
}
