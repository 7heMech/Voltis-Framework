/**
 * The parts an object owns, by part name, each as a list: what a commit's
 * membership diff compares the parts it holds now with. An object that
 * owns no parts — a row, or a part with no parts of its own — has an
 * empty map.
 */
export type OwnedChildren = ReadonlyMap<string, readonly object[]>;
