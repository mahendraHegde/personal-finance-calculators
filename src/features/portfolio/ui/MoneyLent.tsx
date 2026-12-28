// Money lent (backlog B27): recording more lent, a repayment, or forgiving what is left on a
// money-lent account (`isLentAccount`). Each choice writes one entry (`lentEntry`); nothing else
// is stored.

import { useMemo, useState } from "react";
import { newId } from "../../../lib/util/id";
import { readNumber } from "../../../lib/util/number";
import { formatMoney, todayIso } from "../../../lib/util/format";
import { balanceOn, laterOn } from "../domain/balance-correction";
import { isValidIsoDate } from "../domain/holdings";
import { isLentAccount, isRecordOnly, lentEffect, lentEntry, UNTRACKED_CASH, type LentAction } from "../domain/lent";
import { isAssetAccount } from "../domain/networth";
import type { Account } from "../model/types";
import { usePortfolio } from "../state/context";
import { Button, Field, FormButtons, Modal, NumberInput, SaveError, Select, TextInput } from "./components";
import { accountLabel, categoryOptions, displayFx, makeFxAt } from "./helpers";
import { useSaving } from "./use-saving";

const ACTIONS: Array<{ value: LentAction; label: string }> = [
  { value: "repay", label: "Paid back" },
  { value: "lend", label: "Lent more" },
  { value: "forgive", label: "Forgive" },
];

/** Cents, so a figure worked out from many entries doesn't leave float residue. */
const cents = (n: number): number => Math.round(n * 100) / 100;

