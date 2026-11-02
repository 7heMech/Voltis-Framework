import type { OwnedChildren } from "@voltis/modules/Database/Orm/Types/OwnedChildren";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";

/**
 * Which parts an object owns, read through its binding's part
 * declarations, and whether two such readings hold the same objects.
 * A part is the same part by identity: an aggregate holds its parts as
 * objects, and the unit of work tracks each object it loaded.
 */
export class PartMembership
{
    public static readonly displayName: string = "PartMembership";

    /**
     * The parts `owner` holds now, by part name, each list copied, so
     * nothing in it changes with the owner. Empty for an object whose
     * binding declares no parts.
     */
    public static childrenOf(binding: PersistenceBinding, owner: object): OwnedChildren
    {
        const ownedChildren = new Map<string, readonly object[]>();

        for (const ownedPart of binding.ownedParts)
        {
            ownedChildren.set(ownedPart.name, ownedPart.part.childrenOf(owner));
        }

        return ownedChildren;
    }

    /**
     * Whether two readings hold the same parts under every part name,
     * compared by identity and ignoring order.
     */
    public static isSame(left: OwnedChildren, right: OwnedChildren): boolean
    {
        const partNames = new Set([...left.keys(), ...right.keys()]);

        for (const partName of partNames)
        {
            const leftChildren = left.get(partName) ?? [];
            const rightChildren = right.get(partName) ?? [];

            if (leftChildren.length !== rightChildren.length)
            {
                return false;
            }

            const rightSet = new Set(rightChildren);

            if (leftChildren.some((child) => rightSet.has(child) === false))
            {
                return false;
            }
        }

        return true;
    }
}
