/** Everything `HtmlPlacementReader.read()` found, in document order. */
export type HtmlReading = {
    /** Each run of text, with the elements open around it, outermost first, tag names lower-cased. */
    readonly textNodes: readonly { readonly text: string; readonly ancestors: readonly string[] }[];

    /**
     * Each attribute, with its element, the elements open around that
     * element, and every attribute of the element in the order written,
     * names lower-cased.
     */
    readonly attributes: readonly {
        readonly element: string;
        readonly ancestors: readonly string[];
        readonly name: string;
        readonly value: string;
        readonly elementAttributes: readonly (readonly [name: string, value: string])[];
        readonly attributeIndex: number;
    }[];

    /** The text of each comment. */
    readonly comments: readonly string[];
};
