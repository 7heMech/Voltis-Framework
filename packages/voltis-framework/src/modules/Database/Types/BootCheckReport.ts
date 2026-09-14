import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";

/**
 * The verdict for one configured connection side: it answered and
 * meets the version floor (`connected`), it did not answer
 * (`unreachable`), or it answered but runs a server below the floor —
 * or one whose version could not be read (`unsupported`).
 */
export type BootCheckStatus = "connected" | "unreachable" | "unsupported";

/**
 * One boot-check ping's result: which connection side was probed,
 * whether it answered, and what the probe learnt — the server's
 * version banner and numeric version, whether the link was
 * TLS-encrypted, and how long the round-trip took. `serverVersion`
 * and `isEncrypted` are `null` exactly when the side was unreachable
 * (there was no session to read them from); `serverVersionNum` is
 * `null` when it was unreachable or reported no parseable number;
 * `failureDetail` is `null` exactly when it connected.
 */
export type BootCheckOutcome = {
    readonly connectionName: string;
    readonly side: ConnectionSide;
    readonly status: BootCheckStatus;
    readonly serverVersion: string | null;
    readonly serverVersionNum: number | null;
    readonly isEncrypted: boolean | null;
    readonly durationMs: number;
    readonly failureDetail: string | null;
};

/**
 * What the boot-time database check concluded, kept on the
 * `DatabaseManager` so the serve-time status box (and anything else)
 * can render it without re-pinging. Every configuration state is a
 * named kind — absence never encodes meaning:
 *
 *   not-configured — `database.default` is null and no connections
 *                    are declared: this app uses no database.
 *   check-off      — connections exist but `bootCheck` is `"off"`;
 *                    the names are carried so output can still say
 *                    which connections went unchecked.
 *   checked        — one `BootCheckOutcome` per configured
 *                    connection side.
 */
export type BootCheckReport =
    | { readonly kind: "not-configured" }
    | { readonly kind: "check-off"; readonly connectionNames: readonly string[] }
    | { readonly kind: "checked"; readonly outcomes: readonly BootCheckOutcome[] };
