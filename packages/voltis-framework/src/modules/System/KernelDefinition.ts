import type { Application } from "@voltis/modules/System/Application";

/**
 * Channel-agnostic base for every kernel definition.
 *
 * **Framework-internal.** This class is intentionally NOT re-exported from
 * `voltis/system`'s public barrel — userland never imports or extends it
 * directly. Each app subclasses the channel-specific definition that matches
 * its concern (`HttpKernel extends HttpKernelDefinition`, etc.), and those
 * channel-specific abstracts are what userland sees.
 *
 * The shared base exists only so the framework can hold a heterogeneous list
 * of registered kernels (`Application.registeredKernels: KernelDefinition[]`)
 * and dispatch lifecycle calls (`register(application)`, `boot()`) uniformly,
 * without leaking channel-specific types into the application core.
 *
 * Voltis distinguishes between two kinds of kernels:
 *
 *   - **Runtime kernels** (`SystemKernel`, `HttpKernel`, the future
 *     `JobKernel` and `ConsoleKernel`) live inside the framework and own the
 *     real per-channel runtime — booting modules, dispatching HTTP requests,
 *     processing queued jobs, and so on.
 *   - **Kernel definitions** (the channel-specific subclasses
 *     `HttpKernelDefinition`, `JobKernelDefinition`, `ConsoleKernelDefinition`)
 *     are extended by userland in `bootstrap/<Channel>Kernel.ts`. They are
 *     declarative configuration the runtime kernels read at boot — middleware
 *     lists, exception handler mappings, and any future per-channel concerns.
 *
 * Each subclass implements `register(application)` to wire its declared
 * fields into the application's existing fluent API. `boot()` is an optional
 * lifecycle hook that runs after configuration is loaded but before the
 * system kernel takes over.
 */
export abstract class KernelDefinition
{
    public async boot(): Promise<void>
    {
        // Optional override — subclasses may run channel-specific work after
        // configuration is loaded but before the runtime kernel hands control
        // to the request/job/command pipeline. The base is always async so
        // every override is guaranteed awaitable; callers always `await`.
    }

    public abstract register(application: Application): void;
}
