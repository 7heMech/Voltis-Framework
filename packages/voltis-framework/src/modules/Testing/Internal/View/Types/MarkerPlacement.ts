/** One place a marker landed in parsed HTML. */
export type MarkerPlacement =
    | {
        readonly kind: "text";
        /** The innermost element around the text, or `null` for text outside every element. */
        readonly element: string | null;
        readonly ancestors: readonly string[];
    }
    | {
        readonly kind: "attribute-value";
        readonly element: string;
        readonly attribute: string;
        /** Every attribute of the element, in the order written, names lower-cased. */
        readonly elementAttributes: readonly (readonly [name: string, value: string])[];
        /** Where this attribute is among `elementAttributes`. */
        readonly attributeIndex: number;
    }
    | { readonly kind: "attribute-name"; readonly element: string; readonly attribute: string }
    | { readonly kind: "comment" };
