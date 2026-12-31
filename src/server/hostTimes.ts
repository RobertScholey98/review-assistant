/**
 * How long a host may take to go, kept in one place because the host and everything that waits for it must agree. A
 * wait shorter than a close reports a host that is closing as it should as one that failed to stop.
 *
 * This file imports nothing, so the CLI and the desktop can take the number without bundling the server.
 */

/**
 * The longest a host's close may take. Its process ends then, whether the close is done or not. While it closes it
 * keeps its port and the home's lock, and refuses every request, `/health` included, with status 503 and an
 * `unavailable` failure. A stop's own answer can take up to a second before the close begins, so whatever waits for a
 * host to go waits two seconds longer than this.
 */
export const HOST_CLOSE_MS = 15_000;
