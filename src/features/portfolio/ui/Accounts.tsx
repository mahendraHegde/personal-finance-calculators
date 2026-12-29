// Manage the building blocks: family members, accounts, and categories.
// Each row is click-to-edit (the save methods upsert by id); the inline "remove"
// stays available and stops the click from also opening the editor.

import { useMemo, useState } from "react";
import { newId } from "../../../lib/util/id";
import { tryConvert } from "../../../lib/money/currency";
import { readNumber } from "../../../lib/util/number";
import { formatDate, formatMoney, formatMoneyExact, todayIso, withoutResidue } from "../../../lib/util/format";
import { Eye, EyeOff } from "lucide-react";
import { InfoTip } from "../../../components/retirement/ui";
import { accountSummaries, type AccountSummary } from "../domain/account-view";
import { accountGoes } from "../domain/delete-question";
import { EVM_CHAINS_TEXT } from "../domain/evm";
import { accountsWithWallet, readerOf, walletChainOf, walletKey } from "../domain/wallets";
import { readAgainBy, unreadBy, type UnreadAnswer, type UnreadHolding } from "../domain/wallet-watch";
import { usePortfolio } from "../state/context";
import { cashMovements, movementCounts } from "../domain/cash-link";
import { useInterestTerms } from "./InterestTerms";
import { CorrectBalanceModal } from "./CorrectBalance";
import { LentDialog } from "./MoneyLent";
import { effectLines, openingEffect } from "./opening-effect";
import { useSettled } from "./use-settled";
import { OwedQuestions } from "./OwedQuestion";
import { archivingStops } from "../domain/recurring-rules";
import { isLentAccount, isRecordOnly, lastRepayments, lentToSave, recordOnlyToSave } from "../domain/lent";
import { isAssetAccount } from "../domain/networth";
import {
  needsSide,
  openingAfterTypeChange,
  openingSide,
  openingText,
  openingToSave,
  openingUnreadable,
  signTurns,
  type OpeningSide,
} from "../domain/owed";
import type { Account, AccountType, Category, InterestFrequency, Person } from "../model/types";
import { SHARED } from "../model/types";
import type { PortfolioState } from "../state/store";
import { isFailedWrite, reportFailedWrite } from "../state/failed-writes";
import { Badge, Button, Card, EmptyState, Field, FormButtons, Modal, NumberInput, SaveError, Select, SectionTitle, TextInput } from "./components";
import {
  accountNameIn,
  composeAccountExtras,
  CURRENCY_CHOICES,
  currencyInUse,
  displayFx,
  eventsByHolding,
  holdingAccountOptions,
  holdingValuesToday,
  INTEREST_FREQUENCY_OPTIONS,
  ownerLabel,
  personOptions,
  referenceSummary,
  scanBalances,
  shownBalance,
} from "./helpers";
import { useKeptState } from "./screen-memory";
import { loadPriceChecks } from "./price-news";
import { comeBackText, walletMoney } from "./wallet-doubts";
import { UnreadQuestion } from "./WalletQuestions";
import { answerUnread } from "./wallet-refresh";
import { humanError } from "./sync-readings";
import { useSaving } from "./use-saving";
import { useTooSoon } from "./use-too-soon";

type EntityKind = "person" | "account" | "category";
type Entity = Person | Account | Category;

const byName = <T extends { name: string }>(a: T, b: T): number => a.name.localeCompare(b.name);

const ACCOUNT_TYPES: AccountType[] = [
  "bank",
  "cash",
  "creditcard",
  "brokerage",
  "crypto",
  "fd",
  "realestate",
  "liability",
];
const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  bank: "bank",
  cash: "cash",
  creditcard: "credit card",
  brokerage: "brokerage",
  crypto: "crypto",
  fd: "fixed deposit",
  realestate: "real estate",
  liability: "liability",
};

/** One account's balance on the Accounts list (`accountSummaries`): the balance in its own
 *  currency (and the display one), red with "overdrawn" or "owed" below 0, "in your favour" on a
 *  card or loan above it, the interest estimate inside it, and for an account with investments
 *  filed under it, cash, holdings and the total. */
function BalanceLine({ account: a, summary: s, base }: { account: Account; summary: AccountSummary; base: string }) {
  const shown = shownBalance(a, s.cash);
  const cashText =
    formatMoney(shown.amount, a.currency) +
    (a.currency === base ? "" : s.cashBase === null ? ` (no rate to ${base})` : ` (${formatMoney(shown.amount === 0 ? 0 : s.cashBase, base)})`);
  const cash = (
    <span className={shown.below ? "text-red-600" : "text-slate-700"}>
      {cashText}
      {shown.word}
    </span>
  );
  const interest = withoutResidue(s.interest) > 0 ? <span className="text-slate-400"> · of it {formatMoney(s.interest, a.currency)} estimated interest</span> : null;
  if (s.holdings === 0) {
    return (
      <span className="block text-xs">
        {cash}
        {interest}
      </span>
    );
  }
  const missing = [
    s.noValue > 0 ? `${s.noValue === 1 ? "1 investment has" : `${s.noValue} investments have`} no value today` : "",
    s.noRate > 0 ? `no exchange rate to ${base} for ${s.noRate === 1 ? "1 investment" : `${s.noRate} investments`}` : "",
  ]
    .filter(Boolean)
    .join("; ");
  return (
    <span className="block text-xs text-slate-500">
      <span className="mr-2 inline-block">Cash {cash}</span>
      <span className="mr-2 inline-block">
        Holdings{" "}
        <span className="text-slate-700">{s.holdingsBase === null ? `— (${missing})` : formatMoney(s.holdingsBase, base)}</span>
      </span>
      <span className="inline-block">
        Total{" "}
        <span className="font-medium text-slate-800">
          {s.totalBase === null ? (s.holdingsBase === null ? "—" : `— (no rate to ${base})`) : formatMoney(withoutResidue(s.totalBase), base)}
        </span>
      </span>
      {interest}
    </span>
  );
}

type FormState =
  | { kind: "person"; rec?: Person }
  | { kind: "account"; rec?: Account }
  | { kind: "correct"; rec: Account }
  | { kind: "lent"; rec: Account }
  | { kind: "category"; rec?: Category }
  | null;

