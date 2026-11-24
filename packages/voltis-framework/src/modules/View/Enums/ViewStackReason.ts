/**
 * Why a stack could not be used, carried by `ViewStackError`.
 */
export const ViewStackReason = {
    /** Content was pushed to a stack that no view in the page placed. */
    NothingPlaced: "nothing-placed",

    /** One stack was placed more than once in a page. */
    PlacedTwice: "placed-twice",

    /** A stack was placed somewhere other than between tags. */
    NotBetweenTags: "not-between-tags",

    /** A stack was placed inside content that was itself pushed to a stack. */
    PlacedInPushedContent: "placed-in-pushed-content",

    /** A stack was placed inside SVG, MathML or a `<noscript>`. */
    PlacedInsideSvgMathOrNoscript: "placed-inside-svg-math-or-noscript",

    /** A stack's name was not text, or was empty. */
    InvalidName: "invalid-name",

    /** What was pushed was neither an html template nor trusted HTML. */
    InvalidContent: "invalid-content",
} as const;

export type ViewStackReason = typeof ViewStackReason[keyof typeof ViewStackReason];
