import { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";

/** A method or an accessor as its class defines it. */
type ClassMember = (this: unknown, ...memberArguments: unknown[]) => unknown;

/**
 * Puts the ownership check in front of every method and accessor an
 * entity's classes define, so one called on an entity the calling code
 * may not use is refused as a read through the entity is. A read through
 * the entity already checks, at its proxy; what this closes is a member
 * borrowed from the class's prototype — `Order.prototype.getTotal.call(
 * cachedOrder)` — since the `#private` fields such a member reads are
 * the one part of an entity no trap sees.
 *
 * Each prototype in the entity's chain is guarded once, the first time
 * an entity of its class is made with the unit of work bound, and keeps
 * its guards from then on: a guarded member checks the object it runs
 * on, so it passes for an entity no request owns, built in a unit test
 * or outside any request. A member's name and arity are kept. A member
 * defined as non-configurable cannot be replaced, and stays unguarded,
 * as does one taken from the prototype before the first entity of its
 * class was made.
 */
export class EntityMethodGuard
{
    public static readonly displayName: string = "EntityMethodGuard";

    // Every prototype guarded so far. Guarding walks a chain from the
    // entity's own class upward, and stops at a guarded prototype, since
    // its own chain was guarded with it.
    private static readonly GUARDED_PROTOTYPES: WeakSet<object> = new WeakSet();

    /** Guards the methods and accessors of `entity`'s class chain, once per prototype. */
    public static guard(entity: object): void
    {
        let prototype = Object.getPrototypeOf(entity) as object | null;

        while (prototype !== null && prototype !== Object.prototype && EntityMethodGuard.GUARDED_PROTOTYPES.has(prototype) === false)
        {
            EntityMethodGuard.GUARDED_PROTOTYPES.add(prototype);
            EntityMethodGuard.guardOwnMembers(prototype);
            prototype = Object.getPrototypeOf(prototype) as object | null;
        }
    }

    private static guardOwnMembers(prototype: object): void
    {
        for (const key of Reflect.ownKeys(prototype))
        {
            const descriptor = Reflect.getOwnPropertyDescriptor(prototype, key);

            if (key === "constructor" || descriptor === undefined || descriptor.configurable !== true)
            {
                continue;
            }

            if (typeof descriptor.value === "function")
            {
                Reflect.defineProperty(prototype, key, { ...descriptor, value: EntityMethodGuard.guarded(descriptor.value as ClassMember, EntityMethodGuard.memberNameOf(key, "")) });
            }
            else if (descriptor.get !== undefined || descriptor.set !== undefined)
            {
                const guardedDescriptor: PropertyDescriptor = { ...descriptor };

                if (descriptor.get !== undefined)
                {
                    guardedDescriptor.get = EntityMethodGuard.guarded(descriptor.get as ClassMember, EntityMethodGuard.memberNameOf(key, "get "));
                }

                if (descriptor.set !== undefined)
                {
                    guardedDescriptor.set = EntityMethodGuard.guarded(descriptor.set as ClassMember, EntityMethodGuard.memberNameOf(key, "set "));
                }

                Reflect.defineProperty(prototype, key, guardedDescriptor);
            }
        }
    }

    /**
     * The name a class gives the member it defines under `key`, read off
     * the key rather than the member, so nothing reads a function's
     * `name`: the key itself, after `get ` or `set ` for an accessor,
     * and a symbol key's description in brackets.
     */
    private static memberNameOf(key: string | symbol, accessorPrefix: "" | "get " | "set "): string
    {
        if (typeof key === "string")
        {
            return accessorPrefix + key;
        }

        return key.description === undefined ? accessorPrefix : `${accessorPrefix}[${key.description}]`;
    }

    /**
     * `member`, run only once the object it is called on may be used by
     * the calling code, named `memberName` with the member's arity.
     */
    private static guarded(member: ClassMember, memberName: string): ClassMember
    {
        const guardedMember = function(this: unknown, ...memberArguments: unknown[]): unknown
        {
            if (typeof this === "object" && this !== null)
            {
                UnitOfWorkState.requireUsableObject(this);
            }

            return Reflect.apply(member, this, memberArguments);
        };

        Object.defineProperty(guardedMember, "name", { value: memberName });
        Object.defineProperty(guardedMember, "length", { value: member.length });

        return guardedMember;
    }
}
