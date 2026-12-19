import type { AutopayHold } from "../state/sync-controller";

/** The hold on card auto-pay that the pull review keeps while it is open (BUG-81, see
 *  `SyncController.holdAutopay`).
 *
 *  Each attempt to open the review takes a hold of its own before it reads its starting point. The
 *  attempt that opens a dialog hands its hold to the open review; an attempt that opens nothing (no
 *  snapshot, an error) hands its hold back (`AutopayHold.handBack`), so a hold the look took for
 *  the waiting changes stays for the next try. The open review's hold is let go when the review ends:
 *  after Load, after Merge, on Cancel or Not now, and when the screen goes. Each of those calls
 *  `end` itself, so nothing depends on which states a render happens to see: worked out from the
 *  screen's shared busy label, the hold was let go while a review asked for by Reconnect was still
 *  loading, as soon as Reconnect's own step finished. */
const handBack = (release: AutopayHold): void => {
  if (release.handBack) release.handBack();
  else release();
};

export class ReviewHold {
  /** The open review's hold. */
  private held: (() => void) | null = null;
  /** The screen has gone: a review that opens now has nowhere to be shown. */
  private gone = false;

  private readonly take: () => AutopayHold;

  /** `take` holds auto-pay and returns the function that lets go. */
  constructor(take: () => AutopayHold) {
    this.take = take;
  }

  /** Start an attempt to open the review, holding auto-pay at once. Call `opened` once its dialog
   *  is open, and `done` however the attempt ends (it does nothing after `opened`). */
  begin(): { opened(): void; done(): void } {
    const release = this.take();
    let settled = false;
    return {
      opened: () => {
        if (settled) return;
        settled = true;
        // The screen has gone, so nothing is shown: as for an attempt that opened nothing.
        if (this.gone) {
          handBack(release);
          return;
        }
        // A review already open is replaced by this one.
        this.held?.();
        this.held = release;
      },
      done: () => {
        if (settled) return;
        settled = true;
        handBack(release);
      },
    };
  }

  /** The review is over: let go of its hold. Harmless when no review is open. */
  end(): void {
    const held = this.held;
    this.held = null;
    held?.();
  }

  /** The screen is shown (again, in React's development double mount). */
  shown(): void {
    this.gone = false;
  }

  /** The screen has gone, and its dialogs with it. */
  dispose(): void {
    this.gone = true;
    this.end();
  }
}
