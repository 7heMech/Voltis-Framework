import type { Application } from "@voltis/modules/System/Application";

/**
 * Channel-agnostic base for every userland kernel definition.
 *
 * Voltis distinguishes between two kinds of kernels:
 *
 *   - **Runtime kernels** (`SystemKernel`, `HttpKernel`, the future
 *     `JobKernel` and `ConsoleKernel`) live inside the framework and own the
 *     real per-channel runtime — booting modules, dispatching HTTP requests,
 *     processing queued jobs, and so on.
 *   - **Kernel definitions** (this class and its channel-specific subclasses
 *     `HttpKernelDefinition`, `JobKernelDefinition`, `ConsoleKernelDefinition`)
 *     live in userland. They are declarative configuration the runtime
 *     kernels read at boot — middleware lists, exception handler mappings,
 *     and any future per-channel concerns.
 *
 * Userland never extends `KernelDefinition` directly. Each app subclasses the
 * channel-specific definition that matches its concern (`HttpKernel extends
 * HttpKernelDefinition`, etc.). The shared base exists only so `Application`
 * can accept any channel's definition through one typed slot on
 * `ApplicationKernels` without leaking channel-specific types into the
 * application core.
 *
 * Each subclass implements `register(application)` to wire its declared
 * fields into the application's existing fluent API. `boot()` is an optional
 * lifecycle hook that runs after configuration is loaded.
 */
export abstract class KernelDefinition
{
    public boot(): void | Promise<void>
    {
        // Optional override — subclasses may run channel-specific work after
        // configuration is loaded but before the runtime kernel hands control
        // to the request/job/command pipeline.
    }

    public abstract register(application: Application): void;
}
