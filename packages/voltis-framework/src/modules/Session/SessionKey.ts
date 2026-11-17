/**
 * A typed key into the session, made by `SessionSchema.define()`: it
 * carries where its value is stored and, in its type alone, what the
 * value is.
 */
export class SessionKey<ValueType>
{
    public static readonly displayName: string = "SessionKey";

    /** Tells this key from a former name's, which cannot be written. */
    public readonly kind = "value" as const;

    /** Carries the value's type. Nothing is stored in it. */
    protected declare readonly valueType?: ValueType;

    /** `storedKey` is the namespace and the stored name joined: `cart.items`. */
    public constructor(public readonly storedKey: string)
    {
        Object.freeze(this);
    }
}
