// Tests for dated interest rates (handoff item 12) and tiered interest (item 11). Expected
// figures are worked out by hand in the comments, never taken from the code's output. Run
// with tsx (see package.json).

import {
  bandsError,
  bandsSaveRate,
  changeDateError,
  interestSchedule,
  nextInterestHistory,
  olderCopyChangedRate,
  parseBands,
  settingOn,
  storedSchedule,
} from "../src/features/portfolio/domain/interest-terms";
import { accountBalances } from "../src/features/portfolio/domain/networth";
import type { Account, InterestBand, InterestPeriod, Transaction } from "../src/features/portfolio/model/types";
import { composeAccountExtras } from "../src/features/portfolio/ui/helpers";
import { accruedInterest, annualInterest, effectiveRatePct } from "../src/lib/money/interest";
import { buildImportPreview, type PortfolioSnapshot } from "../src/utils/portfolioImport";
import { done, eq, near, ok, section } from "./_harness";

// 1L at 3%, 1L to 25L at 5%, above 25L at 3% (the handoff's example).
const BANDS: InterestBand[] = [
  { upTo: 100_000, ratePct: 3 },
  { upTo: 2_500_000, ratePct: 5 },
  { ratePct: 3 },
];

const acct = (extra: Partial<Account> = {}): Account => ({
  id: "a1",
  name: "Savings",
  type: "bank",
  currency: "INR",
  personId: "p1",
  openingBalance: 100_000,
  openingBalanceDate: "2025-01-01",
  interest: { ratePct: 4, frequency: "annually" },
  ...extra,
});
const balanceOf = (a: Account, asOf: string, txns: Transaction[] = []): number =>
  accountBalances([a], txns, undefined, asOf).get(a.id) ?? NaN;

section("[item 12] A rate cut applies from its date; earlier months keep the old rate");
{
  // 1L from 2025-01-01, credited yearly, 4% until 2025-07-01 then 3%, to 2026-01-01.
  // Jan 1 to Jul 1 2025 = 31+28+31+30+31+30 = 181 days; Jul 1 to Jan 1 = 184 days.
  // 1L x 4% x 181/365 = 1,983.5616 and 1L x 3% x 184/365 = 1,512.3288, total 3,495.8904.
  const sched: InterestPeriod[] = [
    { from: "", ratePct: 4 },
    { from: "2025-07-01", ratePct: 3 },
  ];
  near(accruedInterest(100_000, "2025-01-01", [], sched, "annually", "2026-01-01"), 3_495.8904, 1e-4, "4% for 181 days, then 3% for 184");
  // Before: one rate on all dates, 1L x 3% x 365/365 = 3,000.
  near(accruedInterest(100_000, "2025-01-01", [], 3, "annually", "2026-01-01"), 3_000, 1e-9, "a plain rate still applies to all dates");

  const a = acct({ interest: { ratePct: 3, frequency: "annually" }, interestHistory: sched });
  near(balanceOf(a, "2026-01-01"), 103_495.8904, 1e-4, "the account balance carries the dated interest");

  // The credit dates don't move: quarterly from 2025-01-01, change to 3% on 2025-02-15.
  // Jan 1 to Feb 15 = 45 days at 4%, Feb 15 to Apr 1 = 14 + 31 = 45 days at 3%:
  // 1L x (4% + 3%) x 45/365 = 863.0137, credited on Apr 1. Then Apr 1 to Jul 1 = 91 days at
  // 3% on 1,00,863.0137.
  const q: InterestPeriod[] = [
    { from: "", ratePct: 4 },
    { from: "2025-02-15", ratePct: 3 },
  ];
  const firstQuarter = (100_000 * 0.07 * 45) / 365;
  near(accruedInterest(100_000, "2025-01-01", [], q, "quarterly", "2025-04-01"), firstQuarter, 1e-9, "first quarter split at the change");
  near(
    accruedInterest(100_000, "2025-01-01", [], q, "quarterly", "2025-07-01"),
    firstQuarter + ((100_000 + firstQuarter) * 0.03 * 91) / 365,
    1e-9,
    "the quarter's interest is still credited on Apr 1 and earns from then",
  );

  // A first entry with a date still covers the days before it.
  near(
    accruedInterest(100_000, "2025-01-01", [], [{ from: "2025-06-01", ratePct: 4 }], "annually", "2026-01-01"),
    4_000,
    1e-9,
    "the first setting covers everything before its date",
  );
  eq(settingOn(sched, "2025-06-30").ratePct, 4, "the rate in force the day before the change");
  eq(settingOn(sched, "2025-07-01").ratePct, 3, "the new rate on its own date");
}

