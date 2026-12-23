// The Settle FD dialog (withdrew into an account, or renewed into new deposits) and the repair
// list for deposits settled before settling recorded a sale. The rules live in
// domain/fd-settle; this file collects the choices and says what they will do.

import { useMemo, useState, type ReactNode } from "react";
import { formatMoneyExact, todayIso } from "../../../lib/util/format";
import { addTenureIso, daysBetweenIso, isoToDdmmyyyy, type TenureUnit } from "../../../lib/util/date";
import { roundCents } from "../../../lib/money/currency";
import { InfoTip } from "../../../components/retirement/ui";
import { usePortfolio } from "../state/context";
import type { Account, FdCompounding, Holding, HoldingEvent, Transaction } from "../model/types";
import { fdValueOn, firstDepositDate, holdingPnl, isValidIsoDate } from "../domain/holdings";
import {
  CREDIT_MATCH,
  creditCandidates,
  crossRate,
  defaultRepairDate,
  defaultSettleDate,
  linkedTxnIds,
  rateError,
  renewRest,
  repairError,
  markSaleLinkedAccount,
  repairLinkedAccount,
  restCredit,
  settleErrors,
  type RepairCandidate,
  type RepairRequest,
  type SettleRequest,
} from "../domain/fd-settle";
import { linkedAccountOn } from "../domain/cash-link";
import { firstOwnAccount } from "../domain/lent";
import { Button, Field, Modal, NumberInput, Select, TextInput } from "./components";
import { accountLabel, canHoldHoldings, displayFx, INTEREST_FREQUENCY_OPTIONS, makeFxAt } from "./helpers";

/** A typed number, NaN when empty or not a number (the domain checks reject NaN). */
const num = (s: string): number => (s.trim() === "" ? Number.NaN : Number(s));
/** A suggested money figure as the text a field starts with. */
const cents = (n: number | null): string => (n === null || !Number.isFinite(n) ? "" : String(roundCents(n)));
/** A suggested exchange rate as field text: six decimals is finer than any bank quotes. */
const rateText = (r: number | null): string => (r === null ? "" : String(Math.round(r * 1e6) / 1e6));
const dmy = (iso: string): string => isoToDdmmyyyy(iso) || iso;

/** A small heading for a part of the dialog, with its ⓘ. */
function SectionTitle({ children, info }: { children: string; info: ReactNode }) {
  return (
    <div className="flex items-center text-sm font-medium text-slate-700">
      {children}
      <InfoTip text={info} label={children} large />
    </div>
  );
}

