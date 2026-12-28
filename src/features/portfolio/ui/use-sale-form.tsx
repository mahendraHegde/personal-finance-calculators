// The part of the transaction form that is only about a sale (BUG-23): in units or as an amount, how
// many there were, whether everything was sold, and what the rest is worth. The rules live in
// domain/sale; this file holds what was picked and says what it does.

import { useMemo, useState } from "react";
import { formatDate, formatMoney, formatMoneyExact, todayIso } from "../../../lib/util/format";
import { readNumber } from "../../../lib/util/number";
import { roundCents } from "../../../lib/money/currency";
import { linkedAccountOn } from "../domain/cash-link";
import { currentHoldingValue, holdingPnl, isClosed, isValidIsoDate, latestValuation, netUnits, unitsIncomplete } from "../domain/holdings";
import { asksWhatIsLeft, checkUnits, newRestId, plainUnits, amountOfSale, restsOf, saleWays, theRests, unitsText, unitsToSell, type SaleWay } from "../domain/sale";
import type { Holding, HoldingEvent, HoldingEventType } from "../model/types";
import { usePortfolio } from "../state/context";
import { Field, NumberInput, Select } from "./components";

/** What the sale part of the form adds to the event, and to the save. */
export interface SaleForm {
  /** How the sale is typed. A sale typed as an amount shows the Amount box instead of Units and Price. */
  way: SaleWay;
  /** Nothing about the sale stops it from being saved. */
  ok: boolean;
  /** Under the Units box: why that many can't be sold. */
  unitsError?: string;
  /** Beside Save, when the sale is what keeps it off. */
  whyOff?: string;
  /** Whether this sale ends the holding. Undefined: as it is stored. */
  closes: boolean | undefined;
  /** What the rest is worth, to save with the sale. */
  rest?: HoldingEvent;
  /** Above the amounts, and below them. */
  above: React.ReactNode;
  below: React.ReactNode;
}

