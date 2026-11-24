/**
 * Whether an SVG or MathML element is one inside which a browser reads
 * tags as HTML again:
 *
 * - `Html`: an SVG `<foreignObject>`, `<desc>` or `<title>`, or a MathML
 *   `<annotation-xml>` whose encoding is `text/html` or
 *   `application/xhtml+xml`. Every tag and all text inside one is read
 *   as HTML.
 * - `MathMlText`: MathML's `<mi>`, `<mo>`, `<mn>`, `<ms>` and `<mtext>`,
 *   inside which every tag but `<mglyph>` and `<malignmark>` is read as
 *   HTML.
 * - `None`: every other element, HTML's own included.
 */
export const IntegrationPoint = {
    None: "none",
    Html: "html",
    MathMlText: "mathml-text",
} as const;

export type IntegrationPoint = typeof IntegrationPoint[keyof typeof IntegrationPoint];
