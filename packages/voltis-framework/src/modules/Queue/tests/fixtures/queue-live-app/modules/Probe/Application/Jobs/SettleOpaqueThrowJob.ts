import { Job } from "@voltis/modules/Application/Job";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** The values `SettleOpaqueThrowJob` can throw, named by its payload. */
export type SettleThrownValueKind =
    | "null-prototype"
    | "throwing-to-string"
    | "revoked-proxy"
    | "declared-error"
    | "revoked-constructor"
    | "throwing-name-constructor";

/**
 * An error class whose `displayName` differs from the name it was declared
 * with, so a stored failure shows which of the two named it: the container's
 * metadata knows the declared name, which a minified build keeps, while the
 * `displayName` stands in for any other name the class could carry.
 */
export class SettleDeclaredError extends Error
{
    public static readonly displayName: string = "NotTheDeclaredName";

    public constructor(message: string)
    {
        super(message);
        this.name = "SettleDeclaredError";
    }
}

/**
 * Throws the value its payload names, among them values with no text form:
 * an object with no prototype, one whose `toString()` throws, a revoked
 * proxy, which throws on every read, and objects whose `constructor` is a
 * revoked proxy of a function, or a function whose `name` getter throws.
 * The worker that records the failure must describe and name each without
 * failing itself.
 */
export class SettleOpaqueThrowJob extends Job<ProbeJobPayload & { readonly thrownKind: SettleThrownValueKind }>
{
    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            job: "SettleOpaqueThrowJob",
            thrownKind: this.payload.thrownKind,
            attempt: this.context.attempt,
        });

        throw SettleOpaqueThrowJob.thrownValueOf(this.payload.thrownKind);
    }

    private static thrownValueOf(thrownKind: SettleThrownValueKind): unknown
    {
        switch (thrownKind)
        {
            case "null-prototype":
                return Object.assign(Object.create(null) as Record<string, unknown>, { detail: "has no prototype" });
            case "throwing-to-string":
                return {
                    toString: function(): string
                    {
                        throw new Error("this value refuses to be turned into text");
                    },
                };
            case "revoked-proxy":
            {
                const revocable = Proxy.revocable({}, {});

                revocable.revoke();

                return revocable.proxy;
            }
            case "declared-error":
                return new SettleDeclaredError("thrown as a class the app declared");
            case "revoked-constructor":
            {
                const revocable = Proxy.revocable(function RevokedConstructor(): void {}, {});

                revocable.revoke();

                return { constructor: revocable.proxy };
            }
            case "throwing-name-constructor":
            {
                const nameless = function NamelessConstructor(): void {};

                Object.defineProperty(nameless, "name", {
                    get: function(): string
                    {
                        throw new Error("this constructor refuses to be named");
                    },
                });

                return { constructor: nameless };
            }
        }
    }
}