export function LentDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const { state, store } = usePortfolio();
  const today = todayIso();
  const who = account.lentTo?.trim() ?? "";
  // Your own accounts the money can come from or go to: in this account's currency (a transfer
  // between currencies needs a rate), not cards or loans, not archived, and not money lent.
  const others = useMemo(
    () =>
      state.accounts
        .filter((a) => a.id !== account.id && !a.archived && isAssetAccount(a) && !isLentAccount(a) && a.currency === account.currency)
        // The lent account's owner's own accounts first, so the first one offered is theirs.
        .sort((a, b) => Number(b.personId === account.personId) - Number(a.personId === account.personId) || a.name.localeCompare(b.name)),
    [state.accounts, account.id, account.currency, account.personId],
  );
  const [action, setAction] = useState<LentAction>("repay");
  const [date, setDate] = useState(today);
  const [amountText, setAmountText] = useState("");
  const [otherId, setOtherId] = useState<string>(others[0]?.id ?? UNTRACKED_CASH);
  const [categoryId, setCategoryId] = useState("");
  const [note, setNote] = useState("");
  const [archive, setArchive] = useState(true);
  const [triedSave, setTriedSave] = useState(false);
  // Save and Cancel are disabled while saving, so a second tap (or Enter, which clicks only an
  // enabled Save) records nothing more; and one id while the dialog is open, so saving again after
  // a failure can't record the money twice.
  const { saving: busy, failed: error, save: write } = useSaving();
  const [id] = useState(newId);

  const fxAt = useMemo(() => {
    const { fx, base } = displayFx(state);
    return makeFxAt(state.fxRates, base, fx);
  }, [state]);
  const opened = account.openingBalanceDate && isValidIsoDate(account.openingBalanceDate) ? account.openingBalanceDate : undefined;
  const dateError = !isValidIsoDate(date)
    ? "Enter the date (dd/mm/yyyy)"
    : date > today
      ? "The date can't be in the future"
      : opened && date < opened
        ? `Pick a day on or after the opening balance's date (${opened.split("-").reverse().join("/")}): the opening balance already counts what was owed then`
        : undefined;
  // What they owe as the card and net worth count it: every entry, one dated after today too.
  const owedToday = useMemo(() => balanceOn(account, state, fxAt, today), [account, state, fxAt, today]);
  const afterToday = useMemo(() => laterOn(account, state, fxAt, today, today), [account, state, fxAt, today]);
  const owedNow = cents(owedToday + afterToday.net);
  // Forgiving writes off what was owed on the chosen day; entries dated after it stay as they are.
  const owedThen = useMemo(
    () => (dateError ? null : cents(date === today ? owedToday : balanceOn(account, state, fxAt, date))),
    [account, state, fxAt, date, today, owedToday, dateError],
  );
  const laterThen = useMemo(
    () => (action !== "forgive" || dateError ? null : date === today ? afterToday : laterOn(account, state, fxAt, date, today)),
    [action, account, state, fxAt, date, today, afterToday, dateError],
  );
  const typed = readNumber(amountText) ?? NaN;
  const amount = action === "forgive" ? (owedThen ?? NaN) : typed;
  const amountError =
    action === "forgive"
      ? owedThen !== null && !(owedThen > 0)
        ? `${who} owed nothing on that day`
        : undefined
      : Number.isFinite(typed) && typed > 0
        ? undefined
        : "Enter the amount, like 5000";
  const other = otherId === UNTRACKED_CASH ? UNTRACKED_CASH : others.find((a) => a.id === otherId);
  const after = Number.isFinite(amount) && amount > 0 ? cents(owedNow + (action === "lend" ? amount : -amount)) : null;
  const money = (n: number): string => formatMoney(n, account.currency);
  /** With its sign either way, so a later loan (+) reads apart from a later repayment (-). */
  const signed = (n: number): string => (n > 0 ? `+${money(n)}` : money(n));
  const owes = (n: number, start: boolean): string =>
    n > 0 ? `${who} owes you ${money(n)}` : n < 0 ? `${who} paid back ${money(-n)} more than lent` : start ? "Nothing is owed" : "nothing is owed";

  const recordOnly = isRecordOnly(account);
  const what =
    Number.isFinite(amount) && amount > 0 && other
      ? lentEffect(account, action, other === UNTRACKED_CASH ? undefined : other.name, money(amount))
      : null;

  // Archiving is offered only when nothing would be left, as net worth counts it.
  const canArchive = action === "forgive" && after === 0;
  const save = (): void => {
    setTriedSave(true);
    if (dateError || amountError || !other) return;
    const entry = lentEntry({ action, lent: account, other, amount, date, note, id, categoryId: categoryId || undefined });
    if (!entry) return;
    // Of the account only that it is archived, so a change made or synced in while the dialog was open
    // is kept. In one write with the entry: both are there, or neither.
    const archived = canArchive && archive;
    write(
      () =>
        store.saveTogether(
          { transactions: [entry], accounts: archived ? [{ ...account, archived }] : [] },
          archived ? [{ collection: "accounts", was: account, only: true }] : [],
        ),
      onClose,
    );
  };

  return (
    <Modal title={`Money lent to ${who}`} onClose={onClose} leave={busy ? "busy" : undefined} ownNote>
      <div className="space-y-3">
        <p className="text-sm text-slate-700">
          {owes(owedNow, true)}
          {afterToday.count > 0
            ? `, counting ${afterToday.count === 1 ? "1 entry" : `${afterToday.count} entries`} dated after today.`
            : " today."}
        </p>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="What happened">
          {ACTIONS.map((a) => (
            <button
              key={a.value}
              type="button"
              aria-pressed={action === a.value}
              onClick={() => setAction(a.value)}
              className={`min-h-11 rounded-lg border px-2 text-sm ${
                action === a.value ? "border-blue-600 bg-blue-50 font-medium text-blue-700" : "border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
            >
              {a.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date" error={triedSave ? dateError : undefined}>
            <TextInput type="date" value={date} onChange={setDate} ariaLabel="Date" />
          </Field>
          {action === "forgive" ? (
            <Field label={`Amount (${account.currency})`}>
              <p className="py-2 text-sm text-slate-700">{owedThen === null ? dateError : money(Math.max(0, owedThen))}</p>
            </Field>
          ) : (
            <Field label={`Amount (${account.currency})`} error={triedSave ? amountError : undefined}>
              <NumberInput currency={account.currency} value={amountText} onChange={setAmountText} placeholder="e.g. 5000" />
            </Field>
          )}
        </div>
        {action === "forgive" ? (
          <>
            <Field
              label="Category"
              info={`Forgiving what ${who} still owed on that day is spending${recordOnly ? `. Net worth doesn't change, as it leaves out ${account.name}` : ": the one point where the money is lost"}. Pick the category it belongs in, like Gifts.`}
            >
              <Select value={categoryId} onChange={setCategoryId} options={categoryOptions(state)} />
            </Field>
            {triedSave && amountError && (
              <p role="alert" className="text-sm text-red-600">
                {amountError}
              </p>
            )}
            {laterThen && laterThen.count > 0 && (
              <p className="text-xs text-slate-500">
                {laterThen.count === 1
                  ? `1 entry dated after that day changes what is owed by ${signed(laterThen.net)}. It stays as it is.`
                  : `${laterThen.count} entries dated after that day change what is owed by ${signed(laterThen.net)}. They stay as they are.`}
              </p>
            )}
            {canArchive && (
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" className="h-4 w-4" checked={archive} onChange={(e) => setArchive(e.target.checked)} />
                Archive {account.name} afterwards
              </label>
            )}
          </>
        ) : (
          <Field
            label={action === "lend" ? "From" : "Into"}
            info={
              recordOnly
                ? `One of your ${account.currency} accounts makes it a transfer: net worth goes ${action === "lend" ? "down" : "up"} by it, as it counts that account but leaves out ${account.name}. Choose "Cash I don't track" for cash the app doesn't follow: the entry then moves only ${account.name}, stays out of income and spending, and leaves net worth as it is.`
                : `One of your ${account.currency} accounts makes it a transfer, which leaves net worth as it is. Choose "Cash I don't track" for cash the app doesn't follow: the entry then moves only ${account.name}, and stays out of income and spending.`
            }
          >
            <Select
              value={otherId}
              onChange={setOtherId}
              options={[...others.map((a) => ({ value: a.id, label: accountLabel(state, a) })), { value: UNTRACKED_CASH, label: "Cash I don't track" }]}
            />
          </Field>
        )}
        <Field label="Note (optional)">
          <TextInput value={note} onChange={setNote} placeholder="Leave empty for a standard note" />
        </Field>
        {what && <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">{what}</p>}
        {after !== null && <p className="text-xs text-slate-500">After this, {owes(after, false)}.</p>}
        <SaveError text={error} />
        <FormButtons>
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button className="min-h-11" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </FormButtons>
      </div>
    </Modal>
  );
}
