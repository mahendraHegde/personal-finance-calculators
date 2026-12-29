// Two devices of one household with a bank account, for the tests of recurring payments: a phone and a tablet
// that share a folder of the pretend Google.

import { accountBalances } from "../src/features/portfolio/domain/networth";
import { planRecurring } from "../src/features/portfolio/domain/recurring";
import type { RecurringRule, SnapshotDoc, Transaction } from "../src/features/portfolio/model/types";
import type { MergePreview } from "../src/features/portfolio/state/sync-controller";
import { recomputedFields } from "../src/features/portfolio/state/store";
import { newerHere } from "../src/lib/sync/merge";
import { addMonthsIso } from "../src/lib/util/date";
import { todayIso } from "../src/lib/util/format";
import { mock } from "node:test";
import { API_KEY, device, pretendGoogle, type Device, type FakeGoogle } from "./_fake-google";

const TODAY = todayIso();
const back = (months: number): string => addMonthsIso(TODAY, -months);

/** Netflix, 649 from the bank, every month since two months ago. */
export const sampleRule = (): RecurringRule => ({
  id: "recurring:nf", name: "Netflix", type: "expense", currency: "INR", every: "month", start: back(2),
  terms: [{ from: back(2), amount: 649, accountId: "BANK", personId: "p1" }],
});

interface Synced {
  pulled: "up-to-date" | "applied" | "replaced" | "merged";
  /** What a merge asked, as "collection:fields". */
  questions: string;
}

export class Household {
  static readonly TODAY = TODAY;
  static readonly back = back;
  private constructor(
    readonly google: FakeGoogle,
    readonly phone: Device,
    readonly tablet: Device,
    /** One more device that joins the folder, and has nothing yet. */
    readonly joins: () => Promise<Device>,
  ) {}

  /** The phone has a person and HDFC with 10,000 since a year ago. The tablet has joined and is empty. */
  static async start(): Promise<Household> {
    const google = pretendGoogle();
    const asha = google.account("asha@example.com");
    google.folder("F1", "Family", asha);
    const connected = async (): Promise<Device> => {
      const d = await device(google);
      d.window.signsIn(asha);
      d.picker.picks("F1");
      await d.sync.connectFolder(API_KEY);
      await d.sync.setupVault("the family password");
      await d.sync.startupCheck();
      return d;
    };
    const phone = await connected();
    await phone.store.savePerson({ id: "p1", name: "Asha" });
    await phone.store.savePerson({ id: "p2", name: "Ravi" });
    await phone.store.saveAccount({ id: "BANK", name: "HDFC", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: back(12) });
    await phone.sync.syncNow();
    return new Household(google, phone, await connected(), connected);
  }

  /** What `act` does on a device whose date is `days` off. */
  static async withDateOff<T>(days: number, act: () => Promise<T>): Promise<T> {
    mock.timers.enable({ apis: ["Date"], now: Date.now() + days * 86_400_000 });
    try {
      return await act();
    } finally {
      mock.timers.reset();
    }
  }

  expense = (id: string, date: string, amount: number, note: string): Transaction => ({ id, date, type: "expense", accountId: "BANK", personId: "p1", amount, currency: "INR", note, updatedAt: "" });
  rule = (d: Device, id = "recurring:nf"): RecurringRule => d.store.getState().recurring.find((r) => r.id === id)!;
  txn = (d: Device, id: string): Transaction | undefined => d.store.getState().transactions.find((t) => t.id === id);
  /** The amounts of the entries whose id starts with `of`, by date. */
  amounts = (d: Device, of = "recurring:"): string =>
    d.store.getState().transactions.filter((t) => t.id.startsWith(of)).sort((a, b) => (a.date < b.date ? -1 : 1)).map((t) => t.amount).join(" ");
  bank = (d: Device): number => accountBalances(d.store.getState().accounts, d.store.getState().transactions, { base: "INR", rates: { INR: 1 } }, undefined, []).get("BANK") ?? Number.NaN;
  strays = (d: Device, today = TODAY): string => {
    const s = d.store.getState();
    return planRecurring(s.recurring, s.accounts, s.transactions, today, s).strays.map((x) => `${x.due}:${x.why}`).join(" ");
  };

  preview = async (d: Device): Promise<MergePreview> => {
    const remote = await d.sync.checkRemote();
    if (!remote) throw new Error("nothing to review");
    return d.sync.previewMerge(remote.doc, remote.fileId);
  };

  /** The review, as a person tapping its main button goes through it (see two-devices.test.ts). */
  review = async (d: Device): Promise<Synced> => {
    const remote = await d.sync.checkRemote();
    if (!remote) throw new Error("nothing to review");
    const s = remote.diff.summary;
    const loses = s.removed > 0 || (remote.hasLocalChanges && s.modified > 0) || newerHere(remote.diff, recomputedFields) > 0;
    const comingBack = remote.deletions.some((x) => x.deletedOn === "here" && x.suggestion === "delete");
    if (!((s.changed && loses) || remote.outstandingOthers > 0 || comingBack)) {
      await d.sync.applyRemote(remote.doc, remote.fileId, remote.outstandingOthers, remote.base, { listing: remote.listing });
      return { pulled: "replaced", questions: "" };
    }
    const p = await d.sync.previewMerge(remote.doc, remote.fileId);
    await d.sync.commitMerge(p, {}, {});
    return { pulled: "merged", questions: p.plan.conflicts.map((c) => `${c.collection}:${c.differences.map((f) => f.field).join(",")}`).join(" ") };
  };

  /** Looks at the folder, reviews what needs it, then publishes its own work. */
  syncs = async (d: Device): Promise<Synced> => {
    const look = await d.sync.startupCheck();
    const out = look.kind === "review" ? await this.review(d) : ({ pulled: look.kind === "applied" ? "applied" : "up-to-date", questions: "" } as Synced);
    if (d.store.getState().dirty) await d.sync.syncNow();
    const status = d.sync.getStatus();
    if (status.phase !== "ready") throw new Error(`sync stopped: ${status.message ?? status.phase}`);
    return out;
  };

  /** Rules and entries that aren't the same on both, without who wrote them when. */
  differences = (): string => {
    const said = (d: Device): Map<string, string> => {
      const s = d.store.getState();
      return new Map([...s.recurring, ...s.transactions, ...s.categories].map((r) => {
        const rest = Object.entries(r).filter(([k, v]) => v !== undefined && !["updatedAt", "editedAt", "author"].includes(k));
        return [r.id, JSON.stringify(rest.sort(([a], [b]) => (a < b ? -1 : 1)))];
      }));
    };
    const [a, b] = [said(this.phone), said(this.tablet)];
    return [...new Set([...a.keys(), ...b.keys()])].filter((id) => a.get(id) !== b.get(id)).sort().join(" ");
  };

  /** `d`'s last snapshot in the folder as another version of the app would have written it (see
   *  google.test.ts). */
  rewrites = async (d: Device, change: (doc: SnapshotDoc) => SnapshotDoc): Promise<void> => {
    const file = this.google.files("F1", "portfolio").filter((f) => f.appProperties.deviceId === d.store.getState().settings.deviceId).at(-1)!;
    const codec = (d.sync as unknown as { codec: { encode: (doc: unknown) => Promise<Uint8Array>; decode: (bytes: Uint8Array) => Promise<SnapshotDoc> } }).codec;
    file.body = await codec.encode(change(await codec.decode(file.body)));
  };
}
