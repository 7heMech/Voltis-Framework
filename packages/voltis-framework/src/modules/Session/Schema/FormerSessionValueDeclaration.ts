/**
 * One entry of a session schema, as `SessionSchema.former()` declares it:
 * the name a value used to be stored under, with the type it had then.
 */
export class FormerSessionValueDeclaration<ValueType>
{
    public static readonly displayName: string = "FormerSessionValueDeclaration";

    public readonly kind = "former" as const;

    /** Carries the old value's type. Nothing is stored in it. */
    protected declare readonly valueType?: ValueType;

    public constructor(public readonly storedName: string) {}
}
