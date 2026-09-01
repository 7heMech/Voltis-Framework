import type { QueryParameters } from "@voltis/modules/Database/Types/QueryParameters";

/**
 * One statement in a batch: SQL text plus its own bound parameters,
 * named (`:name` + object) or positional (`$1` + array) exactly like
 * the standalone verbs. Each entry compiles and executes as a SINGLE
 * statement through the extended protocol — a batch gives stacked
 * scripts' ergonomics with none of their risk: binding everywhere,
 * server-enforced one-statement-per-call, no raw text.
 *
 * The tuple form reads like the script it replaces:
 *
 *     await db().batch([
 *         ['truncate import_staging'],
 *         ['insert into import_staging (payload) values (:payload)', { payload }],
 *     ]);
 */
export type BatchStatement = readonly [sql: string, parameters?: QueryParameters];
