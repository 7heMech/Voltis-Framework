import type { ErrorViewClass } from "#voltis/modules/Http/ExceptionHandling/Types/ErrorViewClass";

/**
 * The error views an application declares on its HTTP kernel: a view
 * class for a status, from 400 to 599, and one under `default` for every
 * status with none of its own.
 */
export type ErrorViewDefinitions = Readonly<Partial<Record<number | "default", ErrorViewClass>>>;
