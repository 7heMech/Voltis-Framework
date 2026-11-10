import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { Schedule } from "@voltis/modules/Queue/Scheduling/Schedule";

/** What a `ScheduleRegistrationWindow` does through the queue that opened it. */
export type ScheduleRegistrationRoutines = {
    readonly scheduleFor: (moduleLabel: string) => Schedule;
    readonly validatedJobClasses: () => readonly ServiceConstructor[];
    readonly close: () => void;
};