section("[item 11] Tiered bands: each part at its own rate, or one rate on the whole");
{
  // 30L: 1L x 3% + 24L x 5% + 5L x 3% = 3,000 + 1,20,000 + 15,000 = 1,38,000 (4.6%).
  near(annualInterest(3_000_000, { from: "", ratePct: 0, bands: BANDS }), 138_000, 1e-6, "30L, each part: 1,38,000");
  near(effectiveRatePct(3_000_000, { from: "", ratePct: 0, bands: BANDS }), 4.6, 1e-9, "30L, each part: 4.6%");
  // Whole balance: 30L is in the top band, 30L x 3% = 90,000.
  near(annualInterest(3_000_000, { from: "", ratePct: 0, bands: BANDS, tierMethod: "whole" }), 90_000, 1e-6, "30L, whole: 90,000");
  // Exactly 1L sits in the first band (its top is inclusive): 3,000 both ways.
  near(annualInterest(100_000, { from: "", ratePct: 0, bands: BANDS }), 3_000, 1e-9, "1L, each part");
  near(annualInterest(100_000, { from: "", ratePct: 0, bands: BANDS, tierMethod: "whole" }), 3_000, 1e-9, "1L, whole");
  // 10L whole: in the 1L to 25L band, 10L x 5% = 50,000; each part 3,000 + 9L x 5% = 48,000.
  near(annualInterest(1_000_000, { from: "", ratePct: 0, bands: BANDS, tierMethod: "whole" }), 50_000, 1e-9, "10L, whole");
  near(annualInterest(1_000_000, { from: "", ratePct: 0, bands: BANDS }), 48_000, 1e-9, "10L, each part");
  eq(annualInterest(0, { from: "", ratePct: 0, bands: BANDS }), 0, "nothing on an empty account");
  eq(annualInterest(-5_000, { from: "", ratePct: 0, bands: BANDS }), 0, "nothing on an overdrawn account");

  // A year from 2025-01-01 to 2026-01-01 (365 days), credited yearly, no compounding inside.
  const parts: InterestPeriod[] = [{ from: "", ratePct: 4.6, bands: BANDS, tierMethod: "parts" }];
  const whole: InterestPeriod[] = [{ from: "", ratePct: 3, bands: BANDS, tierMethod: "whole" }];
  near(accruedInterest(3_000_000, "2025-01-01", [], parts, "annually", "2026-01-01"), 138_000, 1e-6, "a year on 30L, each part");
  near(accruedInterest(3_000_000, "2025-01-01", [], whole, "annually", "2026-01-01"), 90_000, 1e-6, "a year on 30L, whole");

  // The bands follow the balance: 50,000 until 2025-07-02 (182 days), then 29,50,000 more
  // (30L) for 183 days. 50,000 x 3% x 182/365 + 1,38,000 x 183/365.
  near(
    accruedInterest(50_000, "2025-01-01", [{ date: "2025-07-02", amount: 2_950_000 }], parts, "annually", "2026-01-01"),
    (50_000 * 0.03 * 182) / 365 + (138_000 * 183) / 365,
    1e-6,
    "the bands are applied to each day's balance",
  );

  // Bands, then one rate of 4% from 2025-07-01: 1,38,000 x 181/365 + 30L x 4% x 184/365.
  near(
    accruedInterest(3_000_000, "2025-01-01", [], [...parts, { from: "2025-07-01", ratePct: 4 }], "annually", "2026-01-01"),
    (138_000 * 181) / 365 + (3_000_000 * 0.04 * 184) / 365,
    1e-6,
    "a dated change from bands to one rate",
  );
}

