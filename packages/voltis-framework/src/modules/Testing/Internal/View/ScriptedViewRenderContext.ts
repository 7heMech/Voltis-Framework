import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";
import type { ViewSessionReader } from "@voltis/modules/View/Contracts/ViewSessionReader";
import type { ViewUrlBuilder } from "@voltis/modules/View/Contracts/ViewUrlBuilder";
import type { LinkOptions } from "@voltis/modules/View/Types/LinkOptions";
import { RenderKind } from "@voltis/modules/View/Enums/RenderKind";
import type { LinkParameters } from "@voltis/modules/View/Types/LinkParameters";
import type { RenderContextCall } from "@voltis/modules/Testing/Internal/View/Types/RenderContextCall";
import type { ScriptedRenderContextOptions } from "@voltis/modules/Testing/Internal/View/Types/ScriptedRenderContextOptions";

/**
 * A render context answered from a script, so a View test reaches the
 * form and link helpers with nothing from Http: the nonce, a session's
 * old input, errors and CSRF token, and links built by a function the
 * test gives. Every call a render makes on the context is recorded in
 * order, so a case can assert what a helper read, or that it read
 * nothing.
 *
 * Leaving `session` or `links` out answers `null`, as a render with no
 * session or no URL generator does.
 */
export class ScriptedViewRenderContext implements ViewRenderContext
{
    public static readonly displayName: string = "ScriptedViewRenderContext";

    public readonly kind: RenderKind = RenderKind.Page;

    public readonly nonce: string | null;

    /** Every call a render made on this context, in order. */
    public readonly calls: RenderContextCall[] = [];

    private readonly options: ScriptedRenderContextOptions;

    public constructor(options: ScriptedRenderContextOptions = {})
    {
        this.options = options;
        this.nonce = options.nonce ?? null;
    }

    public sessionReader(): ViewSessionReader | null
    {
        this.calls.push({ method: "sessionReader" });

        const session = this.options.session;

        if (session === undefined || session === null)
        {
            return null;
        }

        const calls = this.calls;

        return {
            oldInput: function ()
            {
                calls.push({ method: "oldInput" });

                return session.oldInput ?? {};
            },
            errors: function ()
            {
                calls.push({ method: "errors" });

                return session.errors ?? {};
            },
            csrfToken: function ()
            {
                calls.push({ method: "csrfToken" });

                return session.csrfToken ?? "scripted-csrf-token";
            },
        };
    }

    public urlBuilder(): ViewUrlBuilder | null
    {
        this.calls.push({ method: "urlBuilder" });

        const links = this.options.links;

        if (links === undefined || links === null)
        {
            return null;
        }

        const calls = this.calls;

        return {
            route: function (name: string, parameters: LinkParameters | undefined, options: Required<LinkOptions>): string
            {
                calls.push({ method: "route", name: name, parameters: parameters, absolute: options.absolute });

                return links.route(name, parameters, options);
            },
            to: function (path: string, query: LinkParameters | undefined, options: Required<LinkOptions>): string
            {
                calls.push({ method: "to", path: path, query: query, absolute: options.absolute });

                return links.to(path, query, options);
            },
        };
    }

    /** The methods called, in order, without their arguments. */
    public calledMethods(): readonly string[]
    {
        return this.calls.map((call) => call.method);
    }
}
