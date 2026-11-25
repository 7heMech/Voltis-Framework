/**
 * Where a `${…}` sits in a template's HTML, which decides how its value
 * is written:
 *
 * - `Text`: between tags. Text is escaped; a template, a view, trusted
 *   HTML or an array of these is rendered in place, a template compiled
 *   for the place it sits in, and HTML from `sanitise()` refused inside
 *   SVG or MathML.
 * - `PlainText`: inside an HTML `<title>` or `<textarea>`, where the
 *   browser reads no tags. Text and numbers only, escaped. Inside SVG a
 *   `<title>` holds markup, so a value there is `Text`.
 * - `AttributeValue`: inside a quoted attribute value. Text and numbers
 *   only, escaped.
 * - `StyleAttributeValue`: inside a quoted `style` attribute. Takes what
 *   `styles()` returns and nothing else, since the value is read as CSS.
 * - `TagAttributes`: inside a tag, between its attributes. Takes a set
 *   of attributes and nothing else.
 *
 * A value inside a quoted URL attribute is not a position of its own:
 * the whole attribute value is checked as one URL.
 */
export const SlotPosition = {
    Text: "text",
    PlainText: "plain-text",
    AttributeValue: "attribute-value",
    StyleAttributeValue: "style-attribute-value",
    TagAttributes: "tag-attributes",
} as const;

export type SlotPosition = typeof SlotPosition[keyof typeof SlotPosition];