/** Accounts money can be paid into: not cards or loans, live ones plus `keepId`. */
function payableAccounts(accounts: readonly Account[], keepId: string | undefined): Account[] {
  return accounts
    .filter((a) => canHoldHoldings(a) && (!a.archived || a.id === keepId))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The old deposit's term as a tenure to suggest for the new one: whole years or months when it
 *  ran exactly that long, else days. Empty when its start or maturity is unknown. */
function oldTenure(holding: Holding, events: readonly HoldingEvent[]): { n: string; unit: TenureUnit } {
  const start = firstDepositDate(events);
  const end = holding.fd?.maturityDate;
  if (!start || !end || !isValidIsoDate(start) || !isValidIsoDate(end) || end <= start) return { n: "", unit: "months" };
  for (let m = 1; m <= 1200; m++) {
    const d = addTenureIso(start, m, "months");
    if (d === end) return m % 12 === 0 ? { n: String(m / 12), unit: "years" } : { n: String(m), unit: "months" };
    if (d === null || d > end) break;
  }
  return { n: String(daysBetweenIso(start, end)), unit: "days" };
}

/** One new deposit as typed. `null` fields follow their suggestion until the user types. */
interface DepositDraft {
  key: number;
  name: string | null;
  /** null: the whole payout, while this is the only new deposit. */
  amount: string | null;
  rate: string;
  compounding: FdCompounding;
  /** null: the settle date. */
  start: string | null;
  tenure: string;
  unit: TenureUnit;
  /** Typed maturity, used when the tenure is empty. */
  maturity: string;
}

const tenureOk = (t: string): boolean => t.trim() === "" || (Number.isInteger(Number(t)) && Number(t) > 0);

/** Settle a fixed deposit: record its closing sale on the settle date and archive it, then
 *  either credit an account (withdrew) or open new deposits with the payout (renewed). */
export function SettleFdModal({ holding, onClose, onSettled }: { holding: Holding; onClose: () => void; onSettled: () => void }) {
  const { state, store } = usePortfolio();
  const today = todayIso();
  const events = useMemo(() => state.holdingEvents.filter((e) => e.holdingId === holding.id), [state.holdingEvents, holding.id]);
  const accounts = payableAccounts(state.accounts, holding.accountId);
  const accountOptions = accounts.map((a) => ({ value: a.id, label: accountLabel(state, a, { currency: true }) }));
  const defaultAccount = holding.accountId && accounts.some((a) => a.id === holding.accountId) ? holding.accountId : (firstOwnAccount(accounts)?.id ?? "");
  const fxOn = useMemo(() => {
    const { fx, base } = displayFx(state);
    return makeFxAt(state.fxRates, base, fx);
    // displayFx reads only fxRates and settings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.fxRates, state.settings]);

  const [mode, setMode] = useState<"withdraw" | "renew">("withdraw");
  const [date, setDate] = useState(() => defaultSettleDate(holding, events, today));
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Withdrew.
  const [accountId, setAccountId] = useState(defaultAccount);
  const [amountStr, setAmountStr] = useState<string | null>(null);
  const [rateStr, setRateStr] = useState<string | null>(null);
  const [linkId, setLinkId] = useState("");
  const [note, setNote] = useState("");

  // Renewed.
  const tenure0 = useMemo(() => oldTenure(holding, events), [holding, events]);
  const draft = (key: number): DepositDraft => ({
    key,
    name: null,
    amount: null,
    rate: holding.fd ? String(holding.fd.ratePct) : "",
    compounding: holding.fd?.compounding ?? "quarterly",
    start: null,
    tenure: tenure0.n,
    unit: tenure0.unit,
    maturity: "",
  });
  const [payoutStr, setPayoutStr] = useState<string | null>(null);
  const [deposits, setDeposits] = useState<DepositDraft[]>(() => [draft(0)]);
  const [restAccountId, setRestAccountId] = useState(defaultAccount);
  const [restRateStr, setRestRateStr] = useState<string | null>(null);

  const dateOk = isValidIsoDate(date) && date <= today;
  const value = dateOk ? fdValueOn(holding, events, date) : null;
  // A deposit linked to an account (cash-link) pays into it through its sale: no entry, and a
  // renewal's rest stays there.
  const cashLink = linkedAccountOn(holding, state.accounts, date);

  // --- withdrew ---
  const payTo = cashLink ? cashLink.id : accountId;
  const account = state.accounts.find((a) => a.id === payTo);
  const sameCcy = account?.currency === holding.currency;
  const dayRate = account && dateOk ? crossRate(holding.currency, account.currency, fxOn(date)) : null;
  const shownRate = sameCcy ? "1" : (rateStr ?? rateText(dayRate));
  const rate = num(shownRate);
  const expected = value !== null && rate > 0 ? value * rate : null;
  const linked = useMemo(() => linkedTxnIds(state.holdingEvents), [state.holdingEvents]);
  const candidates = useMemo(
    () =>
      account && expected !== null && !cashLink
        ? creditCandidates(account.id, state.transactions, linked, date, expected, holding.personId).slice(0, 5)
        : [],
    [account, expected, state.transactions, linked, date, holding.personId, cashLink],
  );
  // A link holds only while its entry is still offered (a change of account or date can drop it).
  const link: Transaction | undefined = candidates.find((t) => t.id === linkId);
  const shownAmount = link ? String(link.amount) : (amountStr ?? cents(expected));
  const settleDate = link ? link.date : date;
  // The value on the date the sale will carry (a linked entry's date, when one is picked).
  const shownValue = link ? fdValueOn(holding, events, link.date) : value;
  // The sale's rate: the typed one, else that day's, and with a link, the linked entry's day.
  // (Candidates are still found with the typed date's rate, so linking doesn't move them.)
  const saleDayRate = link && account && !sameCcy ? crossRate(holding.currency, account.currency, fxOn(link.date)) : dayRate;
  const saleRateText = sameCcy ? "1" : (rateStr ?? rateText(saleDayRate));

  // --- renewed ---
  const shownPayout = payoutStr ?? cents(value);
  const payout = num(shownPayout);
  const depositName = (i: number): string => (deposits.length === 1 ? `${holding.name} (renewed)` : `${holding.name} (renewed ${i + 1})`);
  const startOf = (d: DepositDraft): string => d.start ?? date;
  const maturityOf = (d: DepositDraft): string => {
    if (d.tenure.trim() === "") return d.maturity;
    if (!tenureOk(d.tenure) || !isValidIsoDate(startOf(d))) return "";
    return addTenureIso(startOf(d), Number(d.tenure), d.unit) ?? "";
  };
  const amountOf = (d: DepositDraft): string => d.amount ?? (deposits.length === 1 ? shownPayout : "");
  const renewDeposits = deposits.map((d, i) => ({
    name: d.name ?? depositName(i),
    amount: num(amountOf(d)),
    ratePct: num(d.rate),
    compounding: d.compounding,
    startDate: startOf(d),
    maturityDate: maturityOf(d),
  }));
  const rest = Number.isFinite(payout) ? renewRest(payout, renewDeposits) : 0;
  const restAccount = state.accounts.find((a) => a.id === restAccountId);
  const restSame = restAccount?.currency === holding.currency;
  const restDayRate = restAccount && dateOk ? crossRate(holding.currency, restAccount.currency, fxOn(date)) : null;
  const shownRestRate = restSame ? "1" : (restRateStr ?? rateText(restDayRate));

  const req: SettleRequest =
    mode === "withdraw"
      ? {
          mode,
          date: settleDate,
          accountId: payTo,
          amount: num(shownAmount),
          rate: num(saleRateText),
          linkTxnId: link?.id,
          note: note.trim() || undefined,
        }
      : {
          mode,
          date,
          payout,
          deposits: renewDeposits,
          rest: rest > 0 && restAccountId ? { accountId: restAccountId, rate: num(shownRestRate) } : undefined,
        };
  const errors = settleErrors(req, {
    holding,
    events,
    allEvents: state.holdingEvents,
    accounts: state.accounts,
    transactions: state.transactions,
    today,
  });
  const tenureErrors = deposits.map((d) => (tenureOk(d.tenure) ? undefined : "Use a whole number, e.g. 12 months or 444 days"));
  const valid = Object.keys(errors).length === 0 && tenureErrors.every((e) => e === undefined);
  const shown = tried ? errors : {};

  const setDeposit = (i: number, patch: Partial<DepositDraft>): void =>
    setDeposits((list) => list.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const addDeposit = (): void =>
    setDeposits((list) => [
      // The first deposit stops following the payout: its amount stays as shown, to split.
      ...list.map((d) => (d.amount === null ? { ...d, amount: shownPayout } : d)),
      draft(Math.max(...list.map((d) => d.key)) + 1),
    ]);
  const removeDeposit = (i: number): void => setDeposits((list) => list.filter((_, j) => j !== i));

  const confirm = async (): Promise<void> => {
    setTried(true);
    setError(null);
    if (!valid) return;
    setBusy(true);
    try {
      await store.settleFd(holding.id, req);
      onSettled();
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : "Could not settle this deposit.");
    }
  };

  const ccy = holding.currency;
  const money = (n: number, c: string): string => formatMoneyExact(roundCents(n), c);

  // What pressing the button will do, in one sentence, once the choices are complete.
  const outcome = ((): string | null => {
    if (!valid) return null;
    if (req.mode === "withdraw") {
      const saleAmount = sameCcy ? req.amount : req.amount / req.rate;
      const entry = cashLink
        ? `the sale puts it in ${cashLink.name}, the account the deposit is linked to`
        : link
          ? "ties the existing entry to it and leaves that entry out of income reports"
          : `adds ${money(req.amount, account?.currency ?? ccy)} to ${account?.name ?? "the account"}, left out of income reports`;
      return `Records a sale of ${money(saleAmount, ccy)} on ${dmy(req.date)}, moves the deposit to Closed, and ${entry}.`;
    }
    const n = req.deposits.length;
    const restPart =
      rest > 0 && cashLink
        ? `, and the rest, ${money(rest, ccy)}, stays in ${cashLink.name}`
        : rest > 0 && restAccount
        ? `, and adds the rest, ${money(restCredit(rest, num(shownRestRate)), restAccount.currency)}, to ${restAccount.name}, left out of income reports`
        : "";
    return `Records a sale of ${money(req.payout, ccy)} on ${dmy(req.date)}, moves the deposit to Closed, opens ${n} new deposit${n === 1 ? "" : "s"}${restPart}.`;
  })();

  return (
    <Modal title={`Settle ${holding.name}`} onClose={onClose} wide>
      <div className="space-y-4">
        <p className="text-sm text-slate-500">
          Settling records the deposit as sold on the day the money came out, so the interest it earned stays in your returns.
          It then moves to Closed and leaves your net worth: the money now sits in an account or in new deposits.
        </p>

        <Field
          label="What happened?"
          info="Withdrew: the deposit paid out into an account. Renewed: the payout went into one or more new deposits, and anything left over into an account. Either way the old deposit gets a sale for what it paid out."
        >
          <Select
            value={mode}
            onChange={(v) => {
              setMode(v as "withdraw" | "renew");
              setTried(false);
            }}
            options={[
              { value: "withdraw", label: "Withdrew: paid into an account" },
              { value: "renew", label: "Renewed: put into new deposits" },
            ]}
          />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field
            label="Settle date"
            error={shown.date}
            hint={link ? "The linked entry's date" : undefined}
            info="The day the money came out of the deposit. It starts at the maturity date once that has passed, otherwise today. The sale, and any account entry, get this date. It can't be before the deposit started or after today."
          >
            <TextInput
              type="date"
              value={settleDate}
              onChange={(v) => {
                setDate(v);
                setLinkId(""); // a typed date replaces the linked entry's
              }}
            />
          </Field>
          <div className="rounded-lg bg-slate-50 p-3 text-sm">
            <div className="flex items-center text-xs font-medium text-slate-500">
              Value on that date
              <InfoTip
                large
                label="Value on that date"
                text="What the deposit had grown to on the settle date, from its rate and compounding, before any tax the bank held back. It stops growing at maturity. A dash means it can't be worked out (no deposit amount recorded, or a payout deposit with no value entered)."
              />
            </div>
            <div className="font-semibold text-slate-800">{shownValue === null ? "—" : money(shownValue, ccy)}</div>
          </div>
        </div>

        {mode === "withdraw" ? (
          accounts.length === 0 && !cashLink ? (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
              You have no account to pay into. Add one under Accounts first, or choose Renewed.
            </p>
          ) : (
            <>
              {cashLink ? (
                <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
                  Paid into {accountLabel(state, cashLink)}, the account this deposit is linked to. Its sale puts the money there, so no
                  separate entry is made.
                </p>
              ) : (
              <Field
                label="Paid into"
                error={shown.account}
                info="The account the money arrived in. The entry made there raises its balance but stays out of income and spending reports, because the money only moved: the interest already counts in the deposit's return."
              >
                <Select
                  value={accountId}
                  onChange={(v) => {
                    setAccountId(v);
                    setAmountStr(null); // suggest again in the new account's currency
                    setRateStr(null);
                    setLinkId("");
                  }}
                  options={accountOptions}
                />
              </Field>
              )}

              {candidates.length > 0 && (
                <fieldset className="min-w-0 space-y-1 rounded-lg border border-slate-200 p-3">
                  <legend className="px-1">
                    <SectionTitle
                      info={`Income entries on this account within ${CREDIT_MATCH.days} days of the settle date, for ${Math.round(CREDIT_MATCH.low * 100)}% to ${Math.round(CREDIT_MATCH.high * 100)}% of the value (banks deduct tax from the interest, so the credit is often a little less). Pick the one that is this payout and no new entry is made: that entry is tied to the deposit and left out of income reports, and the settle date and amount become its own.`}
                    >
                      Already in this account?
                    </SectionTitle>
                  </legend>
                  {[...candidates, null].map((t) => (
                    <label key={t?.id ?? "none"} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-1 text-sm hover:bg-slate-50">
                      <input
                        type="radio"
                        name="fd-credit"
                        className="h-4 w-4 shrink-0"
                        checked={(t?.id ?? "") === (link?.id ?? "")}
                        onChange={() => setLinkId(t?.id ?? "")}
                      />
                      {t ? (
                        <span className="min-w-0">
                          <span className="font-medium text-slate-700">{money(t.amount, t.currency)}</span>
                          <span className="text-slate-500"> on {dmy(t.date)}</span>
                          {t.note && <span className="block truncate text-xs text-slate-400">{t.note}</span>}
                        </span>
                      ) : (
                        <span className="text-slate-600">None of these: add a new entry</span>
                      )}
                    </label>
                  ))}
                  {shown.link && (
                    <p className="text-xs text-red-600" role="alert">
                      {shown.link}
                    </p>
                  )}
                </fieldset>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                  label={`Amount received${account ? ` (${account.currency})` : ""}`}
                  error={shown.amount}
                  hint={link ? "The linked entry's amount" : "After any tax the bank deducted"}
                  info="What actually arrived. It starts at the value on the settle date; change it to the credited amount. Tax deducted at source lowers the sale, and so the deposit's return, as it did your money."
                >
                  {link ? (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">{money(link.amount, link.currency)}</div>
                  ) : (
                    <NumberInput value={shownAmount} onChange={setAmountStr} placeholder="amount credited" />
                  )}
                </Field>
                {account && !sameCcy && (
                  <Field
                    label={`Rate (${account.currency} for 1 ${ccy})`}
                    error={shown.rate}
                    hint={saleDayRate === null ? "No rate known for that day: type the bank's" : "That day's rate; change it to the bank's"}
                    info={`How many ${account.currency} one ${ccy} was worth when the money was paid. The sale is recorded in ${ccy} as the amount received divided by this rate, and the rate is saved with it.`}
                  >
                    <NumberInput value={saleRateText} onChange={setRateStr} placeholder="e.g. 83.2" />
                  </Field>
                )}
              </div>

              {!link && !cashLink && (
                <Field label="Note (optional)" info={`Shown on the account entry. Left empty, it reads "FD settled: ${holding.name}".`}>
                  <TextInput value={note} onChange={setNote} placeholder={`FD settled: ${holding.name}`} />
                </Field>
              )}
            </>
          )
        ) : (
          <>
            <Field
              label={`Payout (${ccy})`}
              error={shown.payout}
              info="What the deposit paid out on the settle date, after any tax. It starts at the value on that date. The new deposits, and anything left over, must add up to it."
            >
              <NumberInput value={shownPayout} onChange={setPayoutStr} placeholder="amount paid out" />
            </Field>

            {deposits.map((d, i) => {
              const e = shown.deposits?.[i] ?? {};
              return (
                <div key={d.key} className="space-y-3 rounded-lg border border-slate-200 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <SectionTitle info="A deposit opened with this payout. It gets the old deposit's owner, account and currency, and its amount is recorded as put in on its start date.">
                      {deposits.length === 1 ? "New deposit" : `New deposit ${i + 1}`}
                    </SectionTitle>
                    {deposits.length > 1 && (
                      <Button variant="ghost" className="min-h-11" onClick={() => removeDeposit(i)}>
                        Remove
                      </Button>
                    )}
                  </div>
                  <Field label="Name" error={e.name} info="What the new deposit is called in your investments.">
                    <TextInput value={d.name ?? depositName(i)} onChange={(v) => setDeposit(i, { name: v })} />
                  </Field>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label={`Amount (${ccy})`} error={e.amount} info="How much of the payout went into this deposit.">
                      <NumberInput value={amountOf(d)} onChange={(v) => setDeposit(i, { amount: v })} placeholder="e.g. 100000" />
                    </Field>
                    <Field label="Interest rate (% p.a.)" error={e.ratePct} info="The new deposit's yearly interest rate. It starts at the old deposit's.">
                      <NumberInput value={d.rate} onChange={(v) => setDeposit(i, { rate: v })} placeholder="e.g. 7.1" />
                    </Field>
                    <Field label="Compounding" info="How often the bank adds the interest to the deposit, so it earns interest too. Simple: never.">
                      <Select
                        value={d.compounding}
                        onChange={(v) => setDeposit(i, { compounding: v as FdCompounding })}
                        options={[...INTEREST_FREQUENCY_OPTIONS, { value: "simple", label: "Simple (no compounding)" }]}
                      />
                    </Field>
                    <Field label="Start date" error={e.startDate} info="When this deposit started: the settle date unless the bank opened it later. Not before the settle date, not after today.">
                      <TextInput type="date" value={startOf(d)} onChange={(v) => setDeposit(i, { start: v })} />
                    </Field>
                    {/* Full width on a phone, so the unit ("months") isn't cut off. */}
                    <div className="col-span-2 sm:col-span-1">
                      <Field
                        label="Tenure"
                        error={tenureErrors[i]}
                        info="How long the deposit runs, counted from its start date. It fills in the maturity date. It starts at the old deposit's term."
                      >
                        <div className="flex gap-2">
                          <NumberInput value={d.tenure} onChange={(v) => setDeposit(i, { tenure: v })} placeholder="e.g. 12" />
                          <Select
                            value={d.unit}
                            onChange={(v) => setDeposit(i, { unit: v as TenureUnit })}
                            ariaLabel="Tenure unit"
                            options={[
                              { value: "days", label: "days" },
                              { value: "months", label: "months" },
                              { value: "years", label: "years" },
                            ]}
                          />
                        </div>
                      </Field>
                    </div>
                    <Field
                      label="Maturity date"
                      error={e.maturityDate}
                      hint={d.tenure.trim() !== "" ? "From the tenure" : undefined}
                      info="When the deposit pays out. It comes from the tenure; clear the tenure to type the date instead. You get a reminder as it nears."
                    >
                      {d.tenure.trim() !== "" ? (
                        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">{maturityOf(d) ? dmy(maturityOf(d)) : "—"}</div>
                      ) : (
                        <TextInput type="date" value={d.maturity} onChange={(v) => setDeposit(i, { maturity: v })} />
                      )}
                    </Field>
                  </div>
                </div>
              );
            })}
            <Button variant="ghost" className="min-h-11 w-full" onClick={addDeposit}>
              + Add another deposit
            </Button>

            <div className="rounded-lg bg-slate-50 p-3 text-sm">
              <div className="flex items-center text-xs font-medium text-slate-500">
                Left over
                <InfoTip
                  large
                  label="Left over"
                  text="The payout minus the new deposits. Anything left over goes into the account you choose, as an entry left out of income reports, like a withdrawal. A difference of a cent or less counts as none."
                />
              </div>
              <div className={`font-semibold ${rest < 0 ? "text-red-600" : "text-slate-800"}`}>
                {Number.isFinite(payout) ? money(rest, ccy) : "—"}
              </div>
              {shown.rest && (
                <p className="mt-1 text-xs text-red-600" role="alert">
                  {shown.rest}
                </p>
              )}
            </div>

            {rest > 0 && cashLink && (
              <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
                The rest, {money(rest, ccy)}, stays in {accountLabel(state, cashLink)}, the account this deposit is linked to. The new
                deposits stay linked to it.
              </p>
            )}
            {rest > 0 && !cashLink && (
              <>
                {accounts.length === 0 ? (
                  <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
                    You have no account for the rest. Add one under Accounts first, or put it all into new deposits.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field
                      label="Rest paid into"
                      error={shown.account}
                      info="The account the left-over money went to. The entry raises its balance but stays out of income and spending reports."
                    >
                      <Select
                        value={restAccountId}
                        onChange={(v) => {
                          setRestAccountId(v);
                          setRestRateStr(null);
                        }}
                        options={accountOptions}
                      />
                    </Field>
                    {restAccount && !restSame && (
                      <Field
                        label={`Rate (${restAccount.currency} for 1 ${ccy})`}
                        error={shown.rate}
                        hint={restDayRate === null ? "No rate known for that day: type the bank's" : "That day's rate; change it to the bank's"}
                        info={`How many ${restAccount.currency} one ${ccy} was worth that day. The rest is credited as the left-over amount times this rate, and the rate is saved with the sale.`}
                      >
                        <NumberInput value={shownRestRate} onChange={setRestRateStr} placeholder="e.g. 83.2" />
                      </Field>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}

        {shown.form && <p className="text-sm text-red-600">{shown.form}</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}
        {outcome && <p className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{outcome}</p>}

        {/* Kept in view at the bottom of a long dialog, so the main button is always reachable. */}
        <div className="sticky -bottom-5 -mx-5 flex justify-end gap-2 border-t border-slate-100 bg-white px-5 py-3">
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            Cancel
          </Button>
          <Button className="min-h-11" onClick={() => void confirm()} disabled={busy || (mode === "withdraw" && accounts.length === 0 && !cashLink)}>
            Settle
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** The repair notice: settled deposits with no sale on record, listed for the user to add each
 *  sale after checking it. Nothing is written until they confirm one. */
export function FdRepairNotice({ candidates }: { candidates: readonly RepairCandidate[] }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<RepairCandidate | null>(null);
  // For a deposit with an unmarked sale: the user said that sale was a part withdrawal.
  const [addInstead, setAddInstead] = useState(false);
  const closePicked = (): void => {
    setPicked(null);
    setAddInstead(false);
  };
  if (candidates.length === 0) return null;
  const n = candidates.length;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800" role="status">
        <span className="flex min-w-0 flex-1 items-center">
          <span>
            {n} settled fixed deposit{n === 1 ? " is" : "s are"} missing from your returns: {n === 1 ? "its" : "their"} sale isn't on record as the settlement.
          </span>
          <InfoTip
            large
            label="Settled deposits with no sale"
            text="Deposits settled before the app recorded a sale when settling left your returns with no exit for them, so their gain dropped out. The same happens when a device with an older version of the app edits a settlement sale: it drops the mark that ends the deposit. Review each one: the app suggests a sale from the matching 'FD settled' entry or from the value at maturity. When the deposit already has a sale, you choose whether that sale was the settlement (mark it) or a part withdrawal (add the settlement after it). Nothing changes until you confirm."
          />
        </span>
        <Button variant="ghost" className="min-h-11" onClick={() => setOpen(true)}>
          Review
        </Button>
      </div>
      {open && !picked && (
        <Modal title="Settled deposits with no sale" onClose={() => setOpen(false)} autoFocus={false}>
          <div className="space-y-3">
            <p className="text-sm text-slate-500">Check each one. Nothing changes until you confirm.</p>
            <ul className="divide-y divide-slate-100">
              {candidates.map((c) => (
                <li key={c.holding.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-slate-700">{c.holding.name}</span>
                    <span className="block text-xs text-slate-500">
                      {c.sale
                        ? `Last sale, on ${dmy(c.sale.date)}, isn't marked as the settlement`
                        : c.txn
                          ? `Matched to an entry on ${dmy(c.txn.date)}`
                          : `No matching entry; suggests ${dmy(c.date)}`}
                    </span>
                  </span>
                  <Button variant="ghost" className="min-h-11 shrink-0" onClick={() => setPicked(c)}>
                    Review
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        </Modal>
      )}
      {picked && (!picked.sale || addInstead) && <RepairSaleModal candidate={picked} onClose={closePicked} />}
      {picked?.sale && !addInstead && (
        <MarkSaleModal candidate={picked} sale={picked.sale} onClose={closePicked} onAddInstead={() => setAddInstead(true)} />
      )}
    </>
  );
}

/** A deposit whose last sale isn't marked as the settlement: mark it, or say it was a part
 *  withdrawal and add the settlement after it. */
function MarkSaleModal({
  candidate,
  sale,
  onClose,
  onAddInstead,
}: {
  candidate: RepairCandidate;
  sale: HoldingEvent;
  onClose: () => void;
  onAddInstead: () => void;
}) {
  const { state, store } = usePortfolio();
  const { holding } = candidate;
  const ccy = holding.currency;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The deposit's figures if this sale is marked as the settlement.
  const marked = useMemo(() => {
    const events = state.holdingEvents.filter((e) => e.holdingId === holding.id).map((e) => (e.id === sale.id ? { ...e, closes: true } : e));
    return holdingPnl(events);
  }, [state.holdingEvents, holding.id, sale.id]);
  const loss = marked.absoluteGain !== null && marked.absoluteGain < 0;
  // A sale with no entry pays into the account the deposit is linked to. An older copy that
  // dropped the mark dropped `cashElsewhere` too, so ask again; the default keeps the balance.
  const linked = markSaleLinkedAccount(holding, state.holdingEvents.filter((e) => e.holdingId === holding.id), sale.id, state.accounts);
  const [cashElsewhere, setCashElsewhere] = useState(sale.cashElsewhere === true);
  const saleCash = (sale.amount ?? 0) - (sale.fee ?? 0);
  const confirm = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      await store.markFdSale(holding.id, sale.id, linked ? cashElsewhere : undefined);
      onClose();
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : "Could not mark the sale.");
    }
  };
  return (
    <Modal title={`Sale of ${holding.name}`} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-slate-500">
          This deposit's last sale, on {dmy(sale.date)}
          {sale.amount !== undefined ? ` of ${money2(sale.amount, ccy)}` : ""}, isn't marked as the sale that settled it, so its gain
          is missing from your returns. Which was it?
        </p>
        <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
          <p className="font-medium">It was the settlement</p>
          <p className="text-slate-600">
            A device with an older version of the app edited it and dropped the mark. Marking it keeps its date and amount: put in{" "}
            {money2(marked.invested, ccy)}, paid out {money2(marked.income, ccy)} in all
            {marked.absoluteGain === null
              ? ""
              : marked.absoluteGain < 0
                ? `, a loss of ${money2(-marked.absoluteGain, ccy)}`
                : `, a gain of ${money2(marked.absoluteGain, ccy)}`}
            .
          </p>
          {loss && (
            <p className="text-amber-800">
              That is a loss. A fixed deposit rarely loses money, so this sale was most likely a part withdrawal.
            </p>
          )}
          {linked && (
            <fieldset className="space-y-2 pt-1">
              <legend className="sr-only">Where the money is on record</legend>
              <p>
                This deposit is linked to {accountLabel(state, linked)}. Apart from this sale, is the money it paid out already in your
                records?
              </p>
              <label className="flex min-h-11 cursor-pointer items-start gap-3">
                <input
                  type="radio"
                  name="mark-cash-elsewhere"
                  className="mt-0.5 h-4 w-4 shrink-0"
                  checked={cashElsewhere}
                  onChange={() => setCashElsewhere(true)}
                />
                <span>
                  Yes: an entry already has it, or it went into a new deposit I added that isn't linked to {linked.name}. The sale moves
                  nothing in {linked.name}.
                </span>
              </label>
              <label className="flex min-h-11 cursor-pointer items-start gap-3">
                <input
                  type="radio"
                  name="mark-cash-elsewhere"
                  className="mt-0.5 h-4 w-4 shrink-0"
                  checked={!cashElsewhere}
                  onChange={() => setCashElsewhere(false)}
                />
                <span>
                  No, or it went into a new deposit linked to {linked.name}. The sale puts it into {linked.name}.
                </span>
              </label>
              <p className="text-slate-600">
                {cashElsewhere === (sale.cashElsewhere === true)
                  ? `${linked.name} stays as it is.`
                  : cashElsewhere
                    ? `${linked.name} goes down by ${money2(saleCash, ccy)}.`
                    : `${linked.name} goes up by ${money2(saleCash, ccy)}.`}
              </p>
            </fieldset>
          )}
        </div>
        <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
          <p className="font-medium">It was a part withdrawal</p>
          <p className="text-slate-600">The settlement itself was never recorded. Add it after this sale, which stays as it is.</p>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            Cancel
          </Button>
          {/* The likelier choice is the filled one: a loss points to a part withdrawal. */}
          <Button variant={loss ? "primary" : "ghost"} className="min-h-11" onClick={onAddInstead} disabled={busy}>
            Add the settlement
          </Button>
          <Button variant={loss ? "ghost" : "primary"} className="min-h-11" onClick={() => void confirm()} disabled={busy}>
            Mark as settlement
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Check and add the sale of one settled deposit with none. */
function RepairSaleModal({ candidate, onClose }: { candidate: RepairCandidate; onClose: () => void }) {
  const { state, store } = usePortfolio();
  const today = todayIso();
  const { holding, txn } = candidate;
  const events = useMemo(() => state.holdingEvents.filter((e) => e.holdingId === holding.id), [state.holdingEvents, holding.id]);
  const entryAccount = txn ? state.accounts.find((a) => a.id === txn.accountId) : undefined;
  const [useEntry, setUseEntry] = useState(txn !== undefined);
  const [date, setDate] = useState(candidate.txn ? defaultRepairDate(holding, events, today) : candidate.date);
  // With the entry: the sale's date, on or before the entry's (see RepairCandidate.date).
  const [entryDate, setEntryDate] = useState(candidate.date);
  const [amountStr, setAmountStr] = useState<string | null>(null);
  const [rateStr, setRateStr] = useState(rateText(candidate.rate ?? null));
  // A linked deposit settled on an older copy of the app usually has its money on record already
  // (an entry under another note, or a new deposit added by hand without the link), so by default
  // the sale moves nothing. A new deposit linked to the same account took its money from there.
  const [cashElsewhere, setCashElsewhere] = useState(true);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ccy = holding.currency;
  const sameCcy = entryAccount?.currency === ccy;

  const value = isValidIsoDate(date) && date <= today ? fdValueOn(holding, events, date) : null;
  const shownAmount = amountStr ?? cents(value);
  // The account the sale would pay into through the deposit's cash link (none when tied to the entry).
  const linked = useEntry && txn ? undefined : repairLinkedAccount(holding, state.accounts, date);
  const req: RepairRequest =
    useEntry && txn
      ? { date: entryDate, amount: Number.NaN, txnId: txn.id, rate: sameCcy ? 1 : num(rateStr) }
      : { date, amount: num(shownAmount), ...(linked ? { cashElsewhere } : {}) };
  const problem = repairError(req, { holding, events, allEvents: state.holdingEvents, accounts: state.accounts, transactions: state.transactions, today });
  const saleAmount = useEntry && txn ? (sameCcy ? txn.amount : num(rateStr) > 0 ? txn.amount / num(rateStr) : null) : num(shownAmount);
  // Shown under the Rate field when that is the problem; any other problem shows below the form.
  const rateProblem = useEntry && txn && !sameCcy && problem !== undefined && problem === rateError(num(rateStr), false);

  const confirm = async (): Promise<void> => {
    setTried(true);
    setError(null);
    if (problem) return;
    setBusy(true);
    try {
      await store.recordFdSale(holding.id, req);
      onClose();
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : "Could not add the sale.");
    }
  };

  return (
    <Modal title={`Sale of ${holding.name}`} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-slate-500">
          {candidate.sale
            ? `The sale on ${dmy(candidate.sale.date)} stays as a part withdrawal. Check the date and amount of the settlement, on or after that sale, then add it.`
            : events.some((e) => e.type === "sell")
              ? "This deposit's settlement isn't on record, so its gain is missing from your returns. Check the date and amount of the settlement, on or after its last sale, then add it."
              : "This deposit was settled before the app recorded a sale, so its gain is missing from your returns. Check the date and amount, then add the sale."}
        </p>
        {txn && entryAccount && (
          <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg bg-slate-50 p-3 text-sm">
            <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={useEntry} onChange={(e) => setUseEntry(e.target.checked)} />
            <span className="min-w-0">
              <span className="flex items-center font-medium text-slate-700">
                It arrived as this entry
                <InfoTip
                  large
                  label="It arrived as this entry"
                  text="Found by its note, 'FD settled' and the deposit's name, and the same owner. Ticked, the sale gets the entry's amount (divided by the rate when the account is in another currency), and the entry is tied to the deposit and left out of income reports. Untick it to type the amount too."
                />
              </span>
              <span className="block text-slate-600">
                {money2(txn.amount, txn.currency)} on {dmy(txn.date)}, {accountLabel(state, entryAccount)}
              </span>
            </span>
          </label>
        )}

        {useEntry && txn ? (
          <>
            <Field
              label="Settle date"
              info="The day the money came out of the deposit, on or before the day the entry arrived. Settling used to date the entry the day it was recorded, so this starts at the maturity date when the entry came after it."
            >
              <TextInput type="date" value={entryDate} onChange={setEntryDate} />
            </Field>
            {!sameCcy && entryAccount ? (
              <Field
                label={`Rate (${entryAccount.currency} for 1 ${ccy})`}
                error={tried && rateProblem ? problem : undefined}
                info={`How many ${entryAccount.currency} one ${ccy} was worth that day. The sale is recorded in ${ccy} as the entry's amount divided by this rate.`}
              >
                <NumberInput value={rateStr} onChange={setRateStr} placeholder="e.g. 83.2" />
              </Field>
            ) : null}
          </>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              label="Settle date"
              info="The day the money came out of the deposit. It starts at the maturity date once that has passed, otherwise today."
            >
              <TextInput
                type="date"
                value={date}
                onChange={(v) => {
                  setDate(v);
                  setAmountStr(null);
                }}
              />
            </Field>
            <Field
              label={`Amount paid out (${ccy})`}
              info="What the deposit paid out, after any tax. It starts at the value on the settle date when the app can work that out; after a sale it can't, so type it in."
            >
              <NumberInput value={shownAmount} onChange={setAmountStr} placeholder="amount paid out" />
            </Field>
          </div>
        )}

        {linked && (
          <fieldset className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
            <legend className="sr-only">Where the money is on record</legend>
            <p className="text-slate-700">
              This deposit is linked to {accountLabel(state, linked)}. Is the money it paid out already in your records?
            </p>
            <label className="flex min-h-11 cursor-pointer items-start gap-3">
              <input
                type="radio"
                name="cash-elsewhere"
                className="mt-0.5 h-4 w-4 shrink-0"
                checked={cashElsewhere}
                onChange={() => setCashElsewhere(true)}
              />
              <span>
                Yes: an entry already has it, or it went into a new deposit I added that isn't linked to {linked.name}. The sale moves
                nothing in {linked.name}.
              </span>
            </label>
            <label className="flex min-h-11 cursor-pointer items-start gap-3">
              <input
                type="radio"
                name="cash-elsewhere"
                className="mt-0.5 h-4 w-4 shrink-0"
                checked={!cashElsewhere}
                onChange={() => setCashElsewhere(false)}
              />
              <span>No, or it went into a new deposit linked to {linked.name}. The sale puts it into {linked.name}.</span>
            </label>
          </fieldset>
        )}

        {tried && problem && !rateProblem && (
          <p className="text-sm text-red-600" role="alert">
            {problem}
          </p>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
        {!problem && saleAmount !== null && Number.isFinite(saleAmount) && (
          <p className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">
            Adds a sale of {money2(saleAmount, ccy)} on {dmy(useEntry && txn ? entryDate : date)} to {holding.name}. Its gain then counts in your returns.
            {linked && (cashElsewhere ? ` ${linked.name} stays as it is.` : ` It also adds ${money2(saleAmount, ccy)} to ${linked.name}.`)}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            Cancel
          </Button>
          <Button className="min-h-11" onClick={() => void confirm()} disabled={busy}>
            Add sale
          </Button>
        </div>
      </div>
    </Modal>
  );
}

const money2 = (n: number, c: string): string => formatMoneyExact(roundCents(n), c);
