/**
 * How a browser reads what follows a start tag, up to the tag's end tag:
 *
 * - `Markup`: as HTML, with tags.
 * - `RawText`: as text with no tags and no character references, as in a
 *   `<script>`, a `<style>`, an `<xmp>`, an `<iframe>`, a `<noembed>` or
 *   a `<noframes>`.
 * - `EscapableText`: as text with character references but no tags, as
 *   in a `<title>` or a `<textarea>`.
 *
 * Only an HTML element changes how its content is read. An SVG or MathML
 * element's content is markup, whatever its name.
 */
export const TagContent = {
    Markup: "markup",
    RawText: "raw-text",
    EscapableText: "escapable-text",
} as const;

export type TagContent = typeof TagContent[keyof typeof TagContent];
