/**
 * The namespace an element belongs to, which decides the rules a browser
 * reads the tags and text inside it by. An element is in SVG's or
 * MathML's from the `<svg>` or `<math>` that opens it until the browser
 * goes back to HTML.
 */
export const ElementNamespace = {
    Html: "html",
    Svg: "svg",
    MathMl: "math",
} as const;

export type ElementNamespace = typeof ElementNamespace[keyof typeof ElementNamespace];