section("[item 11] Band checks in the form");
{
  eq(bandsError(BANDS), undefined, "the example bands are fine");
  ok(bandsError([{ ratePct: 3 }]) !== undefined, "one band is refused (use one rate)");
  ok(bandsError([{ upTo: 100, ratePct: 3 }, { upTo: 200, ratePct: 4 }]) !== undefined, "the last band must be open-ended");
  ok(bandsError([{ upTo: 200, ratePct: 3 }, { upTo: 100, ratePct: 4 }, { ratePct: 5 }]) !== undefined, "tops must go up");
  ok(bandsError([{ upTo: 100, ratePct: -1 }, { ratePct: 4 }]) !== undefined, "a negative rate is refused");
  ok(bandsError([{ upTo: 100, ratePct: 0 }, { ratePct: 0 }]) !== undefined, "all 0% is refused");
  eq(bandsError([{ upTo: 100, ratePct: 0 }, { ratePct: 4 }]), undefined, "a 0% band is fine");
  ok(bandsError([{ upTo: Number.NaN, ratePct: 3 }, { ratePct: 4 }]) !== undefined, "a missing top is refused");

  const parsed = parseBands([
    { upTo: "100000", ratePct: "3" },
    { upTo: "", ratePct: "" },
    { upTo: "2500000", ratePct: "5" },
    { upTo: "", ratePct: "3" },
  ]);
  eq(JSON.stringify(parsed.bands), JSON.stringify(BANDS), "rows parse to bands, a blank row ignored");
  ok(parseBands([{ upTo: "100000", ratePct: "3" }, { upTo: "", ratePct: "" }]).error !== undefined, "a lone band is refused");
  eq(
    parseBands([
      { upTo: "100000", ratePct: "3" },
      { upTo: "2500000", ratePct: "5" },
      { upTo: "", ratePct: "" },
    ]).error,
    "Band 3: enter a rate of 0% or more.",
    "a blank last band asks for its rate",
  );

  // What older copies read: the effective rate on the balance at save, 2 decimals.
  eq(bandsSaveRate(BANDS, "parts", 3_000_000), 4.6, "30L each part saves 4.6");
  eq(bandsSaveRate(BANDS, "whole", 3_000_000), 3, "30L whole saves 3");
  // 1L x 3% + 1L x 5% = 8,000 on 2L = 4%.
  eq(bandsSaveRate(BANDS, "parts", 200_000), 4, "2L each part saves 4");
  // Empty account: no effective rate, so the highest band rate (not 0, which an older copy
  // would read as "no interest").
  eq(bandsSaveRate(BANDS, "parts", 0), 5, "an empty account saves the highest band rate");
  eq(bandsSaveRate([{ upTo: 100_000, ratePct: 0 }, { ratePct: 4 }], "parts", 50_000), 4, "inside a 0% band saves the highest rate");
}