export function Accounts() {
  const { state, store } = usePortfolio();
  // Accounts whose balance counts linked holdings' buys, sales and payouts (cash-link). Worked out
  // again on a new day too: a payout at maturity starts counting on its day.
  const today = todayIso();
  const moves = useMemo(
    () => movementCounts(cashMovements(state.holdings, state.holdingEvents, state.accounts, today)),
    [state.holdings, state.holdingEvents, state.accounts, today],
  );
  // Each account's balance, and for one with investments filed under it its cash, holdings and
  // total: hidden until the eye is tapped (like net worth on Home), and worked out only then, with
  // the same balance scan as net worth. Once shown they stay shown on later visits to this tab
  // until the page reloads (screen-memory), as the Home figures do.
  const [showBalances, setShowBalances] = useKeptState("accounts.showBalances", false);
  const summaries = useMemo(() => {
    if (!showBalances) return null;
    const today = todayIso();
    const scan = scanBalances(state, today);
    const held = state.holdings.filter((h) => !h.archived);
    return {
      base: scan.base,
      rows: accountSummaries({
        accounts: state.accounts,
        balances: scan.balances,
        interestByAccount: scan.interestByAccount,
        holdings: held,
        byHolding: scan.byHolding,
        holdingValues: holdingValuesToday(held, scan.byHolding, today),
        fx: scan.fx,
      }),
    };
  }, [showBalances, state]);
  const [form, setForm] = useState<FormState>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null); // what an unarchived account's wallet holdings wait for
  // Money lent to someone (B27), by their name. An archived one is listed too while it still has
  // a balance, which is known only once balances are shown.
  const lent = useMemo(
    () =>
      state.accounts
        .filter((a) => isLentAccount(a) && (!a.archived || Math.abs(summaries?.rows.get(a.id)?.cash ?? 0) > 0.005))
        .sort((a, b) => (a.lentTo ?? "").localeCompare(b.lentTo ?? "")),
    [state.accounts, summaries],
  );
  const lastRepaid = useMemo(() => lastRepayments(lent.map((a) => a.id), state.transactions), [lent, state.transactions]);
  const [del, setDel] = useState<{ kind: EntityKind; rec: Entity } | null>(null);
  const [merge, setMerge] = useState<Category | null>(null); // category to merge INTO another
  const [archiving, setArchiving] = useState<Account | null>(null); // its wallet holdings need an answer first
  const [owedOpen, setOwedOpen] = useState(false);
  const tooSoon = useTooSoon(false, form ?? del ?? merge ?? archiving ?? owedOpen); // "archive" can come up right under what closes a window

  const remove = (fn: Promise<void>): void => {
    setError(null);
    setNotice(null);
    fn.catch((e: unknown) => {
      // The row may be far below this screen's top: a save that failed is told in the notice above everything.
      if (isFailedWrite(e)) reportFailedWrite(e, "Nothing was changed");
      else setError(humanError(e));
    });
  };

  const setArchived = (kind: EntityKind, rec: Entity, archived: boolean): Promise<void> => {
    if (kind === "person") return store.setArchived("people", rec, archived);
    if (kind === "account") {
      // Bringing back an account must not make a second reader of a wallet another account reads.
      const key = walletKey((rec as Account).wallet);
      const twin = !archived && key ? readerOf(accountsWithWallet(state.accounts, key, rec.id), state.holdings, key) : undefined;
      if (twin) {
        return Promise.reject(
          new Error(`"${rec.name}" has the same wallet address as "${twin.name}". Remove the address from "${twin.name}" first, so the wallet isn't counted twice.`),
        );
      }
      const next = { ...(rec as Account), archived };
      // Archiving an account whose wallet holdings count: ask what happens to them first (BUG-21).
      if (archived && leftUnread(state, next).length > 0) {
        setArchiving(next);
        return Promise.resolve();
      }
      const back = archived ? [] : readAgainBy(next, state.accounts, state.holdings);
      return store.setArchived("accounts", rec, archived).then(() => (back.length > 0 ? setNotice(`${next.name} is back. ${comeBackText(back)}`) : undefined));
    }
    return store.setArchived("categories", rec, archived);
  };

  // Row that opens the editor on click; the action buttons stop propagation.
  const rowProps = (onEdit: () => void) => ({
    onClick: onEdit,
    className: "flex cursor-pointer items-center justify-between gap-2 py-2 hover:bg-slate-50",
  });

  // Per-row actions: archive/unarchive (reversible, no confirm, but an account whose wallet holdings
  // would no longer be read asks about them) + delete (opens a
  // dialog that hard-deletes only when nothing references it, else offers Archive).
  const actions = (kind: EntityKind, rec: Entity) => (
    <span className="flex shrink-0 items-center gap-3" onClick={(e) => e.stopPropagation()}>
      {rec.archived && <Badge>archived</Badge>}
      <button
        onClick={() => remove(setArchived(kind, rec, !rec.archived))}
        disabled={tooSoon}
        className="text-xs text-slate-500 hover:underline disabled:opacity-60"
      >
        {rec.archived ? "unarchive" : "archive"}
      </button>
      <button onClick={() => setDel({ kind, rec })} className="text-xs text-red-500 hover:underline">
        delete
      </button>
    </span>
  );
  const nameCls = (archived?: boolean): string => (archived ? "text-slate-400" : "text-slate-700");

  // Category rows also offer "merge" (fold this category into another, migrating its
  // transactions + subcategories) alongside the standard archive/delete.
  const categoryActions = (c: Category) => (
    <span className="flex shrink-0 items-center gap-3" onClick={(e) => e.stopPropagation()}>
      {c.archived && <Badge>archived</Badge>}
      <button onClick={() => setMerge(c)} className="text-xs text-slate-500 hover:underline">
        merge
      </button>
      <button
        onClick={() => remove(setArchived("category", c, !c.archived))}
        disabled={tooSoon}
        className="text-xs text-slate-500 hover:underline disabled:opacity-60"
      >
        {c.archived ? "unarchive" : "archive"}
      </button>
      <button onClick={() => setDel({ kind: "category", rec: c })} className="text-xs text-red-500 hover:underline">
        delete
      </button>
    </span>
  );

  return (
    <div className="space-y-6">
      {error && <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{error}</div>}
      {notice && (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 [overflow-wrap:anywhere]" role="status">
          {notice}
        </p>
      )}
      <Card>
        <div className="mb-3 flex items-center justify-between">
          <SectionTitle>Family members</SectionTitle>
          <Button variant="ghost" onClick={() => setForm({ kind: "person" })}>
            + Person
          </Button>
        </div>
        {state.people.length === 0 ? (
          <EmptyState>Add the people whose finances you track.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {[...state.people].sort(byName).map((p) => (
              <li key={p.id} {...rowProps(() => setForm({ kind: "person", rec: p }))}>
                <span className={nameCls(p.archived)}>{p.name}</span>
                {actions("person", p)}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <OwedQuestions onWindow={setOwedOpen} />

      <Card>
        <div className="mb-3 flex items-center justify-between gap-2">
          <span className="flex items-center">
            <SectionTitle>Accounts</SectionTitle>
          </span>
          <span className="flex items-center gap-1">
            {state.accounts.length > 0 && (
              <button
                type="button"
                onClick={() => setShowBalances((v) => !v)}
                aria-pressed={showBalances}
                className="flex min-h-11 items-center gap-1 rounded-lg px-2 text-xs font-medium text-slate-500 hover:bg-slate-50"
              >
                {showBalances ? <EyeOff size={18} /> : <Eye size={18} />}
                {showBalances ? "Hide balances" : "Show balances"}
              </button>
            )}
            <Button variant="ghost" onClick={() => setForm({ kind: "account" })}>
              + Account
            </Button>
          </span>
        </div>
        {summaries && (
          <p className="-mt-1 mb-2 flex items-center text-xs text-slate-500">
            Balances, as counted in net worth
            <InfoTip
              label="Balances"
              large
              text={`An account's balance is its opening balance, its entries (not those ticked "For reporting only"), the money its linked investments moved and, if it earns interest, the app's estimate of that interest up to today, in the account's own currency (and in ${summaries.base} when that differs, at today's rate). Entries dated after today count too, as in net worth. One marked "not in net worth" (money lent, kept as a record only) shows its balance here, but net worth leaves it out. A minus means overdrawn, or owed on a card or loan. A card or loan "in your favour" counts as money you have: you paid too much, or got a refund. If that isn't so, tap the account and check the amount you owed at the start. An account with investments filed under it that are still held (not sold out, settled or archived) also shows their value today in ${summaries.base}, and the total with its cash. A dash means a figure can't be worked out, with the reason.`}
            />
          </p>
        )}
        {state.accounts.length === 0 ? (
          <EmptyState>Add bank, cash, brokerage, or liability accounts.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {[...state.accounts].sort(byName).map((a) => (
              <li key={a.id} {...rowProps(() => setForm({ kind: "account", rec: a }))}>
                <span className={nameCls(a.archived)}>
                  {a.name}{" "}
                  <span className="text-xs text-slate-400">
                    {isLentAccount(a) ? `cash lent to ${a.lentTo?.trim()}${isRecordOnly(a) ? ", not in net worth" : ""}` : a.type} · {a.currency} · {ownerLabel(state, a.personId)}
                    {moves.get(a.id) ? ` · includes ${moves.get(a.id)} investment movement${moves.get(a.id) === 1 ? "" : "s"}` : ""}
                  </span>
                  {summaries && summaries.rows.get(a.id) && (
                    <BalanceLine account={a} summary={summaries.rows.get(a.id)!} base={summaries.base} />
                  )}
                </span>
                {actions("account", a)}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {lent.length > 0 && (
        <Card>
          <div className="mb-2 flex items-center">
            <SectionTitle>Owed to you</SectionTitle>
            <InfoTip
              label="Owed to you"
              large
              text={`Each cash account with a name under Lent to (Edit the account). Its balance is what that person still owes you: what you lent, less what they paid back. It counts in net worth, and the Dashboard's allocation shows it as owed to you rather than cash, unless the account is set to leave it out of net worth: then it is only listed here, marked "not in net worth". The retirement calculator leaves it out either way. Record lets you add more lent, a repayment, or forgive the rest. Lending and repayments are transfers with one of your accounts; with cash the app doesn't track, an entry on this account alone, kept out of income and spending. Forgiving the rest is recorded as spending, the one point where the money is lost. Last paid back is the latest transfer out of the account, or entry lowering it that is kept out of reports (a balance correction down counts too). An archived account is listed while it still has a balance, once balances are shown; archiving doesn't change what net worth counts.`}
            />
          </div>
          <ul className="divide-y divide-slate-100 text-sm">
            {lent.map((a) => {
              const last = lastRepaid.get(a.id) ?? "";
              const owed = summaries?.rows.get(a.id)?.cash;
              return (
                <li key={a.id} className="flex items-center justify-between gap-2 py-2">
                  <span className="min-w-0">
                    <span className="text-slate-700">{a.lentTo?.trim()}</span>
                    {a.archived && <span className="text-xs text-slate-400">{" (archived)"}</span>}
                    {owed !== undefined && " "}
                    {owed !== undefined && (
                      <span className="ml-1 text-xs font-medium text-slate-800">
                        {owed > 0.005 ? `owes ${formatMoney(owed, a.currency)}` : owed < -0.005 ? `paid back ${formatMoney(-owed, a.currency)} more than lent` : "nothing owed"}
                      </span>
                    )}
                    <span className="block text-xs text-slate-400">
                      {a.name}
                      {isRecordOnly(a) ? " · not in net worth" : ""} · {last ? `last paid back ${formatDate(last)}` : "nothing paid back yet"}
                    </span>
                  </span>
                  <Button variant="ghost" className="min-h-11 shrink-0" onClick={() => setForm({ kind: "lent", rec: a })}>
                    Record<span className="sr-only"> for {a.lentTo?.trim()}</span>
                  </Button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <Card>
        <div className="mb-3 flex items-center justify-between">
          <SectionTitle>Categories</SectionTitle>
          <Button variant="ghost" onClick={() => setForm({ kind: "category" })}>
            + Category
          </Button>
        </div>
        {state.categories.length === 0 ? (
          <EmptyState>Add categories to tag income &amp; expenses.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {state.categories
              // Top-level categories, plus any orphan (its parent was removed) so a
              // category can never silently disappear from management.
              .filter((c) => !c.parentId || !state.categories.some((p) => p.id === c.parentId))
              .sort(byName)
              .map((top) => {
                const kids = state.categories.filter((c) => c.parentId === top.id).sort(byName);
                return (
                  <li key={top.id}>
                    <div {...rowProps(() => setForm({ kind: "category", rec: top }))}>
                      <span className={nameCls(top.archived)}>{top.name}</span>
                      {categoryActions(top)}
                    </div>
                    {kids.length > 0 && (
                      <ul className="ml-3 border-l border-slate-100 pl-3">
                        {kids.map((kid) => (
                          <li key={kid.id} {...rowProps(() => setForm({ kind: "category", rec: kid }))}>
                            <span className={nameCls(kid.archived)}>
                              <span className="text-slate-300">↳ </span>
                              {kid.name}
                            </span>
                            {categoryActions(kid)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
          </ul>
        )}
      </Card>

      {form?.kind === "person" && <PersonForm initial={form.rec} onClose={() => setForm(null)} />}
      {form?.kind === "account" && (
        <AccountForm
          key={form.rec?.id ?? "new"}
          initial={form.rec}
          onClose={() => setForm(null)}
          onCorrect={(rec) => setForm({ kind: "correct", rec })}
        />
      )}
      {form?.kind === "correct" && <CorrectBalanceModal account={form.rec} onClose={() => setForm(null)} />}
      {form?.kind === "lent" && <LentDialog key={form.rec.id} account={form.rec} onClose={() => setForm(null)} />}
      {form?.kind === "category" && <CategoryForm initial={form.rec} onClose={() => setForm(null)} />}
      {merge && <MergeCategoryDialog source={merge} onClose={() => setMerge(null)} />}
      {del && <DeleteDialog kind={del.kind} rec={del.rec} onClose={() => setDel(null)} archive={() => setArchived(del.kind, del.rec, true)} />}
      {archiving && <ArchiveWalletDialog account={archiving} onClose={() => setArchiving(null)} />}
    </div>
  );
}

// Delete confirm that protects history: hard-delete only when nothing references
// the entity; otherwise explain what uses it and offer Archive (hide from menus,
// keep history) instead.
function DeleteDialog({
  kind,
  rec,
  onClose,
  archive,
}: {
  kind: EntityKind;
  rec: Entity;
  onClose: () => void;
  /** As the row's own archive button does it, asking first when that needs an answer. */
  archive: () => Promise<void>;
}) {
  const { state, store } = usePortfolio();
  const { saving, failed, save } = useSaving();
  const tooSoon = useTooSoon(); // Delete or Archive can come up right under the tap on "delete"
  const { total, summary } = referenceSummary(state, kind, rec.id);
  const account = kind === "account" ? state.accounts.find((a) => a.id === rec.id) : undefined;
  const { fx, base } = displayFx(state);
  const goes =
    account && total === 0
      ? accountGoes(account, state.accounts, todayIso(), accountNameIn(state), tryConvert({ amount: 1, currency: account.currency }, base, fx) !== null)
      : [];
  const autoPayStops = account?.autopay ? " Its auto-pay stops until you unarchive it." : "";
  // An account with recurring payments still to come can't be archived either: the store says no.
  const held = kind === "account" && !rec.archived ? archivingStops(state.recurring, rec.id, todayIso()) : undefined;
  const label = kind === "person" ? "family member" : kind;
  const hardDelete = (): Promise<void> => {
    if (kind === "person") return store.deletePerson(rec.id);
    if (kind === "account") return store.deleteAccount(rec.id);
    return store.deleteCategory(rec.id);
  };

  return (
    <Modal title={`Delete ${label}?`} onClose={onClose} leave={saving ? "busy" : undefined}>
      <div className="space-y-3 text-sm">
        <SaveError text={failed} />
        {total === 0 ? (
          <>
            <p className="text-slate-600">
              Permanently delete <b>{rec.name}</b>? {goes.length === 0 ? "Nothing uses it, so this is safe, but it" : `${goes.join(" ")} It`} can't be
              undone.
            </p>
            {goes.length > 0 && !rec.archived && (
              <p className="text-slate-500">
                Archive it instead to only hide it from the menus: its balance {account?.autopay ? "stays as it is" : "and what it pays stay as they are"}, and
                you can unarchive it anytime.{autoPayStops}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
                Cancel
              </Button>
              <Button variant="danger" className="min-h-11" onClick={() => save(hardDelete, onClose, "Not deleted")} disabled={saving || tooSoon}>
                Delete
              </Button>
              {goes.length > 0 && !rec.archived && (
                <Button className="min-h-11" onClick={() => save(archive, onClose, "Not archived")} disabled={saving || tooSoon}>
                  Archive
                </Button>
              )}
            </div>
          </>
        ) : !rec.archived ? (
          <>
            <p className="text-slate-600">
              <b>{rec.name}</b> is used by {summary}. Deleting it would orphan that history, so it's
              protected.
            </p>
            <p className="text-slate-500">
              Archive it instead — it's hidden from the menus when you add or edit entries, but your
              history and totals stay intact. You can unarchive it anytime.{autoPayStops}
            </p>
            {held && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 [overflow-wrap:anywhere]">{held} You find it in Transactions, under Recurring.</p>}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
                Cancel
              </Button>
              <Button className="min-h-11" onClick={() => save(archive, onClose, "Not archived")} disabled={saving || tooSoon || held !== undefined}>
                Archive
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-slate-600">
              <b>{rec.name}</b> is used by {summary} and is already archived (hidden from menus). To
              delete it, reassign or remove those entries first.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={onClose}>
                Close
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** The wallet holdings nothing would read any more once `next` is saved: the owner says first what
 *  happens to their money (BUG-21). */
const leftUnread = (state: PortfolioState, next: Account): UnreadHolding[] =>
  state.holdings.some((h) => h.onchain && !h.archived) ? unreadBy(next, state.accounts, state.holdings, eventsByHolding(state), loadPriceChecks().missing) : [];

/** Archiving an account whose wallet holdings count: which, how much, and what to do with them. The
 *  account and the answer are saved together. */
function ArchiveWalletDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const { state, store } = usePortfolio();
  // As they are when it opens: what is asked about must not change under the answer.
  const [unread] = useState(() => leftUnread(state, account));
  const [answer, setAnswer] = useState<UnreadAnswer | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = (): void => {
    setSaving(true);
    setErr(null);
    answerUnread(store, unread, answer!, account, { was: { ...account, archived: undefined }, only: true }).then(onClose, (e: unknown) => {
      setErr(`Nothing was saved: ${humanError(e)}`);
      setSaving(false);
    });
  };
  return (
    <Modal title={`Archive ${account.name}?`} onClose={onClose} leave={saving ? "busy" : undefined}>
      <div className="space-y-3 text-sm text-slate-600 [overflow-wrap:anywhere]">
        <p>
          The wallet of an archived account isn't read, so {unread.length === 1 ? "this wallet holding stops" : "these wallet holdings stop"} updating. Money in the account itself, and holdings that aren't from the wallet, keep counting as for any archived account.
        </p>
        <UnreadQuestion list={unread} title={`What should happen to ${unread.length === 1 ? "it" : "them"}?`} value={answer} onAnswer={setAnswer} />
        {err && <p className="text-red-600">{err}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button className="min-h-11" onClick={save} disabled={answer === null || saving}>
            {saving ? "Saving…" : "Archive"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function PersonForm({ initial, onClose }: { initial?: Person; onClose: () => void }) {
  const { store } = usePortfolio();
  const { saving, failed, save } = useSaving();
  const [id] = useState(() => initial?.id ?? newId()); // one while the form is open, so a second try adds nobody twice
  const [name, setName] = useState(initial?.name ?? "");
  return (
    <Modal title={initial ? "Edit person" : "Add person"} onClose={onClose} leave={saving ? "busy" : undefined}>
      <div className="space-y-3">
        <Field label="Name">
          <TextInput value={name} onChange={setName} placeholder="e.g. Priya" />
        </Field>
        <SaveError text={failed} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button className="min-h-11" disabled={!name.trim() || saving} onClick={() => save(() => store.savePerson({ ...initial, id, name: name.trim() }, initial), onClose)}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** The label of a card's or loan's opening amount, by which way it goes. */
const OPENING_LABEL: Record<OpeningSide, string> = {
  owe: "Amount you owe (optional)",
  favour: "Amount in your favour (optional)",
  unsaid: "Opening amount (optional)",
};
const OPENING_SIDES: Array<{ value: OpeningSide; label: string }> = [
  { value: "owe", label: "I owe this" },
  { value: "favour", label: "It's in my favour" },
];

/** What Save will store as a card's or loan's opening balance, in words. */
function OpeningLine({
  opening,
  currency,
  side,
  unreadable,
  mustPick,
}: {
  opening: number | undefined;
  currency: string;
  side: OpeningSide;
  unreadable: boolean;
  mustPick: boolean;
}) {
  if (unreadable) return null; // the field says so itself
  const n = opening ?? 0;
  const money = formatMoneyExact(Math.abs(n), currency);
  if (mustPick) return <p className="-mt-1 text-xs text-amber-700">Do you owe this {money}, or is it in your favour? Pick one to save.</p>;
  if (n > 0 && side === "unsaid") {
    return (
      <p className="-mt-1 text-xs text-amber-700">
        Saved as {money} in your favour, so the app counts it as money you have. If you owe it, tap I owe this.
      </p>
    );
  }
  return (
    <p className="-mt-1 text-xs text-slate-500">
      {n < 0
        ? `Saves as ${money} owed. It counts as a debt in net worth, and isn't recorded as an expense.`
        : n > 0
          ? `Saves as ${money} in your favour: they owe it to you. It counts as money you have in net worth, and isn't recorded as income.`
          : "Nothing owed before your first tracked entry. If you already owed something, type the amount."}
    </p>
  );
}

/** What a save changes when it turns a stored debt into money you have, or the other way round.
 *  `next` is the whole account as Save would store it. */
function SignTurns({ next }: { next: Account }) {
  const { state } = usePortfolio();
  const today = todayIso();
  // It adds up every entry, so it waits for a pause in the typing, the first time too, and shows
  // nothing meanwhile: the figures on hand are for another amount.
  const wanted = JSON.stringify(next);
  const settled = useSettled(wanted);
  const lines = useMemo(() => (settled === null ? [] : effectLines(openingEffect(state, JSON.parse(settled) as Account, today))), [state, settled, today]);
  return (
    <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800 [overflow-wrap:anywhere]">
      <p className="font-medium">What saving this changes</p>
      {settled !== wanted ? (
        <p className="mt-1">Working it out…</p>
      ) : (
        <ul className="mt-1 list-disc space-y-1 pl-4">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function AccountForm({
  initial,
  onClose,
  onCorrect,
  onSaved,
}: {
  initial?: Account;
  onClose: () => void;
  /** Told the account just saved, before `onClose`. */
  onSaved?: (account: Account) => void;
  /** Open "Correct the balance" for this (saved) account instead of the form. */
  onCorrect?: (account: Account) => void;
}) {
  const { state, store } = usePortfolio();
  const { saving, failed, save } = useSaving();
  const tooSoon = useTooSoon(true); // Save can come up right under the tap on the account
  const [id] = useState(() => initial?.id ?? newId()); // one while the form is open, so a second try adds no second account
  const [name, setName] = useState(initial?.name ?? "");
  const [type, setType] = useState<AccountType>(initial?.type ?? "bank");
  // A card or loan: the amount is typed as a size, and `side` says which way it goes (BUG-01).
  const isDebt = !isAssetAccount({ type });
  const [side, setSide] = useState<OpeningSide>(openingSide(initial));
  const [currency, setCurrency] = useState(initial?.currency ?? state.settings.displayCurrency);
  const [personId, setPersonId] = useState(initial?.personId ?? state.people[0]?.id ?? SHARED);
  const [lentTo, setLentTo] = useState(typeof initial?.lentTo === "string" ? initial.lentTo : "");
  const lentToKept = typeof initial?.lentTo === "string" && initial.lentTo.trim() !== "";
  // The name as Save would store it. The record-only tick is shown, and saved, only beside a name.
  const lentName = lentToSave(type, lentTo, lentToKept);
  const [recordOnly, setRecordOnly] = useState(initial?.lentRecordOnly === true);
  const leftOut = isRecordOnly({ type, lentTo: lentName, lentRecordOnly: recordOnly });
  const [openingBalance, setOpeningBalance] = useState(openingText(initial));
  const opening = openingToSave(openingBalance, isDebt ? side : undefined);
  const openingError = isDebt && openingUnreadable(openingBalance);
  const mustPick = isDebt && needsSide(side, opening, initial);
  const [openingTyped, setOpeningTyped] = useState(false);
  const changeType = (next: AccountType): void => {
    const toDebt = !isAssetAccount({ type: next });
    if (initial && toDebt !== isDebt) {
      const kept = openingAfterTypeChange(openingBalance, side, toDebt, openingTyped ? undefined : initial);
      setOpeningBalance(kept.text);
      setSide(kept.side);
    }
    setType(next);
  };
  const [openingDate, setOpeningDate] = useState(initial?.openingBalanceDate ?? "");
  const [earnsInterest, setEarnsInterest] = useState(!!initial?.interest);
  const terms = useInterestTerms(initial, currency, openingBalance);
  const [interestFreq, setInterestFreq] = useState<InterestFrequency>(
    initial?.interest?.frequency ?? "quarterly",
  );
  const [autopayOn, setAutopayOn] = useState(!!initial?.autopay);
  const [payFrom, setPayFrom] = useState(initial?.autopay?.fromAccountId ?? "");
  const [statementDay, setStatementDay] = useState(initial?.autopay ? String(initial.autopay.statementDay) : "");
  const [dueDay, setDueDay] = useState(initial?.autopay ? String(initial.autopay.dueDay) : "");
  const [dueNextMonth, setDueNextMonth] = useState(initial?.autopay?.dueNextMonth ?? false);
  // A backup edited by hand may hold anything here: only a string is an address.
  const [walletAddress, setWalletAddress] = useState(typeof initial?.wallet?.address === "string" ? initial.wallet.address : "");
  // A crypto account may name a wallet to read balances from: Solana, or an EVM address (read on
  // every supported EVM chain), told apart by its format. Only a well-formed PUBLIC address
  // saves: anything else (a typo, or worse a seed phrase or key pasted by mistake) blocks Save.
  const showWallet = type === "crypto" || Boolean(initial?.wallet);
  const walletTrim = walletAddress.trim();
  const walletChain = walletChainOf(walletTrim);
  const wallet = walletChain ? { chain: walletChain, address: walletChain === "evm" ? walletTrim.toLowerCase() : walletTrim } : undefined;
  const typedKey = walletKey(wallet);
  const savedKey = walletKey(initial?.wallet);
  // One account per wallet: two would count the same money twice. Putting a wallet another
  // account has on this one is refused, naming the account that reads it. A duplicate that
  // already exists (from a sync, say) doesn't block other edits: it says which one is read.
  const twins = typedKey ? accountsWithWallet(state.accounts, typedKey, initial?.id) : [];
  const otherReader = twins.length > 0 ? readerOf(twins, state.holdings, typedKey!) : undefined;
  const existingDuplicate = twins.length > 0 && typedKey === savedKey && !initial?.archived;
  const readHere = existingDuplicate && initial ? readerOf(state.accounts, state.holdings, typedKey!)?.id === initial.id : false;
  const walletError = !showWallet || walletTrim === ""
    ? undefined
    : !walletChain
      ? "That isn't a wallet address. Paste the wallet's public address: a Solana one (32 to 44 letters and digits) or an EVM one (0x then 40 characters). Never a seed phrase or private key."
      : otherReader && !existingDuplicate
        ? `The account "${otherReader.name}" already reads this wallet. One account per wallet, so nothing is counted twice.`
        : undefined;
  const duplicateNote = !existingDuplicate
    ? undefined
    : readHere
      ? `"${twins.map((a) => a.name).join('", "')}" ${twins.length === 1 ? "has" : "have"} this address too, but this account is the one read. Remove the address there.`
      : `"${otherReader?.name}" is the account that reads this wallet; this one isn't read. Remove the address here.`;
  const walletMoved = !!initial?.wallet && typedKey !== null && typedKey !== savedKey;
  const chainSwitched = walletMoved && walletChain !== initial?.wallet?.chain;
  const movedMoney = walletMoved && !chainSwitched ? walletMoney(state, initial!.id) : undefined;
  // Wallet holdings that nothing would read once this is saved (the address removed, or changed to
  // one of the other kind): Save waits for the owner's answer about them. One answer per question: a
  // choice made for an address typed before doesn't stand for the next one.
  const unread = useMemo(
    () => (initial && walletError === undefined && walletTrim !== (initial.wallet?.address ?? "").trim() ? leftUnread(state, { ...initial, wallet }) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `wallet` is made anew on each render, from walletTrim
    [state, initial, walletTrim, walletError],
  );
  const readAgain = initial && walletError === undefined ? readAgainBy({ ...initial, wallet }, state.accounts, state.holdings) : [];
  const unreadKey = unread.map((u) => `${u.holding.id}:${u.why}:${u.twins.map((t) => t.holding.id).join()}`).join("|");
  const [unreadPick, setUnreadPick] = useState<{ key: string; answer: UnreadAnswer } | null>(null);
  const unreadAnswer = unreadPick?.key === unreadKey ? unreadPick.answer : null;
  // Transactions/holdings post amounts in the account's currency (we don't store a
  // bank-converted amount). Changing the currency of an account that already has
  // history would silently REINTERPRET every past amount in the new currency and
  // corrupt balances & net worth — so lock it once there's history (same guard
  // shape as deleteAccount). Make a new account for another currency instead.
  const hasHistory = initial ? currencyInUse(state, initial) : false;
  // Interest auto-accrual is for a SAVINGS (bank) account, or a brokerage account's cash:
  // a fluctuating balance earning daily interest. A fixed deposit is modelled as a HOLDING instead
  // (Holding.fd: locked principal, maturity, counts in the portfolio return), so
  // there's ONE FD path and no double-count. Other account types don't earn
  // account-level interest — EXCEPT we keep the section visible for an account that
  // already HAS interest (e.g. a legacy FD-type account from before this rule), so
  // editing it (say, a rename) doesn't silently strip its config; the user can see
  // it and turn it off to migrate.
  // A brokerage account can earn interest on its cash too (handoff item 7).
  const showInterest = type === "bank" || type === "brokerage" || Boolean(initial?.interest);
  // Statement auto-pay is a credit-card-only, opt-in convenience. The payer must be
  // a same-currency asset account (reuse the holding-account picker: it already
  // excludes credit cards / liabilities).
  const showAutopay = type === "creditcard";
  const payerOptions = holdingAccountOptions(state, payFrom).filter(
    (o) => state.accounts.find((a) => a.id === o.value)?.currency === currency,
  );
  // The payer must be a CURRENT, same-currency option — not just any non-empty id.
  // Otherwise changing the card's currency (or a since-deleted payer) could leave a
  // stranded `fromAccountId` that saves "enabled" but silently never pays.
  const payerValid = payerOptions.some((o) => o.value === payFrom);
  const dayOk = (text: string): boolean => {
    const n = readNumber(text);
    return n !== null && n >= 1 && n <= 31;
  };
  const autopayReady = payerValid && dayOk(statementDay) && dayOk(dueDay);
  /** The account as Save stores it. "What saving this changes" is worked out from the same record,
   *  so it counts every other edit in the form too (the date, the currency, auto-pay). */
  const toSave = (): Account => {
    // The interest terms decide the rate saved in `interest` (for older copies) and
    // the dated history that goes with it.
    const composed = showInterest && earnsInterest ? terms.compose() : undefined;
    // All the fiddly form→record mapping (number parsing, drop-stray-date, `since`
    // preservation) lives in this pure, unit-tested helper.
    const extras = composeAccountExtras({
      type,
      openingBalance,
      openingSide: side,
      openingDate,
      interestEnabled: composed !== undefined,
      interestRate: composed?.rate ?? "",
      interestFreq,
      autopayEnabled: showAutopay && autopayOn && autopayReady,
      fromAccountId: payFrom,
      statementDay,
      dueDay,
      dueNextMonth,
      existingSince: initial?.autopay?.since,
      today: todayIso(),
    });
    return {
      ...initial,
      id,
      name: name.trim(),
      type,
      currency,
      personId,
      ...extras,
      // Switching interest off keeps the history: switching it back on resumes it.
      interestHistory: composed ? composed.history : initial?.interestHistory,
      wallet: showWallet && wallet ? wallet : undefined,
      // On a cash account, or kept as it was where the field was shown for an existing
      // name; a name typed on a cash account and the type then changed is dropped.
      lentTo: lentName,
      lentRecordOnly: recordOnlyToSave(lentName, recordOnly),
    };
  };
  const interestReady = terms.kind === "tiers" || (readNumber(terms.rateText) ?? 0) > 0;
  const interestError = showInterest && earnsInterest ? terms.error : undefined;
  return (
    <Modal title={initial ? "Edit account" : "Add account"} onClose={onClose} leave={saving ? "busy" : undefined} ownNote>
      <div className="space-y-3">
        <Field label="Name">
          <TextInput value={name} onChange={setName} placeholder="e.g. HDFC Savings" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Type">
            <Select
              value={type}
              onChange={(v) => changeType(v as AccountType)}
              options={ACCOUNT_TYPES.map((t) => ({ value: t, label: ACCOUNT_TYPE_LABELS[t] }))}
            />
          </Field>
          <Field label="Currency">
            <Select
              value={currency}
              onChange={setCurrency}
              disabled={hasHistory}
              options={CURRENCY_CHOICES.map((c) => ({ value: c, label: c }))}
            />
            {hasHistory && (
              <p className="mt-1 text-xs text-slate-400">
                Locked: this account has transactions, holdings or recurring payments in {initial?.currency}, or a
                holding's money moves through it. Changing it would mis-state their amounts. Create a new account for another currency.
              </p>
            )}
          </Field>
        </div>
        <Field label="Owner">
          <Select value={personId} onChange={setPersonId} options={personOptions(state, true, personId)} />
        </Field>
        {/* Shown for a cash account, and for any account that already has a name (an older copy
            may have changed its type), so an edit here never drops the name unseen. */}
        {(type === "cash" || lentToKept) && (
          <Field
            label="Lent to (optional)"
            hint={type === "cash" ? undefined : "Only a cash account counts as money lent: change the type to cash, or clear the name."}
            info="For money you lent to someone: put their name here, and this account's balance is what they still owe you. It still counts in net worth (unless you tick Leave out of net worth, shown once there is a name), and the Dashboard's allocation shows it as owed to you rather than cash; the retirement calculator leaves it out. It is listed under Owed to you, where you record more lent, a repayment, or forgiving the rest. If they already owed you money, put what they owe today in the opening balance, dated today, and record only repayments after that. Leave empty for a plain cash account."
          >
            <TextInput value={lentTo} onChange={setLentTo} placeholder="e.g. Ravi" ariaLabel="Lent to" />
          </Field>
        )}
        {lentName !== undefined && (
          <Field
            label="Record only"
            info={`Tick it to only keep a record of what ${lentName} owes you. The balance stays on this account and under Owed to you, but net worth, the Dashboard's allocation and account list, and the total return leave it out. Money you lend from one of your accounts then lowers net worth as it leaves (it isn't recorded as spending), and a repayment into one raises it. Cash the app doesn't track, and forgiving what is left, don't change net worth; forgiving is still recorded as spending. You can tick or untick it at any time: nothing recorded changes, only whether net worth counts this account. A device with an older version of the app ignores this and counts it.`}
          >
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" className="h-4 w-4" checked={recordOnly} onChange={(e) => setRecordOnly(e.target.checked)} />
              Leave out of net worth
            </label>
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field
            label={isDebt ? OPENING_LABEL[side] : "Opening balance (optional)"}
            info={
              isDebt
                ? "What you owed on this card or loan before the first entry you record here. Type it as a plain number: no minus is needed. The app keeps it as a debt and takes it off net worth. What you buy with the card, and interest the loan charges, add to it as expenses on this account; a payment is a transfer from your bank account to this one. Choose \"It's in my favour\" only if they owed you: you had paid too much, or got a refund."
                : undefined
            }
          >
            <NumberInput
              currency={currency}
              value={openingBalance}
              onChange={(v) => {
                setOpeningTyped(true);
                setOpeningBalance(v);
              }}
              placeholder="e.g. 50000"
            />
          </Field>
          <Field label="As of (optional)">
            <TextInput value={openingDate} onChange={setOpeningDate} type="date" />
          </Field>
        </div>
        {isDebt ? (
          <>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Do you owe it?">
              {OPENING_SIDES.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  aria-pressed={side === o.value}
                  onClick={() => setSide(o.value)}
                  className={`min-h-11 rounded-lg border px-2 text-sm ${
                    side === o.value ? "border-blue-600 bg-blue-50 font-medium text-blue-700" : "border-slate-200 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <OpeningLine opening={opening} currency={currency} side={side} unreadable={openingError} mustPick={mustPick} />
          </>
        ) : (
          <p className="-mt-1 text-xs text-slate-400">
            {leftOut
              ? "Already owed to you before your first tracked entry. It counts toward the balance, but not net worth, and isn't recorded as income."
              : opening !== undefined && opening < 0
                ? `Saves as ${formatMoneyExact(-opening, currency)} overdrawn: the account starts below zero. If it had money in it, take the minus off.`
                : "Money already in the account before your first tracked entry. It counts toward the balance and net worth, but isn't recorded as income."}
          </p>
        )}
        {initial && !mustPick && interestError === undefined && signTurns(initial.openingBalance, opening) && <SignTurns next={toSave()} />}
        {initial && onCorrect && isAssetAccount(initial) && (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-500">
            <span className="min-w-0 flex-1">
              Balance different from the bank's? Record the difference as one correction entry, rather than changing the opening
              balance (that would also change the interest estimate back to its date).
            </span>
            <Button variant="ghost" className="min-h-11" onClick={() => onCorrect(initial)}>
              Correct the balance
            </Button>
          </div>
        )}

        {showWallet && (
          <div>
            <Field
              label="Wallet address (optional)"
              error={walletError}
              hint={
                walletChain === "evm"
                  ? `An EVM address, read on ${EVM_CHAINS_TEXT}: ETH and common tokens on each, and Aave positions. Each one found becomes a holding in this account. The address is sent to public services (blockchain nodes, a price service) to look it up; no key or seed phrase is ever needed.`
                  : walletChain === "solana"
                    ? "A Solana address: SOL and common tokens, Jupiter Lend and Kamino positions are looked up. Each one found becomes a holding in this account. The address is sent to those public services to look it up; no key or seed phrase is ever needed."
                    : `The public address you'd share to receive crypto: a Solana address, or an EVM address (0x...) for ${EVM_CHAINS_TEXT}. On Refresh prices (Investments) the app looks up what it holds, and each token or lending position found becomes a holding in this account. No key or seed phrase is ever needed.`
              }
            >
              <TextInput value={walletAddress} onChange={setWalletAddress} placeholder="Public address" ariaLabel="Wallet address" />
            </Field>
            {duplicateNote && !walletError && (
              <p className="mt-1 text-xs text-amber-700" role="note">
                {duplicateNote}
              </p>
            )}
            {walletMoved && !walletError && (
              <p className="mt-1 text-xs text-amber-700" role="note">
                {chainSwitched
                  ? "This is a different kind of address, so the wallet holdings from the old one can't be read by it. To keep both, give the new address its own account."
                  : `Changing the address moves this account's wallet holdings${movedMoney ? ` (${movedMoney})` : ""} to the new wallet: the next Refresh prices puts in what the new wallet holds. One it holds none of goes to 0, and one it doesn't list is asked about. To keep both wallets, give the new one its own account.`}
              </p>
            )}
            {readAgain.length > 0 && (
              <p className="mt-1 text-xs text-amber-700" role="note">
                {comeBackText(readAgain)}
              </p>
            )}
            {unread.length > 0 && (
              <div className="mt-2">
                <UnreadQuestion
                  list={unread}
                  title="Saving this leaves wallet holdings that nothing reads. What should happen to them?"
                  value={unreadAnswer}
                  onAnswer={(a) => setUnreadPick({ key: unreadKey, answer: a })}
                />
              </div>
            )}
          </div>
        )}

        {showInterest && (
          <div className="rounded-lg bg-slate-50 p-3">
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={earnsInterest}
                onChange={(e) => setEarnsInterest(e.target.checked)}
              />
              Earns interest — auto-accrue it on the balance
            </label>
            {earnsInterest && (
              <>
                {terms.view}
                <div className="mt-2">
                  <Field
                    label="Credited"
                    info={`How often the interest joins the balance and starts earning interest itself. The months are counted from the "As of" date of the opening balance or, if that is empty, from the first day an entry or a linked investment changed the balance. The credit falls on that day of the month. Example: from the 31st, credited monthly, it falls on the 31st, or on the last day of a shorter month.`}
                  >
                    <Select
                      value={interestFreq}
                      onChange={(v) => setInterestFreq(v as InterestFrequency)}
                      options={INTEREST_FREQUENCY_OPTIONS}
                    />
                  </Field>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  Interest is computed on your daily balance up to today and added to this account — it's
                  an estimate (banks round / deduct TDS). For exact figures, leave this off and record
                  interest credits as income instead.
                </p>
                {!interestReady && (
                  <p className="mt-1 text-xs text-amber-700">
                    Enter a rate above 0% — otherwise this saves with no interest.
                  </p>
                )}
              </>
            )}
          </div>
        )}

        {showAutopay && (
          <div className="rounded-lg bg-slate-50 p-3">
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={autopayOn} onChange={(e) => setAutopayOn(e.target.checked)} />
              Auto-pay the statement from another account
            </label>
            {autopayOn && (
              <>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <Field label="Pay from">
                    <Select
                      value={payFrom}
                      onChange={setPayFrom}
                      options={[{ value: "", label: "— select account —" }, ...payerOptions]}
                    />
                  </Field>
                  <Field label="Statement day">
                    <NumberInput value={statementDay} onChange={setStatementDay} placeholder="e.g. 10" />
                  </Field>
                  <Field label="Due day">
                    <NumberInput value={dueDay} onChange={setDueDay} placeholder="e.g. 5" />
                  </Field>
                  {/* A plain caption + standalone checkbox label — NOT wrapped in
                      Field, which renders its own <label> (nested labels are invalid). */}
                  <div>
                    <span className="mb-1 block text-xs font-medium text-slate-500">Due month</span>
                    <label className="flex items-center gap-2 py-1.5 text-sm text-slate-700">
                      <input
                        type="checkbox"
                        checked={dueNextMonth}
                        onChange={(e) => setDueNextMonth(e.target.checked)}
                      />
                      Next month
                    </label>
                  </div>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  On each due date, a transfer pays the statement balance (as of the statement day) from
                  the chosen account — so your cash keeps earning interest until then. Tick "Next month"
                  when the due date falls the month after the statement closes (e.g. statement 10th, pay
                  15th next month). These payments are managed automatically. A payment once made stays
                  as it is: a change here (another account, other days, auto-pay off, the card archived)
                  applies only to statements not paid yet. A payment's amount still follows its statement
                  if you add or remove a charge from before it, and an older statement that had nothing to
                  pay gets a payment on its own due date, unless an entry looks like that payment
                  or it would change what was paid in all. An import that brings such a statement shows the balances
                  first, and asks if an entry was its payment. A payment that an imported file of the paying account
                  has too keeps the file's amount, and stays. To move a payment made from the wrong account, pay
                  that statement by hand from the right one, dated on or before its closing date: the
                  automatic payment then owes nothing and goes.
                </p>
                {payerOptions.length === 0 ? (
                  <p className="mt-1 text-xs text-amber-700">
                    Add a {currency} bank or cash account to pay from — auto-pay needs a same-currency payer.
                  </p>
                ) : (
                  !autopayReady && (
                    <p className="mt-1 text-xs text-amber-700">
                      Pick a payer and enter statement/due days (1–31) — otherwise this saves with auto-pay off.
                    </p>
                  )
                )}
              </>
            )}
          </div>
        )}

        <SaveError text={failed} />
        <FormButtons>
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            className="min-h-11"
            disabled={saving || tooSoon || !name.trim() || walletError !== undefined || interestError !== undefined || openingError || mustPick || (unread.length > 0 && unreadAnswer === null)}
            onClick={() => {
              const account = toSave();
              // The answer goes in with the account, for exactly the holdings that were shown.
              save(
                () => (unread.length > 0 ? answerUnread(store, unread, unreadAnswer!, account, initial && { was: initial }) : store.saveAccount(account, initial)),
                () => {
                  onSaved?.(account);
                  onClose();
                },
              );
            }}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </FormButtons>
      </div>
    </Modal>
  );
}

function CategoryForm({ initial, onClose }: { initial?: Category; onClose: () => void }) {
  const { state, store } = usePortfolio();
  const { saving, failed, save: write } = useSaving();
  const [id] = useState(() => initial?.id ?? newId()); // one while the form is open, so a second try adds no second category
  const [name, setName] = useState(initial?.name ?? "");
  const [parentId, setParentId] = useState(initial?.parentId ?? ""); // "" = top-level

  // A category that already HAS subcategories must stay top-level (two levels only),
  // so editing it can't move it under a parent.
  const hasChildren = initial ? state.categories.some((c) => c.parentId === initial.id) : false;
  // Eligible parents: any top-level category, never itself. Hide archived parents but
  // keep the currently-selected one visible.
  const parents = state.categories
    .filter((c) => !c.parentId && c.id !== initial?.id && (!c.archived || c.id === parentId))
    .sort(byName);

  const save = (): void => {
    if (!name.trim()) return;
    write(
      () =>
        store.saveCategory(
          {
            id,
            name: name.trim(),
            parentId: parentId || undefined,
            archived: initial?.archived, // preserve archived state across an edit
          },
          initial,
        ),
      onClose,
    );
  };

  return (
    <Modal title={initial ? "Edit category" : "Add category"} onClose={onClose} leave={saving ? "busy" : undefined}>
      <div className="space-y-3">
        <Field label="Name">
          <TextInput value={name} onChange={setName} placeholder="e.g. Groceries" />
        </Field>
        {hasChildren ? (
          <p className="text-xs text-slate-400">Has subcategories — stays top-level.</p>
        ) : (
          <Field label="Parent (optional)">
            <Select
              value={parentId}
              onChange={setParentId}
              options={[
                { value: "", label: "— top-level —" },
                ...parents.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          </Field>
        )}
        <SaveError text={failed} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button className="min-h-11" disabled={!name.trim() || saving} onClick={save}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// Fold one category into another, migrating its transactions + subcategories, then
// deleting it. The heavy lifting (re-point txns, re-parent children, delete) is one
// atomic store commit; this just picks the target and shows what will move.
function MergeCategoryDialog({ source, onClose }: { source: Category; onClose: () => void }) {
  const { state, store } = usePortfolio();
  const [targetId, setTargetId] = useState("");
  const { saving: busy, failed: err, save } = useSaving();

  const childCount = state.categories.filter((c) => c.parentId === source.id).length;
  const txnCount = state.transactions.filter((t) => t.categoryId === source.id).length;
  // Eligible targets: any OTHER live category, never the source's own subcategory (would
  // cycle). If the source has subcategories they re-parent under the target, so the
  // target must itself be top-level (keeps the two-level limit).
  const targets = state.categories.filter(
    (c) => c.id !== source.id && c.parentId !== source.id && !c.archived && (childCount === 0 || !c.parentId),
  );
  const label = (c: Category): string => {
    const parent = c.parentId ? state.categories.find((p) => p.id === c.parentId) : undefined;
    return parent ? `${parent.name} › ${c.name}` : c.name;
  };

  return (
    <Modal title={`Merge “${source.name}”`} onClose={onClose} leave={busy ? "busy" : undefined}>
      <div className="space-y-3 text-sm">
        <SaveError text={err} />
        {targets.length === 0 ? (
          <p className="text-slate-600">No eligible category to merge into.</p>
        ) : (
          <>
            <Field label="Merge into">
              <Select
                value={targetId}
                onChange={setTargetId}
                options={[
                  { value: "", label: "Select a category…" },
                  ...targets.sort(byName).map((t) => ({ value: t.id, label: label(t) })),
                ]}
              />
            </Field>
            <p className="text-slate-500">
              {txnCount} transaction{txnCount === 1 ? "" : "s"} will move to the target
              {childCount > 0
                ? `, ${childCount} subcategor${childCount === 1 ? "y" : "ies"} will re-parent`
                : ""}
              , then “{source.name}” is deleted. This can’t be undone.
            </p>
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="danger"
            className="min-h-11"
            disabled={busy || !targetId || targets.length === 0}
            onClick={() => save(() => store.mergeCategories(source.id, targetId), onClose, "Not merged")}
          >
            Merge
          </Button>
        </div>
      </div>
    </Modal>
  );
}
