/**
 * How a bounded wait on Bun's graceful `server.stop()` ended:
 *
 * - `settled`: the graceful stop finished within the wait. Every request
 *   in flight completed and every connection is closed.
 * - `no-request-in-flight`: the graceful stop is still pending, but two
 *   polls in a row found no request in flight. What it is waiting on is
 *   a connection that holds no request, which Bun closes only at its
 *   idle timeout.
 * - `deadline-reached`: the wait ran out with requests still in flight.
 */
export type GracefulStopOutcome = "settled" | "no-request-in-flight" | "deadline-reached";
