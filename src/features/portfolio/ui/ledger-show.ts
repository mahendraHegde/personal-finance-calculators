// Bringing up Transactions with something picked: a link or a line elsewhere leads to certain entries.

import type { TxnFilter } from "../domain/transactions";
import { keepValue } from "./screen-memory";

export type LedgerTab = "entries" | "recurring";

/** Which of the two lists in Transactions is on show, kept as the other settings of a screen are. */
export const LEDGER_TAB_KEY = "transactions.tab";

/** The next time Transactions comes up it lists the entries of `filter`, of all years, with nothing else picked. */
export function showEntries(filter: TxnFilter): void {
  keepValue(LEDGER_TAB_KEY, "entries" satisfies LedgerTab);
  keepValue("expenses.filter", filter);
  keepValue("expenses.year", "");
  keepValue("expenses.month", "");
}
