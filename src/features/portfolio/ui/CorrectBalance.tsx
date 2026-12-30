// "Correct the balance": set an account to what the bank shows on a day by recording one entry
// for the difference (domain/balance-correction). Records that count money twice are shown first,
// since fixing those is better than papering over them.

import { useEffect, useMemo, useState } from "react";
import { newId } from "../../../lib/util/id";
import { readNumber } from "../../../lib/util/number";
import { formatMoneyExact, todayIso, withoutResidue } from "../../../lib/util/format";
import { isAutopayTransaction } from "../domain/autopay";
import { balanceChecks } from "../domain/balance-checks";
import { cashMovements } from "../domain/cash-link";
import { correctionContext, correctionsConverted, txnKind } from "../domain/corrections";
import { balanceOn, correctionAmount, correctionEntry, CORRECTION_NOTE, dueToCome, laterOn } from "../domain/balance-correction";
import { isValidIsoDate } from "../domain/holdings";
import type { Account } from "../model/types";
import { usePortfolio, useSyncStatus } from "../state/context";
import { FIRST_LOOK_WAIT_MS } from "../state/sync-controller";
import { Button, Field, FormButtons, Modal, NumberInput, SaveError, TextInput } from "./components";
import { displayFx, eventsByHoldingOn, makeFxAt, plural } from "./helpers";
import { heldByAccount } from "../domain/account-view";
import { failedText, useSaving } from "./use-saving";

