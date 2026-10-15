import type { AnyLoadStep } from "@voltis/modules/Database/Orm/Types/LoadStep";
import type { LoadsOfSteps } from "@voltis/modules/Database/Orm/Types/LoadsOfSteps";

/** A union of object types as their intersection. */
type IntersectionOf<Union> = (Union extends unknown ? (value: Union) => void : never) extends (value: infer Intersection) => void
    ? Intersection
    : never;

/** The loads one handle asks for, by its path. */
type LoadsOfHandle<Handle> = Handle extends { readonly $loads: { readonly steps: infer Steps extends readonly AnyLoadStep[] } }
    ? LoadsOfSteps<Steps>
    : never;

/**
 * The loads a list of handles asks for, merged: handles that share a
 * relation load it once, with their nested relations combined.
 */
export type HandleLoads<Handles extends readonly unknown[]> = IntersectionOf<LoadsOfHandle<Handles[number]>>;
