/**
 * What a view's `stack()` returns: the place in a page where everything
 * pushed to that stack is written.
 *
 *   ```ts
 *   html`<head>${ this.stack("head") }</head>`
 *   ```
 *
 * Application code is given this as a type and never as a class, so the
 * only way to make one is `stack()`.
 */
export class StackOutlet
{
    public static readonly displayName: string = "StackOutlet";

    // A registry symbol for the reason `Template` gives: recognised across
    // copies of this module, and never carried by request data.
    private static readonly BRAND: symbol = Symbol.for("voltis.view.stackOutlet");

    /** The name of the stack written here. */
    public readonly name: string;

    public constructor(name: string)
    {
        this.name = name;

        Object.defineProperty(this, StackOutlet.BRAND, { value: true });
        Object.freeze(this);
    }

    public static isStackOutlet(candidate: unknown): candidate is StackOutlet
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[StackOutlet.BRAND] === true
            && typeof (candidate as { name?: unknown }).name === "string";
    }
}
