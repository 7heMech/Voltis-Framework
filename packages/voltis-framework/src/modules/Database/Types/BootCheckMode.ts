/**
 * The boot-time liveness posture for configured database connections
 * (`database.bootCheck`). Shape errors in `config/database.ts`
 * are always loud regardless of this mode — bootCheck governs only
 * *reachability*, which is environment, not code.
 *
 *   Off     — no check.
 *   Warn    — ping every configured connection, report in the boot
 *             output, continue on failure. The default.
 *   Require — same ping; any failure throws
 *             `DatabaseBootCheckFailedError` and aborts the boot
 *             before the server accepts traffic. Recommended in
 *             production.
 *
 * A server below the supported version floor aborts under Warn and
 * Require alike: the floor is a compatibility contract — code, not
 * environment — and shape errors of that kind are always loud. Only
 * Off skips the probe that would find it.
 */
export const BootCheckMode = {
    Off: "off",
    Warn: "warn",
    Require: "require",
} as const;

export type BootCheckMode = typeof BootCheckMode[keyof typeof BootCheckMode];
