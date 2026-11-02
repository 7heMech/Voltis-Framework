/**
 * How an entity is claimed by the request it is constructed in — the
 * seam `Entity`'s constructor hands each new entity through. The
 * Database module binds it at boot, so an entity a factory makes inside
 * a request comes back as that request's own, usable only there, as
 * every object a repository hands out is; unbound — a domain unit test,
 * a script with no database — the seam hands the entity back unchanged.
 *
 * Hand-rolled rather than a `GlobalServiceSlot`: the Domain module
 * imports nothing from Container (its purity boundary), and the seam's
 * unbound state is a lazy default, where a slot fails loud. The binding
 * lives on `globalThis` under a `Symbol.for` key, so the framework
 * bundle and a dynamically-imported workspace copy observe one binding,
 * and `reset()` runs from `FrameworkGlobalsReset` through the engine
 * accessor that binds it.
 */

/** Claims an entity for the calling code's request, or hands it back unchanged. */
export type EntityClaim = (entity: object) => object;

type EntityOwnershipBox = {
    claim: EntityClaim | null;
};

const BOX_KEY: unique symbol = Symbol.for("voltis.framework.EntityOwnership.box");

export class EntityOwnership
{
    public static readonly displayName: string = "EntityOwnership";

    public static bind(claim: EntityClaim): void
    {
        EntityOwnership.box().claim = claim;
    }

    /**
     * The entity as its request owns it, or `entity` itself while
     * nothing is bound.
     */
    public static claim<EntityType extends object>(entity: EntityType): EntityType
    {
        const claim = EntityOwnership.box().claim;

        // The claim hands back a proxy over the entity it was given, so
        // the type holds.
        return claim === null ? entity : claim(entity) as EntityType;
    }

    public static isBound(): boolean
    {
        return EntityOwnership.box().claim !== null;
    }

    public static reset(): void
    {
        EntityOwnership.box().claim = null;
    }

    private static box(): EntityOwnershipBox
    {
        const globalBoxes = globalThis as { [BOX_KEY]?: EntityOwnershipBox };

        globalBoxes[BOX_KEY] ??= { claim: null };

        return globalBoxes[BOX_KEY];
    }
}
