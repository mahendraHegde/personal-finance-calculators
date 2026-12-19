// "Use a different Google account": the ONE place the account this device syncs with can change.
// Reconnect never does it (a wrong pick there is refused), so this is deliberately a separate,
// several-step dialog: explain, check the current folder is settled, choose the account, pick a
// folder when the new account can't open the current one, then confirm. Every step before the
// last changes nothing, so closing the dialog anywhere leaves the device exactly as it was.

import { useState } from "react";
import { usePortfolio } from "../state/context";
import type { AccountChoice } from "../state/sync-controller";
import { Button, Modal } from "./components";
import { accountSwitchPlan, accountSwitchSummary, humanError } from "./sync-readings";

type Folder = { id: string; name: string; hasData: boolean };
/** A choice of another account: its token (not in use yet), and what the device synced with when
 *  the choice was worked out. That last part is what the confirm step shows as "now". */
type Choice = Exclude<AccountChoice, { kind: "same" }>;

type Step =
  | { at: "intro"; unsettled?: string }
  | { at: "choose"; note?: string }
  | { at: "folder"; choice: Choice }
  | { at: "confirm"; choice: Choice; folder?: Folder }
  | { at: "done"; text: string };

/** An address can be long and has no spaces: let it wrap inside a phone-width dialog. */
function Address({ children }: { children: string }) {
  return <b className="break-all font-semibold text-slate-800">{children}</b>;
}

/** One side of the change: the account, and its folder when there is one. Only the address may
 *  break anywhere; a folder's name wraps between its words. */
function Side({ label, email, folder }: { label: string; email: string; folder?: string }) {
  return (
    <div>
      <dt className="inline text-slate-400">{label}: </dt>
      <dd className="inline break-words text-slate-700">
        <span className="break-all">{email}</span>
        {folder ? ` · “${folder}”` : ""}
      </dd>
    </div>
  );
}

