/** Show only the newest of several results that can arrive in any order. `begin` marks the start
 *  of something that will report: what is on screen is out of date from then on, so it is cleared,
 *  and the function it returns shows this result unless a later `begin` has happened since. */
export function createLatestOnly<T>(show: (value: T | null) => void): { begin: () => (value: T) => void } {
  let turn = 0;
  return {
    begin() {
      const mine = ++turn;
      show(null);
      return (value) => {
        if (mine === turn) show(value);
      };
    },
  };
}
