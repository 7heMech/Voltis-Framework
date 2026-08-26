import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";

/**
 * Opens ONE new physical connection for the pool. Each call resolves
 * its target afresh, which is what per-connection behaviour rides on
 * — a read side with several replica `hosts` picks one per call, so
 * every physical connection the pool creates may land on a different
 * replica. Failures reject with the driver's translated
 * `ConnectionFailedError`.
 */
export type ConnectionFactory = () => Promise<DriverConnection>;
