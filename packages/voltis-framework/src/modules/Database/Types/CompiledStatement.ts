import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * The intermediate representation every execution path converges on
 * before touching a driver: dialect-native text plus ordered
 * positional binds. The text never contains a user value — binding is
 * the only route a value takes to the server.
 *
 * This is the module's central seam: a query builder, when one lands,
 * is simply a fluent API that emits `CompiledStatement`, and MySQL
 * support is a dialect emitting `?` placeholders plus a driver —
 * nothing between the compilers and the wire changes.
 */
export type CompiledStatement = {
    /** e.g. `"select * from users where id = $1"` */
    readonly text: string;

    /** Ordered positional binds, e.g. `[42]`. */
    readonly parameters: readonly DatabaseValue[];
};
