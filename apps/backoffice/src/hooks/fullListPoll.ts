/** How often a screen that loads every page of a list, or a whole stock table, asks again. Not in usePolledQuery:
 *  tests replace that module, and would lose the constant with it. */
export const FULL_LIST_POLL_MS = 60_000
