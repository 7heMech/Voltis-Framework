// ---------------------------------------------------------------------------
// View module public API — `voltis/view`
// ---------------------------------------------------------------------------
//
// Server-rendered views: a `View` class whose `render()` returns an `html`
// template, with every value written by where it sits in the HTML.

// The base every view extends
export { View } from "@voltis/modules/View/View";

// The template tag, and the one way to write HTML unescaped
export { html } from "@voltis/modules/View/Helpers/html";
export { raw } from "@voltis/modules/View/Helpers/raw";

// Renders a view to a string where there is no response to send — inject
// it into a command, a job or a service
export { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";

// What `html` and `raw()` return. Types only: a template is made by the
// tag, and trusted HTML by `raw()`, never by `new`
export type { Template } from "@voltis/modules/View/Template";
export type { TrustedHtml } from "@voltis/modules/View/TrustedHtml";

// ViewError is the family of everything the view layer could not do — a
// template with a value where none can be written, a value that cannot be
// rendered, a helper called where it has nothing to read
export { ViewError } from "@voltis/modules/View/Errors/ViewError";
export { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
export { UnrenderableValueError } from "@voltis/modules/View/Errors/UnrenderableValueError";
export { InvalidRawHtmlError } from "@voltis/modules/View/Errors/InvalidRawHtmlError";
export { ViewHelperUnavailableError } from "@voltis/modules/View/Errors/ViewHelperUnavailableError";
export { ViewNestingError } from "@voltis/modules/View/Errors/ViewNestingError";
