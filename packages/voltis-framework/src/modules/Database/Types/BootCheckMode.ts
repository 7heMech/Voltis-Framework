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
 */
export const BootCheckMode = {
    Off: "off",
    Warn: "warn",
    Require: "require",
} as const;

export type BootCheckMode = typeof BootCheckMode[keyof typeof BootCheckMode];