section("[item 12] What the form saves");
{
  // A plain rate stays plain: no history.
  const plain = nextInterestHistory(undefined, { ratePct: 4 }, { kind: "new", from: "2026-12-13" });
  eq(plain.history, undefined, "a first plain rate has no history");
  eq(plain.ratePct, 4, "and saves its rate");

  // A cut from 4% to 3% from 2025-07-01.
  const cut = nextInterestHistory([{ from: "", ratePct: 4 }], { ratePct: 3 }, { kind: "new", from: "2025-07-01" });
  eq(JSON.stringify(cut.history), JSON.stringify([{ from: "", ratePct: 4 }, { from: "2025-07-01", ratePct: 3 }]), "the cut is dated");
  eq(cut.ratePct, 3, "interest.ratePct is the current rate");

  const again = nextInterestHistory(cut.history, { ratePct: 3 }, { kind: "new", from: "2026-12-13" });
  eq(JSON.stringify(again.history), JSON.stringify(cut.history), "saving the same rate (a rename) changes nothing");

  const fixed = nextInterestHistory(cut.history, { ratePct: 3.25 }, { kind: "correct" });
  eq(
    JSON.stringify(fixed.history),
    JSON.stringify([{ from: "", ratePct: 4 }, { from: "2025-07-01", ratePct: 3.25 }]),
    "a correction keeps the entry's date",
  );
  const typo = nextInterestHistory([{ from: "", ratePct: 4 }], { ratePct: 4.5 }, { kind: "correct" });
  eq(typo.history, undefined, "correcting a plain rate stays plain");
  eq(typo.ratePct, 4.5, "with the corrected rate");
  const sameDay = nextInterestHistory(cut.history, { ratePct: 2.5 }, { kind: "new", from: "2025-07-01" });
  eq(sameDay.history?.length, 2, "a new rate on the current entry's own date replaces it");

  // Bands, first saved at 30L: one entry with the effective rate.
  const banded = nextInterestHistory(undefined, { ratePct: 4.6, bands: BANDS, tierMethod: "parts" }, { kind: "new", from: "2026-12-13" });
  eq(banded.history?.length, 1, "bands are kept in a one-entry history");
  eq(banded.ratePct, 4.6, "with the effective rate for older copies");
  // Saved again unchanged while the balance moved (the form offers 4.0 now): the stored
  // entry and rate stay, so a rename doesn't rewrite what older copies see.
  const renamed = nextInterestHistory(banded.history, { ratePct: 4, bands: BANDS, tierMethod: "parts" }, { kind: "new", from: "2026-12-13" });
  eq(renamed.ratePct, 4.6, "unchanged bands keep their stored rate");
  const toWhole = nextInterestHistory(banded.history, { ratePct: 3, bands: BANDS, tierMethod: "whole" }, { kind: "new", from: "2026-01-01" });
  eq(toWhole.history?.length, 2, "switching the method is a change");

  eq(changeDateError([{ from: "", ratePct: 4 }], "2025-07-01"), undefined, "any real date after a plain rate");
  ok(changeDateError(cut.history!, "2025-07-01") !== undefined, "not on the current entry's date");
  ok(changeDateError(cut.history!, "2025-06-30") !== undefined, "not before it");
  ok(changeDateError(cut.history!, "") !== undefined, "a date is needed");
  ok(changeDateError(cut.history!, "2025-02-30") !== undefined, "a real date is needed");
}

section("[items 11, 12] Older copies of the app");
{
  const hist: InterestPeriod[] = [
    { from: "", ratePct: 4 },
    { from: "2025-07-01", ratePct: 3 },
  ];
  const a = acct({ interest: { ratePct: 3, frequency: "annually" }, interestHistory: hist });
  eq(olderCopyChangedRate(a), false, "history and interest agree");
  eq(JSON.stringify(interestSchedule(a)), JSON.stringify(hist), "so the history is followed");

  // An older copy edits the account (say, a rename). Its form keeps top-level fields it
  // doesn't know (`...initial`) and rewrites `interest` from the rate text, which round-trips.
  const olderEdit = (rec: Account, rateText: string): Account => ({
    ...rec,
    name: "Renamed",
    ...composeAccountExtras({
      type: rec.type,
      openingSide: "owe",
      openingBalance: String(rec.openingBalance ?? ""),
      openingDate: rec.openingBalanceDate ?? "",
      interestEnabled: true,
      interestRate: rateText,
      interestFreq: rec.interest!.frequency,
      autopayEnabled: false,
      fromAccountId: "",
      statementDay: "",
      dueDay: "",
      dueNextMonth: false,
      existingSince: undefined,
      today: "2026-12-13",
    }),
  });
  const renamed = olderEdit(a, String(a.interest!.ratePct));
  eq(JSON.stringify(renamed.interestHistory), JSON.stringify(hist), "an older copy's edit keeps the history");
  eq(JSON.stringify(interestSchedule(renamed)), JSON.stringify(hist), "and the history still applies");

  // An older copy changes the rate to 3.5%: nobody knows from when, so 3.5% applies to all
  // dates, as the older copy itself shows (1L x 3.5% for the year = 3,500). The history stays.
  const changed = olderEdit(a, "3.5");
  eq(olderCopyChangedRate(changed), true, "the mismatch is noticed");
  eq(JSON.stringify(storedSchedule(changed)), JSON.stringify([{ from: "", ratePct: 3.5 }]), "the older copy's rate on all dates");
  near(balanceOf(changed, "2026-01-01"), 103_500, 1e-6, "1L x 3.5% for the year");
  eq(JSON.stringify(changed.interestHistory), JSON.stringify(hist), "the history is still stored");

  // Bands saved at 30L (4.6%); an older copy renaming it writes 4.6 back: bands still apply.
  const b = acct({
    openingBalance: 3_000_000,
    interest: { ratePct: 4.6, frequency: "annually" },
    interestHistory: [{ from: "", ratePct: 4.6, bands: BANDS, tierMethod: "parts" }],
  });
  const bRenamed = olderEdit(b, String(b.interest!.ratePct));
  near(balanceOf(bRenamed, "2026-01-01"), 3_138_000, 1e-6, "bands survive an older copy's rename");

  // Interest switched off: the history is kept but nothing accrues.
  const off = { ...a, interest: undefined };
  eq(interestSchedule(off), undefined, "no schedule while interest is off");
  eq(JSON.stringify(storedSchedule(off)), JSON.stringify(hist), "but the history is there to resume");
  near(balanceOf(off, "2026-01-01"), 100_000, 1e-9, "no interest while off");

  // A damaged history entry (a hand-edited backup) is skipped, not trusted.
  const damaged = acct({
    interest: { ratePct: 3, frequency: "annually" },
    interestHistory: [{ from: "", ratePct: 4 }, { from: "not a date", ratePct: 9 } as InterestPeriod, { from: "2025-07-01", ratePct: 3 }],
  });
  eq(JSON.stringify(interestSchedule(damaged)), JSON.stringify(hist), "a damaged entry is left out");
}