export function useSaleForm({
  id,
  holding,
  holdingId,
  currency,
  type,
  date,
  initial,
  asAmount,
  units,
  price,
  amount,
  fee,
  setUnits,
  setAmount,
}: {
  /** The id the transaction is saved under. */
  id: string;
  holding: Holding | undefined;
  holdingId: string;
  currency: string;
  type: HoldingEventType;
  date: string;
  initial?: HoldingEvent | null;
  /** Start as an amount though it is stored in units: to put right a sale of a holding that has none. */
  asAmount: boolean;
  units: string;
  price: string;
  amount: string;
  fee: string;
  setUnits: (v: string) => void;
  setAmount: (v: string) => void;
}): SaleForm {
  const { state } = usePortfolio();
  const others = useMemo(() => state.holdingEvents.filter((e) => e.holdingId === holdingId && e.id !== initial?.id), [state.holdingEvents, holdingId, initial?.id]);
  const ways = saleWays(holding, others, initial);
  const stored = initial?.type === "sell" ? initial : undefined;
  const [picked, setPicked] = useState<SaleWay | null>(asAmount ? "amount" : null);
  const way = picked !== null && ways.includes(picked) ? picked : ways[0];
  // Everything, or a part: asked, never assumed. A stored amount says it already.
  const [all, setAll] = useState<boolean | null>(stored === undefined ? null : stored.closes ? true : stored.units === undefined ? false : null);
  const [restText, setRestText] = useState("");
  // One id while the form is open, so saving again after a failure can't add a second one.
  const [restId] = useState(() => newRestId(id));

  const isSale = type === "sell";
  const dated = isValidIsoDate(date);
  const day = dated ? formatDate(date) : "that day";
  const today = todayIso();
  const n = readNumber(units);
  const p = readNumber(price);
  const typed = readNumber(amount);
  const gross = way === "units" ? (n !== null && p !== null ? n * p : null) : typed;
  const paid = readNumber(fee) ?? 0;

  // --- in units ---
  const partHasNone = unitsIncomplete(others);
  const limit = dated ? unitsToSell(others, date) : null;
  const check = isSale && way === "units" && !holding?.onchain && dated && n !== null && n > 0 ? checkUnits(others, date, n, stored) : null;

  // --- as an amount ---
  const deposit = holding?.fd !== undefined;
  const asks = isSale && way === "amount" && asksWhatIsLeft(holding, others);
  // A deposit paid out in full is settled, which also asks where the money went. Only a sale already on
  // record can be said to have been the whole of it here.
  const settleInstead = asks && deposit && stored === undefined;
  const everything = asks && !settleInstead ? all : false;
  // Turned into a sale in units, it ends the holding only by leaving none.
  const closes = asks ? everything === true : way === "units" && stored !== undefined && stored.units === undefined ? false : undefined;
  const after: HoldingEvent[] =
    isSale && dated
      ? [...others, { id, holdingId, date, type: "sell", ...(way === "units" ? { units: n ?? 0, price: p ?? 0 } : { amount: typed ?? 0 }), closes: closes ?? stored?.closes, createdAt: initial?.createdAt ?? new Date().toISOString() }]
      : [];
  const valueAfter = currentHoldingValue(after);
  const lastValue = latestValuation(others);
  const reopened = everything === true && after.length > 0 && !isClosed(after);
  // The rest can be valued today only when the sale isn't dated later than that.
  const asksRest = asks && everything === false && dated && date <= today && (stored === undefined || way !== (stored.units !== undefined ? "units" : "amount") || valueAfter === null);
  const rest = readNumber(restText);
  const restOk = !asksRest || restText.trim() === "" || (rest !== null && rest >= 0);

  const money = (x: number): string => formatMoneyExact(roundCents(x), currency);
  const pnl = everything === true && gross !== null ? holdingPnl(after.map((e) => (e.id === id ? { ...e, fee: paid } : e))) : null;
  const linked = isSale && holding && dated ? linkedAccountOn(holding, state.accounts, date) : undefined;
  const elsewhere = stored !== undefined && (stored.txnId !== undefined || stored.cashElsewhere === true);

  // The values typed earlier for what this sale left, and what becomes of them when it is saved as it is now.
  const rests = stored ? restsOf(others, stored) : [];
  const shown = latestValuation(after);
  const changed = stored !== undefined && (date !== stored.date || everything !== (stored.closes === true) || (way === "units" ? n !== stored.units || p !== stored.price : typed !== stored.amount));
  const restNote =
    rests.length === 0
      ? null
      : !isSale
        ? `Saved as something else than a sale, it takes ${theRests(rests, currency)} out too, typed for what was left after the sale.`
        : !changed || !dated
          ? null
          : isClosed(after)
            ? `While the holding is closed, nothing counts of ${theRests(rests, currency)}, typed for what was left.`
            : shown !== undefined && rests.includes(shown)
              ? valueAfter !== null
                ? `What is left keeps ${theRests([shown], currency)}, typed for this sale. If that isn't right any more, correct it in the history.`
                : date > shown.date
                  ? `With this date the sale is after ${theRests([shown], currency)}, typed for what was left, so that no longer counts.`
                  : null
              : null;
  const aboutRest = restNote && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">{restNote}</p>;

  if (!isSale) {
    // A buy made smaller, or moved, can leave less than was sold: said, and saved all the same.
    const left = type === "buy" && !holding?.onchain && n !== null ? netUnits([...others, { id: "buy-being-entered", holdingId, date, type: "buy", units: n }]) : null;
    return {
      way: "units",
      ok: true,
      closes: undefined,
      above: null,
      below: (
        <>
          {left !== null && left < 0 && (initial?.type !== "buy" || n! < (initial.units ?? 0)) && (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
              With this, {plainUnits(-left)} more {-left === 1 ? "unit is" : "units are"} sold than were ever held. You can save it, and put the sales right afterwards.
            </p>
          )}
          {aboutRest}
        </>
      ),
    };
  }

  return {
    way,
    ok: check?.is !== "refused" && (!asks || settleInstead || all !== null) && restOk,
    unitsError: check?.is === "refused" ? unitsText(check, day, partHasNone) : undefined,
    whyOff:
      check?.is === "refused"
        ? "More units than there were: correct the units to save."
        : asks && !settleInstead && all === null && gross !== null
          ? "Say whether everything was sold to save."
          : undefined,
    closes,
    rest: asksRest && rest !== null && rest >= 0 ? { id: restId, holdingId, date: today, type: "valuation", amount: rest } : undefined,
    above:
      ways.length > 1 ? (
        <Field
          label="Enter the sale"
          info="In units: how many were sold and the price of one. As an amount: what the sale brought in, for a holding, or a part of one, that was entered without a quantity. The app then asks what is left, as an amount doesn't say it."
        >
          <Select
            value={way}
            onChange={(v) => {
              setPicked(v as SaleWay);
              if (v === "amount" && amount.trim() === "") {
                if (stored?.units !== undefined) setAmount(amountOfSale(stored));
                else if (n !== null && p !== null) setAmount(amountOfSale({ units: n, price: p } as HoldingEvent));
              }
            }}
            options={[
              { value: "units", label: "In units" },
              { value: "amount", label: "As an amount" },
            ]}
          />
        </Field>
      ) : null,
    below: (
      <>
        {way === "units" && limit && limit.free > 0 && check?.is !== "short" && !holding?.onchain && (
          <div className="flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
            <span>
              {plainUnits(limit.free)} can be sold on {day}.
            </span>
            {n !== limit.free && (
              <button type="button" className="min-h-11 font-medium text-blue-600 hover:underline" onClick={() => setUnits(plainUnits(limit.free))}>
                Sell all of them
              </button>
            )}
          </div>
        )}
        {check?.is === "ok" && partHasNone && netUnits(others) === n && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            That leaves no units, which closes the whole holding, with the part that was entered without a quantity. If you still have that part, enter this sale as an amount.
          </p>
        )}
        {check?.is === "short" && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            This sale is of more units than there were. {unitsText(check, day, partHasNone)} Correct the units here, or add the buy that is missing.
          </p>
        )}
        {settleInstead && (
          <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">
            This is for taking out a part. If the deposit paid out in full, close this and use Settle FD in the holding instead: it asks where the money went.
          </p>
        )}
        {asks && !settleInstead && (
          <fieldset className="space-y-1 rounded-lg border border-slate-200 p-3">
            <legend className="px-1 text-sm font-medium text-slate-700">Was everything sold?</legend>
            {[
              { value: true, label: "Everything", text: "The holding is closed, and what it gained or lost stays in your returns." },
              { value: false, label: "A part", text: "The holding stays, with a new value for the rest." },
            ].map((o) => (
              <label key={o.label} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md px-1 py-1.5 text-sm hover:bg-slate-50">
                <input type="radio" name="sold-everything" className="mt-0.5 h-4 w-4 shrink-0" checked={all === o.value} onChange={() => setAll(o.value)} />
                <span className="min-w-0">
                  <span className="font-medium text-slate-700">{o.label}</span>
                  <span className="block text-xs text-slate-500">{o.text}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {aboutRest}
        {asksRest && (
          <Field
            label={`What the rest is worth today (${currency})`}
            error={rest !== null && rest < 0 ? "Can't be below 0" : undefined}
            info={`The value of what you still have. It is saved with the sale, as a value dated today.${deposit ? " A deposit with a part taken out is no longer worked out from its interest, so type its value from the bank's statement from time to time." : ""}`}
          >
            <NumberInput currency={currency} value={restText} onChange={setRestText} placeholder="value of what is left" />
          </Field>
        )}
        {asksRest && restText.trim() === "" && (
          <p className="-mt-1 text-xs text-amber-700">
            {valueAfter !== null && lastValue
              ? `Left empty, the value of ${formatDate(lastValue.date)}, ${formatMoney(valueAfter, currency)}, stays. Type another if that one didn't allow for this sale.`
              : "Left empty, the holding shows “needs value” and counts for nothing in net worth until you add one."}
          </p>
        )}
        {pnl && !reopened && (
          <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">
            {pnl.absoluteGain === null
              ? "The holding moves to Closed. Its gain isn't known, as no cost is recorded."
              : `The holding moves to Closed: ${money(pnl.invested)} put in, ${money(pnl.income)} got back in all, ${pnl.absoluteGain < 0 ? `a loss of ${money(-pnl.absoluteGain)}` : `a gain of ${money(pnl.absoluteGain)}`}.`}
          </p>
        )}
        {reopened && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Money was put into this holding after that sale, so it stays open. Check the date if everything was really sold.
          </p>
        )}
        {gross !== null && gross > 0 && (
          <p className="text-xs text-slate-600">
            {linked
              ? elsewhere
                ? `${linked.name} stays as it is: this sale's money is on record there another way.`
                : `${linked.name}'s balance goes up by ${money(gross - paid)}${paid > 0 ? ", the fee taken off" : ""}. Don't also enter it as income there.`
              : stored !== undefined || holding?.onchain
                ? null
                : holding?.cashAccountId
                  ? "No account's balance changes: this sale is dated before the day the holding's cash link counts from."
                  : "No account's balance changes. To put a sale's money into an account, link one in the holding's Edit details, Cash."}
          </p>
        )}
      </>
    ),
  };
}
