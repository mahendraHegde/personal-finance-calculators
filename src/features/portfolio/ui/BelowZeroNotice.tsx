// A holding below 0 units: more was sold than there was, or a sale was typed in units of a holding
// that has none (BUG-23). The rule is `belowZero`; every way out opens a form, and nothing changes
// until the owner saves it.

import { formatDate } from "../../../lib/util/format";
import { belowZero, plainUnits } from "../domain/sale";
import type { Holding, HoldingEvent } from "../model/types";
import { Button } from "./components";

export function BelowZeroNotice({
  holding,
  events,
  hasValue,
  onSale,
  onBuy,
  onQuantity,
}: {
  holding: Holding;
  events: readonly HoldingEvent[];
  /** A value typed since still shows. */
  hasValue: boolean;
  /** Open that sale, as an amount or as it is. */
  onSale: (sale: HoldingEvent, asAmount: boolean) => void;
  onBuy: () => void;
  onQuantity: () => void;
}) {
  const bad = belowZero(holding, events);
  if (!bad) return null;
  const sold = `${plainUnits(bad.sale.units ?? 0)} ${bad.sale.units === 1 ? "unit" : "units"}`;
  return (
    <div className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
      {bad.kind === "no-units" ? (
        <p>
          The sale of {formatDate(bad.sale.date)} was entered as {sold}, but this holding was entered without a quantity, so the app can't tell what is left{hasValue ? "" : ", and shows no value"}. Say whether everything was sold.
        </p>
      ) : (
        <p>
          {plainUnits(bad.short)} more {bad.short === 1 ? "unit was" : "units were"} sold here than were ever held{hasValue ? "" : ", so the app shows no value"}. Correct the sale of {formatDate(bad.sale.date)} ({sold}), add a buy that is missing, or set the quantity you started with.
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="ghost" className="min-h-11" onClick={() => onSale(bad.sale, bad.kind === "no-units")}>
          {bad.kind === "no-units" ? "Put the sale right" : "Correct the sale"}
        </Button>
        {bad.kind === "oversold" && (
          <>
            <Button variant="ghost" className="min-h-11" onClick={onBuy}>
              Add a buy
            </Button>
            <Button variant="ghost" className="min-h-11" onClick={onQuantity}>
              Set quantity held
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
