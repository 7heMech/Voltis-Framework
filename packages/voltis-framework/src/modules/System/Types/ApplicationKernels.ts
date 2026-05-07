import type { ConsoleKernelDefinition } from "@voltis/modules/Console/ConsoleKernelDefinition";
import type { HttpKernelDefinition } from "@voltis/modules/Http/HttpKernelDefinition";
import type { JobKernelDefinition } from "@voltis/modules/Job/JobKernelDefinition";

/**
 * Typed slot map of every channel's userland kernel definition.
 *
 * Each slot is named after its channel (`http`, `job`, `console`) and accepts
 * only an instance whose class extends the matching channel-specific
 * definition. TypeScript rejects `kernels: { http: new JobKernel() }` at
 * compile time — channel-specific definitions cannot be swapped between
 * slots.
 *
 * Every slot is optional so apps can omit channels they aren't yet using.
 * As the Job and Console runtimes mature, individual slots may tighten from
 * optional to required without breaking existing call sites: apps already
 * declare each kernel by name, not positionally.
 */
export type ApplicationKernels = {
    readonly http?: HttpKernelDefinition;
    readonly job?: JobKernelDefinition;
    readonly console?: ConsoleKernelDefinition;
};
