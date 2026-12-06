/** Helpers the hub writers share. `WriteScope`, what a writer writes in, is in `emit-pg.ts`. */

export const sameTime = (a: Date | null, b: Date | null) =>
  a === null || b === null ? a === b : a.getTime() === b.getTime();

export const unique = <T>(values: readonly T[]) => [...new Set(values)];
