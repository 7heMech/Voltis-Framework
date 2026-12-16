/** How `StringLeafWalker.walk()` treats a structure, beside the function it applies to each string. */
export type StringLeafWalkOptions = {
    /**
     * Called with the name of each object property the walk reaches. A
     * property it answers `true` for is left as it is, with everything
     * nested under it: none of its strings is passed to the leaf function.
     * Each property is asked about once, however many strings it holds.
     */
    readonly skipProperty?: (propertyName: string) => boolean;
};