export function CorrectBalanceModal({ account, onClose }: { account: Account; onClose: () => void }) {
  const { state, store, sync } = usePortfolio();
  const today = todayIso();
  const [date, setDate] = useState(today);
  const [actualText, setActualText] = useState("");
  const [note, setNote] = useState(CORRECTION_NOTE);
  // Phone keypads for decimals have no minus key, so an overdrawn figure is a tick, not a sign.
  const [overdrawn, setOverdrawn] = useState(false);
  const { saving: busy, failed: err, save: write } = useSaving();
  const [id] = useState(newId); // one while it is open: saved again after a failure, still one entry
  // Investments still held that are filed under this account (a broker's holdings): not in its balance.
  const filed = useMemo(() => heldByAccount(state.holdings, eventsByHoldingOn(state, today)).get(account.id)?.length ?? 0, [state, account.id, today]);

  const opened = account.openingBalanceDate && isValidIsoDate(account.openingBalanceDate) ? account.openingBalanceDate : undefined;
  const dateError = !isValidIsoDate(date)
    ? "Enter the date (dd/mm/yyyy)"
    : date > today
      ? "The date can't be in the future"
      : opened && date < opened
        ? `Pick a day on or after the opening balance's date (${opened.split("-").reverse().join("/")}), or change the opening balance`
        : undefined;
  const fxAt = useMemo(() => {
    const { fx, base } = displayFx(state);
    return makeFxAt(state.fxRates, base, fx);
  }, [state]);
  const appBalance = useMemo(() => (dateError ? null : balanceOn(account, state, fxAt, date)), [account, state, fxAt, date, dateError]);
  // Recurring payments that the app is about to add: the balance isn't right before they are in, so the correction
  // waits for them. They come by themselves (`AutopayReconciler`), but for an app that was left open overnight and has
  // had nothing to do since: nothing tells it that the day has changed. So they are asked for here as well, by the same
  // rules: after the first look at the folder, and not while a review is open or about to be.
  const due = useMemo(() => (dateError ? [] : dueToCome(account, state, date, today)), [account, state, date, today, dateError]);
  const waits = due.length > 0;
  const held = useSyncStatus().autopayHeld === true;
  const [notAdded, setNotAdded] = useState<string | null>(null);
  useEffect(() => {
    if (!waits || held) return;
    let open = true;
    const add = async (): Promise<void> => {
      await sync.afterFirstLook(FIRST_LOOK_WAIT_MS);
      if (open && sync.getStatus().autopayHeld !== true) await store.reconcileAutopay(todayIso());
    };
    add().catch((e: unknown) => {
      if (open) setNotAdded(failedText(e, "The recurring payments weren't added. Close this window and open it again to try once more. The reason"));
    });
    return () => {
      open = false;
    };
  }, [waits, held, store, sync]);
  const typed = readNumber(actualText) ?? NaN;
  const actual = overdrawn ? -Math.abs(typed) : typed;
  const later = useMemo(() => (dateError ? null : laterOn(account, state, fxAt, date, today)), [account, state, fxAt, date, today, dateError]);
  const difference = waits || appBalance === null || !Number.isFinite(actual) ? null : correctionAmount(appBalance, actual);
  const checks = useMemo(
    // Every account goes in, so a transfer to another account can be checked against a trade;
    // only this account's checks are shown.
    () =>
      balanceChecks(state.accounts, state.transactions, state.categories, cashMovements(state.holdings, state.holdingEvents, state.accounts, today)).filter(
        (c) => c.accountId === account.id,
      ),
    [account.id, state.transactions, state.categories, state.holdings, state.holdingEvents, state.accounts, today],
  );
  const ccy = account.currency;
  /** Entries in another currency (BUG-154): a card's automatic payment can't be opened, so this is where to put that
   *  right. An earlier correction stays as it is (`toPutRight`). */
  const foreign = checks.flatMap((c) => c.entries ?? []);
  const payments = foreign.filter(isAutopayTransaction).length;
  const ctx = correctionContext(state.accounts, state.holdingEvents);
  const toOpen = foreign.filter((t) => txnKind(t, ctx) !== "correction").length - payments;
  const first = checks.filter((c) => c.kind !== "other-currency" || toOpen > 0);

  const save = (): void => {
    if (difference === null || difference === 0 || dateError) return;
    // In the new form once the data has been converted (B28); before that, in the form older
    // copies read.
    const entry = correctionEntry(account, difference, date, note, id, correctionsConverted(state.transactions));
    if (!entry) return;
    write(() => store.saveTransaction(entry), onClose);
  };

  return (
    <Modal title={`Correct the balance of ${account.name}`} onClose={onClose} leave={busy ? "busy" : undefined} ownNote>
      <div className="space-y-3">
        <p className="text-sm text-slate-500">
          Type what the bank shows. The app records one entry for the difference, dated that day. It moves the balance but stays
          out of your income and expense reports, and you can edit or delete it later like any entry. In your returns it counts
          as money put in or taken out, not as a gain or loss.
          {account.interest ? " If the gap is interest the bank paid at another rate, change the rate under Earns interest instead, so your returns show it." : ""}
        </p>
        {filed > 0 && (
          <p className="text-sm text-slate-500">
            This is the account's cash only. The {filed === 1 ? "investment" : `${filed} investments`} filed under it{" "}
            {filed === 1 ? "is" : "are"} valued separately in Investments, so type the cash figure, not the account's total.
          </p>
        )}
        {payments > 0 && (
          <div className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            This account has {payments === 1 ? "an automatic card payment" : `${payments} automatic card payments`} in another currency, counted as if in {ccy}.{" "}
            {payments === 1 ? "It" : "They"} can't be opened. If the balance isn't what the bank shows, put it right here{toOpen > 0 ? ", after the other entries" : ""}: type what the bank shows.
          </div>
        )}
        {first.length > 0 && (
          <div className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Check this first: this account{" "}
            {first
              .map((c) =>
                c.kind === "interest-entries"
                  ? `adds estimated interest and also has ${c.count === 1 ? "an entry that looks like an interest credit" : `${c.count} entries that look like interest credits`}`
                  : c.kind === "file-rows"
                    ? `has ${c.count === 1 ? "an entry that is" : `${c.count} entries that are`} there twice (Settings, Doubles from imports)`
                  : c.kind === "other-currency"
                    ? `has ${toOpen === 1 ? "an entry" : `${toOpen} entries`} in another currency, counted as if in ${ccy} (named on the Dashboard, under Net worth)`
                  : c.kind === "trade-entries"
                    ? `has ${c.count === 1 ? "an entry" : `${c.count} entries`} with the same amount as an investment trade that already moves it`
                    : `has ${[c.count > 0 ? (c.count === 1 ? "an entry" : `${c.count} entries`) : "", (c.trades ?? 0) > 0 ? ((c.trades ?? 0) === 1 ? "an investment trade" : `${c.trades} investment trades`) : ""].filter(Boolean).join(" and ")} dated before its opening balance's date`,
              )
              .join(", and ")}
            . If {first.some((c) => c.kind === "other-currency") ? "the balance isn't what the bank shows and money is counted wrongly" : "money is counted twice"} there, fixing that is better than a correction, which would hide it.
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="On" error={dateError} info="The day of the bank's figure, usually today. The correction is dated that day.">
            <TextInput type="date" value={date} onChange={setDate} ariaLabel="Balance on" />
          </Field>
          <Field
            label={`The bank shows (${ccy})`}
            info="The balance on the bank's statement or app at the end of that day. For a broker, the cash it holds, not the value of your investments there. If the bank shows it overdrawn (a minus figure), type the amount and tick Overdrawn."
          >
            <NumberInput currency={ccy} value={actualText} onChange={setActualText} placeholder="e.g. 125000.50" />
            <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" className="h-4 w-4" checked={overdrawn} onChange={(e) => setOverdrawn(e.target.checked)} />
              Overdrawn (the bank shows a minus)
            </label>
          </Field>
        </div>
        {appBalance !== null && (
          <p className="text-sm text-slate-700">
            The app has {formatMoneyExact(withoutResidue(Math.round(appBalance * 100) / 100), ccy)} at the end of that day
            {account.interest ? ", including its interest estimate" : ""}
            {waits
              ? `, and is about to add ${plural(due.length, "recurring payment")} that ${due.length === 1 ? "was" : "were"} due by then.${notAdded ? "" : ` It looks for changes from your other devices first, which takes about a minute at most. You can record the correction when ${due.length === 1 ? "it is" : "they are"} in.`}`
              : "."}
            {difference !== null &&
              (difference === 0
                ? " That matches: nothing to correct."
                : ` A correction of ${difference > 0 ? "+" : "-"}${formatMoneyExact(Math.abs(difference), ccy)} (${difference > 0 ? "money in" : "money out"}) brings it to ${formatMoneyExact(withoutResidue(actual), ccy)}.`)}
          </p>
        )}
        {later && later.count > 0 && (
          <p className="text-xs text-slate-500">
            {later.count === 1 ? "1 entry" : `${later.count} entries`} dated after that day (
            {later.net >= 0 ? "+" : "-"}
            {formatMoneyExact(Math.round(Math.abs(later.net) * 100) / 100, ccy)} together) {later.count === 1 ? "isn't" : "aren't"} in
            this figure. The balance shown elsewhere in the app counts {later.count === 1 ? "it" : "them"}, so after the correction it
            will differ from the bank's figure for that day by that much.
          </p>
        )}
        {account.interest && (
          <p className="text-xs text-slate-400">
            After that day, the interest estimate is worked out on the corrected balance.
          </p>
        )}
        <Field label="Note">
          <TextInput value={note} onChange={setNote} />
        </Field>
        <SaveError text={err ?? (waits ? notAdded : null)} />
        <FormButtons why={waits ? "Payments are added first" : undefined}>
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button className="min-h-11" onClick={save} disabled={busy || difference === null || difference === 0 || dateError !== undefined}>
            Record the correction
          </Button>
        </FormButtons>
      </div>
    </Modal>
  );
}
