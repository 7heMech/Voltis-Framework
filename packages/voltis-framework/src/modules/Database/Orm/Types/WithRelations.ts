import type { AnyRelationLoad } from "@voltis/modules/Database/Orm/Types/RelationLoad";

/** What one loaded relation's property holds. */
type LoadedValue<Load> = Load extends AnyRelationLoad
    ? Load["cardinality"] extends "many"
        ? readonly WithRelations<Load["row"], Load["nested"]>[]
        : Load["cardinality"] extends "one"
            ? WithRelations<Load["row"], Load["nested"]>
            : WithRelations<Load["row"], Load["nested"]> | null
    : never;

/**
 * A row with the relations `Loads` names loaded onto it: a list for a
 * many-relation, one related row for a required one, and one or `null`
 * otherwise, each with its own loads. With no loads, the row itself.
 *
 * An intersection, never a conditional type, so a row's columns and
 * the relations already known stay readable while `Loads` is still
 * generic — inside a repository's own methods, where its defaults are.
 */
export type WithRelations<RowType, Loads> = RowType & { readonly [Name in keyof Loads]: LoadedValue<Loads[Name]> };
