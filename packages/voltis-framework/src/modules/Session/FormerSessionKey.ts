/**
 * A typed key for a name a value used to be stored under, made by
 * `SessionSchema.define()` from `SessionSchema.former()`. It can be read
 * and removed, and never written: `put()` and `flash()` take a
 * `SessionKey` only.
 */
export class FormerSessionKey<ValueType>
{
    public static readonly displayName: string = "FormerSessionKey";

    /** Tells this key from a value's, which can be written. */
    public readonly kind = "former" as const;

    /** Carries the old value's type. Nothing is stored in it. */
    protected declare readonly valueType?: ValueType;

    /** `storedKey` is the namespace and the former stored name joined: `cart.items`. */
    public constructor(public readonly storedKey: string)
    {
        Object.freeze(this);
    }
}
