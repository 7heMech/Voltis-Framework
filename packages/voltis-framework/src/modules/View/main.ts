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

// Cleans HTML a visitor wrote. A view reaches it through `sanitise()`;
// inject it into a service to clean HTML once, when it is stored
export { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";

// What the sanitiser keeps. `sanitise()` uses the standard policy when it
// is given none; build on it to keep more, such as images
export { SanitisationPolicy } from "@voltis/modules/View/Sanitisation/SanitisationPolicy";

// What `html` and `raw()` return. Types only: a template is made by the
// tag, and trusted HTML by `raw()`, the sanitiser and a view's helpers,
// never by `new`
export type { Template } from "@voltis/modules/View/Template";
export type { TrustedHtml } from "@voltis/modules/View/TrustedHtml";

// What a view's `attributes()` takes and returns
export type { AttributeSet } from "@voltis/modules/View/AttributeSet";
export type { AttributeMap } from "@voltis/modules/View/Types/AttributeMap";

// What a view's `stack()` returns: the place where content views push
// with `pushTo()` is written
export type { StackOutlet } from "@voltis/modules/View/StackOutlet";

// ViewError is the family of everything the view layer could not do — a
// template with a value where none can be written, a value that cannot be
// rendered, a helper called where it has nothing to read, a front-end
// entry or build that is not there
export { ViewError } from "@voltis/modules/View/Errors/ViewError";
export { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
export { UnrenderableValueError } from "@voltis/modules/View/Errors/UnrenderableValueError";
export { InvalidRawHtmlError } from "@voltis/modules/View/Errors/InvalidRawHtmlError";
export { ViewHelperUnavailableError } from "@voltis/modules/View/Errors/ViewHelperUnavailableError";
export { ViewNestingError } from "@voltis/modules/View/Errors/ViewNestingError";
export { InvalidRenderResultError } from "@voltis/modules/View/Errors/InvalidRenderResultError";
export { InvalidRenderableError } from "@voltis/modules/View/Errors/InvalidRenderableError";
export { InvalidAttributeNameError } from "@voltis/modules/View/Errors/InvalidAttributeNameError";
export { InvalidSanitiserInputError } from "@voltis/modules/View/Errors/InvalidSanitiserInputError";
export { InvalidSanitisationPolicyError } from "@voltis/modules/View/Errors/InvalidSanitisationPolicyError";
export { JsonDataBlockError } from "@voltis/modules/View/Errors/JsonDataBlockError";
export { ViewStackError } from "@voltis/modules/View/Errors/ViewStackError";
export { InvalidStyleDeclarationError } from "@voltis/modules/View/Errors/InvalidStyleDeclarationError";
export { ViewKindMismatchError } from "@voltis/modules/View/Errors/ViewKindMismatchError";
export { AssetEntryNotFoundError } from "@voltis/modules/View/Errors/AssetEntryNotFoundError";
export { AssetManifestMissingError } from "@voltis/modules/View/Errors/AssetManifestMissingError";
export { AssetManifestInvalidError } from "@voltis/modules/View/Errors/AssetManifestInvalidError";
