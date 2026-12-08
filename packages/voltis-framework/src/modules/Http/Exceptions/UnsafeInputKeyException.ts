import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { RequestInputSurface } from "@voltis/modules/Http/Enums/RequestInputSurface";
import type { DangerousJsonKeyError } from "@voltis/modules/Utilities/PrototypeSafeJson/Errors/DangerousJsonKeyError";

/**
 * Thrown when a request's body or query string parses cleanly but holds
 * a key that would change an object's prototype once the input is
 * merged into another object: an own `__proto__` key, or a
 * `constructor` key whose object value holds a `prototype` key.
 * Renders as HTTP 400 Bad Request, with the code `unsafe_input_key`.
 *
 * Reading such a key is harmless. The danger is later code that copies
 * the input into another object with `Object.assign()` or a deep
 * merge: the target's prototype is then replaced, and a deep merge can
 * reach `Object.prototype` itself, which every ordinary object in the
 * process inherits from. The framework refuses the input as each view
 * of it is built (`InputPrototypeKeyGuard`), so `request.json()`, the
 * field accessors, `validate()`, the expanded query and the input
 * transforms never hand it on; only the raw `text()` and `bytes()`
 * return the body as sent. The rules are `PrototypeSafeJson`'s, so a
 * `constructor` key holding a plain value, or a `prototype` key on its
 * own, is ordinary data and is accepted.
 *
 * The client is told which key was refused and whether it was in the
 * body or the query string. Where in the input the key sat is kept in
 * the message, for the server's log and handlers, and is not sent: it
 * is built from the client's own keys and is as long as the input's
 * nesting. The `DangerousJsonKeyError` that found the key is kept as
 * `cause`.
 *
 * It is a different class from `MalformedBodyException`, so
 * `request.tryJson()` lets it unwind rather than turning it into a
 * branch the handler might answer by parsing `request.text()` itself,
 * without the guard.
 */
export class UnsafeInputKeyException extends HttpException
{
    public static override readonly displayName: string = "UnsafeInputKeyException";

    /** Whether the refused key was in the request's body or its query string. */
    public readonly surface: RequestInputSurface;

    /** The refused key: `__proto__`, or `constructor` holding a `prototype` key. */
    public readonly keyName: string;

    public constructor(dangerousKeyError: DangerousJsonKeyError, surface: RequestInputSurface)
    {
        const refusedKey = UnsafeInputKeyException.describeRefusedKey(dangerousKeyError.keyName);
        const surfaceName = UnsafeInputKeyException.describeSurface(surface);

        super(
            HttpStatus.BAD_REQUEST,
            "unsafe_input_key",
            `The ${surfaceName} has ${refusedKey} in the object at ${dangerousKeyError.jsonPath}, which is not accepted.`,
            {
                cause: dangerousKeyError,
                clientMessage: `The ${surfaceName} has ${refusedKey}, which is not accepted.`,
            }
        );
        this.name = "UnsafeInputKeyException";
        this.surface = surface;
        this.keyName = dangerousKeyError.keyName;
    }

    private static describeRefusedKey(keyName: string): string
    {
        return keyName === "constructor"
            ? 'a "constructor" key holding a "prototype" key'
            : `a "${keyName}" key`;
    }

    private static describeSurface(surface: RequestInputSurface): string
    {
        return surface === RequestInputSurface.Query
            ? "query string"
            : "request body";
    }
}
