/**
 * Public API of the Console module (`voltis/console`).
 *
 * The classes a userland app extends
 * (`ConsoleKernelDefinition`, `Command`, `ConsoleExceptionHandler`),
 * the declarative surface commands are written against
 * (`defineSignature`, `Input`, `CommandContext`, `ConsoleIo`), the
 * error family, and the value types those signatures mention. The
 * kernel runtime, bootstrap, parser, registry, invoker, and renderers
 * are framework-internal.
 */
export { ConsoleKernelDefinition } from "@voltis/modules/Console/ConsoleKernelDefinition";
export { Command } from "@voltis/modules/Console/Command";
export { CommandContext } from "@voltis/modules/Console/CommandContext";

export { defineSignature, CommandSignature } from "@voltis/modules/Console/Signature/CommandSignature";
export type { AnyCommandSignature, OptionValueFor } from "@voltis/modules/Console/Signature/CommandSignature";
export type {
    ArgumentDeclarationOptions,
    ArrayArgumentDeclarationOptions,
    FlagDeclarationOptions,
    OptionDeclarationOptions,
} from "@voltis/modules/Console/Signature/SignatureDefinitions";

export { Input } from "@voltis/modules/Console/Input/Input";

export { CommandValidation } from "@voltis/modules/Console/Validation/CommandValidation";
export type { CommandValidationClass } from "@voltis/modules/Console/Validation/CommandValidation";

export { Generator } from "@voltis/modules/Console/Generators/Generator";
export type { ParsedArgumentValues } from "@voltis/modules/Console/Parsing/ParsedArgumentValues";

export { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
export type {
    CommandHintOptions,
    ConsoleIoStreams,
    WriteOptions,
} from "@voltis/modules/Console/Io/ConsoleIo";
export { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
export { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
export { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
export type { CommandClass } from "@voltis/modules/Console/Types/CommandClass";
export type { TrappableSignal } from "@voltis/modules/Console/Types/TrappableSignal";
export type { ConsoleConfigShape } from "@voltis/modules/Console/Config/ConsoleConfig";

export type { SpinnerHandle } from "@voltis/modules/Console/Io/Spinner";
export type { ProgressHandle } from "@voltis/modules/Console/Io/ProgressBar";
export type { ConsoleTask } from "@voltis/modules/Console/Io/TaskList";
export type { BoxLine } from "@voltis/modules/Console/Io/BoxRenderer";
export type { TableRenderOptions } from "@voltis/modules/Console/Io/TableRenderer";
export type {
    AskOptions,
    ChoiceOption,
    ConfirmOptions,
    MultipleChoiceConfig,
    SingleChoiceConfig,
} from "@voltis/modules/Console/Prompts/ConsolePrompter";

export { ConsoleExceptionHandler } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandler";
export type {
    ConsoleExceptionHandlerConstructor,
    ConsoleExceptionHandlerMapping,
} from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandlerMapping";

export { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";
export { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
export { PromptCancelledError } from "@voltis/modules/Console/Errors/PromptCancelledError";
export { NonInteractivePromptError } from "@voltis/modules/Console/Errors/NonInteractivePromptError";
export { GeneratorPathEscapeError } from "@voltis/modules/Console/Errors/GeneratorPathEscapeError";
export { GeneratorTargetExistsError } from "@voltis/modules/Console/Errors/GeneratorTargetExistsError";
export { InvalidGeneratorNameError } from "@voltis/modules/Console/Errors/InvalidGeneratorNameError";
export { NotAVoltisAppRootError } from "@voltis/modules/Console/Errors/NotAVoltisAppRootError";
export { StubRenderingError } from "@voltis/modules/Console/Errors/StubRenderingError";
