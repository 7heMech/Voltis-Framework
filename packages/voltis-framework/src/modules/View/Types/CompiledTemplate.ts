import type { SlotPosition } from "#voltis/modules/View/Enums/SlotPosition";
import type { MarkupContext } from "#voltis/modules/View/Types/MarkupContext";

/**
 * One piece of a quoted URL attribute's value: text the template wrote,
 * or the value of one `${…}`.
 */
export type UrlValuePart =
    | { readonly kind: "static"; readonly text: string }
    | { readonly kind: "slot"; readonly slotIndex: number };

/**
 * One step of rendering a compiled template, in order:
 *
 * - `static`: text the template wrote, written as it is.
 * - `nonce`: the place a `nonce` attribute goes, just after the name of
 *   a tag the browser's content security policy governs.
 * - `slot`: the value of one `${…}`, written by its position. Its
 *   context is the place it sits in, which a template placed there is
 *   compiled for.
 * - `url-value`: the whole value of a quoted URL attribute that holds at
 *   least one `${…}`, checked as one URL before any of it is written.
 */
export type TemplateOperation =
    | { readonly kind: "static"; readonly text: string }
    | { readonly kind: "nonce" }
    | {
        readonly kind: "slot";
        readonly slotIndex: number;
        readonly position: SlotPosition;
        readonly context: MarkupContext;
        readonly nearbyText: string;
    }
    | {
        readonly kind: "url-value";
        readonly attributeName: string;
        readonly parts: readonly UrlValuePart[];
        readonly nearbyText: string;
    };

/**
 * What the compiler makes of one template's text: the steps that render
 * it. Built once for each place a template is written in the source, and
 * kept for every later render of it.
 */
export type CompiledTemplate = {
    readonly operations: readonly TemplateOperation[];
};
