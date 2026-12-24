// The early public version (apps/server/src/beta.ts): the server refuses these parts, so their screens aren't shown.
export const BETA = !!(globalThis as {STUDIO_BETA?: boolean}).STUDIO_BETA;
