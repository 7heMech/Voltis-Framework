import type { LinkParameters } from "@voltis/modules/View/Types/LinkParameters";

/** One call a render made on a `ScriptedViewRenderContext`, with what it was given. */
export type RenderContextCall =
    | { readonly method: "sessionReader" }
    | { readonly method: "urlBuilder" }
    | { readonly method: "oldInput" }
    | { readonly method: "errors" }
    | { readonly method: "csrfToken" }
    | {
        readonly method: "route";
        readonly name: string;
        readonly parameters: LinkParameters | undefined;
        readonly absolute: boolean;
    }
    | {
        readonly method: "to";
        readonly path: string;
        readonly query: LinkParameters | undefined;
        readonly absolute: boolean;
    };