export function AccountSwitchModal({
  onClose,
  onReview,
}: {
  onClose: () => void;
  /** The switch found changes in the new folder to look at: open the usual review. */
  onReview: () => void;
}) {
  const { state, sync } = usePortfolio();
  // As this tab has it right now. Only the first step reads it, and nothing has changed by then;
  // from the choice on, every step shows what the choice was worked out against (`choice.from`).
  const drive = state.settings.drive ?? {};
  const [step, setStep] = useState<Step>({ at: "intro" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  /** Run one step's action. Called straight from the tap: Google's window only opens from one. */
  const act = (fn: () => Promise<void>): void => {
    setBusy(true);
    setErr(null);
    fn()
      .catch((e: unknown) => setErr(humanError(e)))
      .finally(() => setBusy(false));
  };

  const checkSettled = (): void =>
    act(async () => {
      const ready = await sync.readyToLeave();
      setStep(ready.ok ? { at: "choose" } : { at: "intro", unsettled: ready.why });
    });

  const choose = (): void => {
    // What the last attempt found doesn't stand beside what this one runs into.
    setStep({ at: "choose" });
    act(async () => {
      const choice = await sync.chooseAccount();
      if (choice.kind === "same") {
        setStep({ at: "choose", note: `That is ${choice.account.email}, the account this device already uses. Nothing changed.` });
      } else {
        setStep(choice.kind === "needs-folder" ? { at: "folder", choice } : { at: "confirm", choice });
      }
    });
  };

  const pickFolder = (choice: Choice): void =>
    act(async () => {
      if (!drive.apiKey) throw new Error("Enter the API key in Settings first: Google's folder picker needs it.");
      const folder = await sync.pickFolderFor(choice.grant, drive.apiKey);
      if (folder) setStep({ at: "confirm", choice, folder });
    });

  const confirm = (choice: Choice, folder?: Folder): void =>
    act(async () => {
      const outcome = await sync.switchAccount(choice, folder);
      if (outcome.check.kind === "review") {
        onClose();
        onReview();
        return;
      }
      setStep({ at: "done", text: accountSwitchSummary(choice.grant.account.email, outcome) });
    });

  // Closing is always allowed except while the switch itself is being written.
  const close = (): void => {
    if (!(busy && step.at === "confirm")) onClose();
  };

  return (
    <Modal title="Use a different Google account" onClose={close} autoFocus={false}>
      <div className="space-y-3 text-sm text-slate-600">
        {step.at === "intro" && (
          <>
            <p>
              Sync on this device uses <Address>{drive.account?.email ?? ""}</Address>
              {drive.folderName ? <> with the folder “{drive.folderName}”</> : null}.
            </p>
            <p>
              Carry on only if you want this device to sync with <b>another</b> Google account from now on. If Google has
              just signed you out, close this and tap <b>Reconnect</b> instead: that never changes the account.
            </p>
            <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-500">
              Nothing is deleted from Google Drive, and nothing changes until you confirm at the last step.
            </p>
            {step.unsettled && (
              <div className="space-y-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800" role="alert">
                <p>{step.unsettled}</p>
                <p>
                  Continue anyway only if you can't fix that, for example because you can no longer sign in to{" "}
                  <span className="break-all">{drive.account?.email ?? "that account"}</span>. Everything on this device
                  stays on it and goes with it. What gets left out: the current folder won't receive this device's
                  latest changes, and this device won't receive what it hasn't loaded from that folder yet.
                </p>
              </div>
            )}
          </>
        )}

        {step.at === "choose" && (
          <>
            <p>Choose the Google account this device should sync with. Google will show its list of accounts.</p>
            {step.note && <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">{step.note}</p>}
          </>
        )}

        {step.at === "folder" && (
          <>
            <p>
              <Address>{step.choice.grant.account.email}</Address> can't open the folder this device syncs with now, so pick the
              folder in that account's Google Drive to use instead.
            </p>
            <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-500">
              An empty folder starts a fresh copy from this device's data. A folder that already has synced data is joined:
              you review what differs before anything is loaded.
            </p>
          </>
        )}

        {step.at === "confirm" && (
          <>
            <dl className="space-y-1 rounded-md bg-slate-50 px-3 py-2 text-xs">
              <Side label="Now" email={step.choice.from.account?.email ?? "no account yet"} folder={step.choice.from.folder?.name} />
              <Side
                label="After"
                email={step.choice.grant.account.email}
                folder={step.folder?.name ?? step.choice.from.folder?.name}
              />
            </dl>
            <ul className="list-disc space-y-1 pl-5 text-xs text-slate-600">
              {accountSwitchPlan(step.choice.from, step.folder).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </>
        )}

        {step.at === "done" && <p>{step.text}</p>}

        {err && (
          <p className="text-sm text-red-600" role="alert">
            {err}
          </p>
        )}

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {step.at === "done" ? (
            <Button className="min-h-11" onClick={onClose}>Done</Button>
          ) : (
            <Button variant="ghost" className="min-h-11" onClick={close} disabled={busy && step.at === "confirm"}>
              Cancel
            </Button>
          )}
          {step.at === "intro" && step.unsettled && (
            <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => setStep({ at: "choose" })}>
              Continue anyway
            </Button>
          )}
          {step.at === "intro" && (
            <Button className="min-h-11" disabled={busy} onClick={checkSettled}>
              {busy ? "Checking…" : step.unsettled ? "Check again" : "Continue"}
            </Button>
          )}
          {step.at === "choose" && (
            <Button className="min-h-11" disabled={busy} onClick={choose}>
              {busy ? "Waiting for Google…" : "Choose account"}
            </Button>
          )}
          {step.at === "folder" && (
            <Button className="min-h-11" disabled={busy} onClick={() => pickFolder(step.choice)}>
              {busy ? "Waiting for Google…" : "Pick folder"}
            </Button>
          )}
          {step.at === "confirm" && (
            <Button className="min-h-11" disabled={busy} onClick={() => confirm(step.choice, step.folder)}>
              {busy ? "Switching…" : "Switch account"}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
