// Runs jobs one after the other. Nothing here uses browser APIs, so it's unit-tested in Node.

export type InTurn = <T>(job: () => Promise<T>) => Promise<T>;

/** A queue: each job starts when the one before it has ended, also if that one failed. */
export function makeQueue(): InTurn {
  let last: Promise<unknown> | undefined;
  const after = async <T>(before: Promise<unknown> | undefined, job: () => Promise<T>): Promise<T> => {
    try {
      await before;
    } catch {
      // Whoever asked for that job gets its error.
    }
    return job();
  };
  return (job) => {
    const mine = after(last, job);
    last = mine;
    return mine;
  };
}
