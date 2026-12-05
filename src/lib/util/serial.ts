// Running async jobs one after another: each starts only once the one before has finished, whether
// it worked or failed. For a job that reads state, waits on the network and then writes, so a job
// that started earlier can never write over what a later one wrote.

/** A queue that runs the jobs given to it one at a time, in order. Each call returns its job's own
 *  result or failure. Only for jobs that always finish (every request with a timeout): a job that
 *  never ends holds up every job after it. */
export function createSerial(): <T>(job: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (job) => {
    const run = tail.then(() => job());
    tail = run.catch(() => {});
    return run;
  };
}
