// "Delete holding": what the question says before a holding goes with all its entries, and what it was
// about, so that only what was shown is deleted. And what goes with an account that no entry uses. No
// dependencies on storage or UI.

import { roundCents } from "../../../lib/money/currency";
import { formatMoney, formatMoneyExact } from "../../../lib/util/format";
import type { Account, Holding, HoldingEvent, ID } from "../model/types";
import { cashMovements, withPayoutOrAccrual } from "./cash-link";
import { holdingPnl } from "./holdings";
import { isImportedEvent } from "./import/holdings";
import { isRecordOnly } from "./lent";
import { accountBalances } from "./networth";
import { linkFamily, linkKey, readerOf, stoppedUnread, walletKey } from "./wallets";

export interface DeleteQuestion {
  title: string;
  /** What it changes, and whether there is a way back. */
  says: string[];
  /** It moves the balance of the account that the holding's cash is linked to. */
  cashChange: boolean;
  /** The records and the words together: when this is another text, something changed since. */
  shown: string;
}

interface Records {
  accounts: Account[];
  holdings: Holding[];
  holdingEvents: HoldingEvent[];
}

/** Does a refresh add a holding for the wallet position of `h`, while the wallet has it: an account
 *  reads the wallet and has no holding for the position, not even one that was stopped? */
function refreshAdds({ onchain, accountId }: Holding, accounts: readonly Account[], holdings: readonly Holding[]): boolean {
  const key = walletKey(accounts.find((a) => a.id === accountId)?.wallet);
  if (!onchain || key === null) return false;
  const reader = readerOf(accounts, holdings, key);
  return reader !== undefined && reader.wallet!.chain === linkFamily(onchain) && !holdings.some((x) => x.accountId === reader.id && x.onchain && linkKey(x.onchain) === linkKey(onchain));
}

/** Null when the holding is gone. `nameOf`: an account's name for a sentence. */
export function deleteQuestion(records: Records, id: ID, today: string, nameOf: (a: Account) => string): DeleteQuestion | null {
  const { accounts, holdings } = records;
  const h = holdings.find((x) => x.id === id);
  if (!h) return null;
  const events = records.holdingEvents.filter((e) => e.holdingId === id);
  const says: string[] = [];

  const { value } = holdingPnl(withPayoutOrAccrual(h, events, accounts, today));
  if (value !== null && !h.archived) says.push(`It is worth ${formatMoney(value, h.currency)} now.`);

  const moved = cashMovements([h], events, accounts, today);
  const account = accounts.find((a) => a.id === moved[0]?.accountId);
  if (account) {
    const net = moved.reduce((s, m) => s + m.amount, 0);
    const money = (n: number): string => formatMoney(n, account.currency);
    says.push(
      `${nameOf(account)}'s balance includes ${moved.length === 1 ? `1 movement from it, ${money(net)}` : `${moved.length} movements from it, together ${money(net)}`}. Without ${moved.length === 1 ? "it" : "them"} the balance ${Math.abs(net) < 0.005 ? "stays the same" : `goes ${net > 0 ? "down" : "up"} by ${money(Math.abs(net))}`}. If that money really moved, keep the holding.`,
    );
  }

  const back = ["This can't be undone."];
  if (events.some((e) => isImportedEvent(e) || e.importedAs?.length)) back.push("Entries from a file can be imported again.");
  const others = holdings.filter((x) => x.id !== id);
  if (refreshAdds(h, accounts, others)) {
    back.push("If the wallet still has it, the next refresh adds it again, without its history.");
    // Stopped by hand it stays out. One whose wallet wasn't read comes back by itself.
    if (h.archived) back.push(...(stoppedUnread(h) ? [] : ["Kept as it is, it stays out of your totals."]));
    else if (!refreshAdds(h, accounts, [...others, { ...h, archived: true }])) back.push("To leave it out, keep it and tap Stop tracking.");
  }
  says.push(back.join(" "));

  const n = events.length;
  const title = n === 0 ? `Delete ${h.name}? It has no entries.` : `Delete ${h.name} with its ${n === 1 ? "1 entry" : `${n} entries`}?`;
  return { title, says, cashChange: moved.length > 0, shown: JSON.stringify([h, events, title, says]) };
}

/** What goes with an account when it is deleted though nothing is recorded on it: the money it started
 *  with, and the auto-pay of the cards it pays (BUG-138). Empty when it is safe to delete. `hasRate`:
 *  whether its currency has a rate today, as net worth leaves out an account without one. */
export function accountGoes(account: Account, accounts: readonly Account[], today: string, nameOf: (a: Account) => string, hasRate: boolean): string[] {
  const says: string[] = [];
  const balance = roundCents(accountBalances([account], [], undefined, today).get(account.id) ?? 0);
  if (balance !== 0) {
    const money = (n: number): string => formatMoneyExact(n, account.currency);
    const worth = isRecordOnly(account) || !hasRate ? ". Net worth didn't count it." : `, so your net worth goes ${balance > 0 ? "down by that" : `up by ${money(-balance)}`}.`;
    says.push(`Its balance of ${money(balance)} goes with it${worth}`);
  }
  const cards = accounts.filter((a) => a.id !== account.id && a.autopay?.fromAccountId === account.id).map(nameOf);
  if (cards.length === 1) says.push(`${cards[0]} is paid from it: its auto-pay is switched off.`);
  if (cards.length > 1) says.push(`${cards.slice(0, -1).join(", ")} and ${cards[cards.length - 1]} are paid from it: their auto-pay is switched off.`);
  return says;
}
