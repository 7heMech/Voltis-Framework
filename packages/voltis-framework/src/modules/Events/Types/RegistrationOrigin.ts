/**
 * Where a registration came from, for the messages that name it: the
 * module that registered it, and its position among that module's
 * registrations, counting from 1 — the only way to point at a closure,
 * which has no name of its own.
 */
export type RegistrationOrigin = {
    readonly moduleLabel: string;
    readonly position: number;
};
