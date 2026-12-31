/**
 * The file in a review home whose lock says that a server has the home. The lock is an open SQLite transaction, and on
 * macOS and Linux the system keeps such a lock for the process, not for the connection: closing any other descriptor of
 * the file in the same process drops it, and a second server could then take the home. So nothing in the server may
 * open this file, not even to read it, except the connection that holds the lock. A home can sit inside a checkout the
 * app reads, so whatever reads a checkout's files passes this name by.
 */
export const HOST_LOCK_FILE = "host-lock.db";
