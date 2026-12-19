// Tests for the screens' kept settings (src/features/portfolio/ui/screen-memory.ts): a value set
// on one visit to a tab is what the next visit starts from, until the page reloads, and a kept
// filter that names something since deleted drops out instead of hiding everything.

import { act, createElement, type Dispatch, type SetStateAction } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { forgetKept, HOLDINGS_LIST_KEYS, keepValue, keptValue, useKeptState } from "../src/features/portfolio/ui/screen-memory";
import { ledgerFilter } from "../src/features/portfolio/domain/transactions";
import { effectiveHoldingFilter } from "../src/features/portfolio/domain/holding-filter";
import { done, eq, ok, section } from "./_harness";

section("[screen-memory] nothing kept: the screen's own default");
{
  forgetKept();
  eq(keptValue("t.year", "2026"), "2026", "a plain default is used");
  let calls = 0;
  const lazy = (): string => {
    calls++;
    return "2025";
  };
  eq(keptValue("t.lazy", lazy), "2025", "a lazy default is called");
  eq(calls, 1, "and called once");
}

section("[screen-memory] a kept value wins over the default, per key");
{
  forgetKept();
  keepValue("t.year", "2024");
  let calls = 0;
  const lazy = (): string => {
    calls++;
    return "2026";
  };
  eq(keptValue("t.year", lazy), "2024", "the kept year, not today's");
  eq(calls, 0, "the default is never worked out when something is kept");
  eq(keptValue("t.other", "x"), "x", "another key is untouched");
  const open = new Set(["networth"]);
  keepValue("t.open", open);
  ok(keptValue("t.open", () => new Set<string>()) === open, "the same object comes back (a Set of open sections)");
  keepValue("t.flag", false);
  eq(keptValue("t.flag", true), false, "a kept false is kept, not taken for 'nothing kept'");
  keepValue("t.text", "");
  eq(keptValue("t.text", "default"), "", "a kept empty string is kept too");
}

section("[screen-memory] a reload forgets everything");
{
  keepValue("t.year", "2024");
  forgetKept();
  eq(keptValue("t.year", "2026"), "2026", "back to the default");
}

section("[screen-memory] forgetting chosen settings leaves the rest");
{
  forgetKept();
  keepValue(HOLDINGS_LIST_KEYS.search, "fund");
  keepValue(HOLDINGS_LIST_KEYS.filter, { owners: { except: false, values: ["p1"] } });
  keepValue(HOLDINGS_LIST_KEYS.status, "closed");
  keepValue("investments.sort", "name");
  forgetKept(Object.values(HOLDINGS_LIST_KEYS));
  eq(keptValue(HOLDINGS_LIST_KEYS.search, ""), "", "search back to empty");
  eq(JSON.stringify(keptValue(HOLDINGS_LIST_KEYS.filter, {})), "{}", "filters back to none");
  eq(keptValue(HOLDINGS_LIST_KEYS.status, "active"), "active", "back to Active");
  eq(keptValue("investments.sort", "value-desc"), "name", "the sort is still kept");
}

section("[screen-memory] the hook starts from the kept value");
{
  forgetKept();
  const Probe = ({ k, d }: { k: string; d: string }) => {
    const [v] = useKeptState(k, d);
    return createElement("span", null, v);
  };
  eq(renderToString(createElement(Probe, { k: "t.sort", d: "newest" })), "<span>newest</span>", "first visit: the default");
  keepValue("t.sort", "oldest");
  eq(renderToString(createElement(Probe, { k: "t.sort", d: "newest" })), "<span>oldest</span>", "next visit: what was kept");
}

section("[screen-memory] the hook keeps what the screen set, for its next visit");
{
  // The app's screens, mounted for real: effects run, as in the browser. React only needs a few
  // browser names for a tree that draws nothing (the components return null), so a bare
  // stand-in for the page is enough and no DOM library is needed.
  const noop = (): void => undefined;
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, window: { HTMLIFrameElement: class {} } });
  const page = { nodeType: 9, addEventListener: noop, removeEventListener: noop };
  const holder = () => ({ nodeType: 1, nodeName: "DIV", tagName: "DIV", ownerDocument: page, addEventListener: noop, removeEventListener: noop, textContent: "" }) as unknown as Element;

  forgetKept();
  let setN: Dispatch<SetStateAction<number>> = noop;
  let shown = 0;
  let lazyCalls = 0;
  const Screen = (): null => {
    const [n, set] = useKeptState("t.count", () => {
      lazyCalls++;
      return 1;
    });
    setN = set;
    shown = n;
    return null;
  };
  const first = createRoot(holder());
  await act(async () => first.render(createElement(Screen)));
  eq(shown, 1, "first visit: the default");
  eq(keptValue("t.count", -1), 1, "the default it showed is kept");
  await act(async () => setN(5));
  eq(keptValue("t.count", -1), 5, "a plain change is kept");
  await act(async () => setN((n) => n + 2));
  eq(keptValue("t.count", -1), 7, "a change worked out from the last value is kept");
  await act(async () => first.unmount());
  eq(keptValue("t.count", -1), 7, "leaving the tab keeps it");

  lazyCalls = 0;
  const again = createRoot(holder());
  await act(async () => again.render(createElement(Screen)));
  eq(shown, 7, "next visit starts from what was set");
  eq(lazyCalls, 0, "and never works out the default");
  await act(async () => again.unmount());

  forgetKept();
  const afterReload = createRoot(holder());
  await act(async () => afterReload.render(createElement(Screen)));
  eq(shown, 1, "after a reload: the default again");
  await act(async () => afterReload.unmount());
}

section("[screen-memory] a kept ledger filter naming a deleted account drops out");
{
  const ctx = { currencies: ["INR"], people: ["p1", "p2"], accounts: ["a1", "a2"], categories: ["c1"] };
  const only = (values: string[]) => ({ except: false, values });
  const sel = (accounts: { except: boolean; values: string[] }) => ({ filter: { accounts }, year: "", month: "", rangeFrom: "", rangeTo: "" });
  eq(ledgerFilter(sel(only(["gone"])), ctx).accounts, undefined, "only a deleted account: no account filter, not an empty list");
  eq(ledgerFilter(sel({ except: true, values: ["gone"] }), ctx).accounts, undefined, "all except a deleted account: no account filter");
  eq(JSON.stringify(ledgerFilter(sel(only(["a1", "gone"])), ctx).accounts), JSON.stringify(only(["a1"])), "one kept, one deleted: the kept one stays");
}

section("[screen-memory] a kept holdings filter naming a deleted account drops out");
{
  const ctx = { classes: ["equity"], accounts: ["a1", "a2"], people: ["p1", "p2"], currencies: ["INR"] };
  eq(effectiveHoldingFilter({ accounts: { except: false, values: ["gone"] } }, ctx).accounts, undefined, "only a deleted account: no account filter");
  eq(effectiveHoldingFilter({ owners: { except: false, values: ["gone"] } }, ctx).owners, undefined, "only a deleted person: no owner filter");
}

done();
