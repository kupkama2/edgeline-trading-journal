/**
 * What parts of the server have to say before it goes: each is run when Render stops it with SIGTERM, beside the last
 * save of the bars (server/bar-persist.ts), and the server ends when all are done, or after 25 seconds.
 */
export const lastWords: (() => Promise<unknown>)[] = [];
