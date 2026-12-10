export { Application as App } from "@voltis/modules/System/Application";
export { Application } from "@voltis/modules/System/Application";
export { Module } from "@voltis/modules/System/ModuleRegistry/Module";
export { ServiceProvider } from "@voltis/modules/System/ModuleRegistry/ServiceProvider";
export { app } from "@voltis/modules/System/Helpers/app";
// Graceful shutdown — the report `app.shutdown()` resolves with, the
// observer seam for progress output, and the typed rejection family
// embedders branch on. The coordinator itself stays internal.
export type {
    ShutdownCallback,
    ShutdownOutcome,
    ShutdownReport,
    ShutdownStepName,
    ShutdownStepOutcome,
    ShutdownStepRecord,
} from "@voltis/modules/System/Shutdown/ShutdownReport";
export type { ShutdownObserver } from "@voltis/modules/System/Shutdown/ShutdownObserver";
export { ShutdownError } from "@voltis/modules/System/Shutdown/ShutdownError";
export { ShutdownStepFailedError } from "@voltis/modules/System/Shutdown/ShutdownStepFailedError";
export { ShutdownTimedOutError } from "@voltis/modules/System/Shutdown/ShutdownTimedOutError";
export { InvalidShutdownTimeoutError } from "@voltis/modules/System/Config/InvalidShutdownTimeoutError";
// Uncaught failures — the `app.unhandledRejections` setting's values and
// its boot error, and what a long-running command is told when it must stop.
export { InvalidUnhandledRejectionPolicyError } from "@voltis/modules/System/Config/InvalidUnhandledRejectionPolicyError";
export type { UnhandledRejectionPolicy } from "@voltis/modules/System/Enums/UnhandledRejectionPolicy";
export { TerminationCause } from "@voltis/modules/System/Enums/TerminationCause";
export type { ApplicationKernels } from "@voltis/modules/System/Types/ApplicationKernels";
export type { ApplicationOptions } from "@voltis/modules/System/Types/ApplicationOptions";
export type {
    TerminationRequest,
    TerminationRequestListener,
} from "@voltis/modules/System/Types/TerminationRequest";
export { setCompiledArtefacts } from "@voltis/modules/System/CompiledArtefacts";
export type { CompiledArtefacts } from "@voltis/modules/System/CompiledArtefacts";