section("[item 11] The retirement import uses the effective rate on today's balance");
{
  const today = "2026-11-24";
  const snap = (accounts: Account[]): PortfolioSnapshot =>
    ({
      people: [{ id: "p1", name: "Asha" }],
      fxRates: [],
      settings: undefined,
      holdings: [],
      holdingEvents: [],
      accounts,
      transactions: [],
    }) as unknown as PortfolioSnapshot;
  const bank = (extra: Partial<Account>) =>
    buildImportPreview(snap([acct({ openingBalanceDate: today, ...extra })]), "all", today).groups.find((g) => g.key === "bank");

  // 30L under the example bands earns 4.6% today; credited yearly, so 4.6% a year.
  const thirty = bank({
    openingBalance: 3_000_000,
    interest: { ratePct: 4.6, frequency: "annually" },
    interestHistory: [{ from: "", ratePct: 4.6, bands: BANDS, tierMethod: "parts" }],
  });
  eq(thirty?.suggestedReturn, 4.6, "30L under the bands: 4.6%");
  // The same bands saved at 30L, but the balance today is 1L: all of it in the 3% band.
  const oneL = bank({
    openingBalance: 100_000,
    interest: { ratePct: 4.6, frequency: "annually" },
    interestHistory: [{ from: "", ratePct: 4.6, bands: BANDS, tierMethod: "parts" }],
  });
  eq(oneL?.suggestedReturn, 3, "today's balance decides, not the rate saved with the bands");
  // A dated cut: the rate in force today.
  const cut = bank({
    interest: { ratePct: 3, frequency: "annually" },
    interestHistory: [
      { from: "", ratePct: 4 },
      { from: "2026-01-01", ratePct: 3 },
    ],
  });
  eq(cut?.suggestedReturn, 3, "the rate in force today after a cut");
  // An account below zero (say a linked buy with no money recorded coming in) is listed as left
  // out, not dropped quietly; a card's balance still isn't an asset to list.
  const below = buildImportPreview(
    snap([acct({ openingBalanceDate: today, openingBalance: -3000, interest: undefined }), acct({ id: "c1", name: "Card", type: "creditcard", openingBalance: -500, openingBalanceDate: today, interest: undefined })]),
    "all",
    today,
  );
  eq(below.groups.find((g) => g.key === "bank"), undefined, "nothing imported for it");
  eq(below.skipped.map((x) => x.reason).join(" | "), "its balance is below zero (INR -3000.00), so it isn't counted: check its entries and any investment trades linked to it", "listed with the reason; the card isn't listed");
}

done();
