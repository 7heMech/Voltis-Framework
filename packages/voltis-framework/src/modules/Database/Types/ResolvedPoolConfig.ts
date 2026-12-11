import type { DatabasePoolConfig } from "#voltis/modules/Database/Config/DatabaseConfig";

/**
 * `DatabasePoolConfig` with every setting decided: the userland shape is
 * all-optional, and the layer that constructs a pool applies the
 * documented defaults (and boot-time domain validation) before the
 * pool ever sees the numbers. The pool itself never guesses defaults
 * — it runs exactly what it is given.
 */
export type ResolvedPoolConfig = Required<DatabasePoolConfig>;
