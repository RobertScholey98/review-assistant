/**
 * How long a host may take to go, kept in one place because the host and everything that waits for it must agree. A
 * wait shorter than a close reports a host that is closing as it should as one that failed to stop.
 *
 * This file imports nothing, so the CLI and the desktop can take the number without bundling the server.
 */

/**
 * The longest a host takes from being told to stop until its close has ended: up to a second for its answer to the
 * stop to leave, then the close itself. While it closes it keeps its port and the home's lock, and refuses every
 * request, `/health` included, with status 503 and an `unavailable` failure.
 */
export const HOST_CLOSE_MS = 15_000;
