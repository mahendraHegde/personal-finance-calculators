// The app's version at the top of every screen, and the notice that a new release is ready
// (backlog B14 and B23). The notice offers Reload and Later and never reloads by itself.

import { useState } from "react";
import { reloadForNewVersion, useReadyVersion } from "../lib/app-update";
import { APP_VERSION_LABEL } from "../version";

/** The small version label in the top bar. */
export function VersionLabel({ className = "" }: { className?: string }) {
  return (
    <span className={`text-xs text-slate-400 ${className}`}>
      <span className="sr-only">App version </span>
      {APP_VERSION_LABEL}
    </span>
  );
}

/** "Version x is ready" with Reload and Later. Later hides it until another release comes out;
 *  Settings, under App version, still offers the reload. */
export function UpdateBanner() {
  const ready = useReadyVersion();
  const [later, setLater] = useState<string | null>(null);
  if (ready === null || later === ready) return null;
  return (
    <div role="status" className="border-b border-blue-200 bg-blue-50 px-4 py-2 text-sm text-slate-700">
      <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1">
          <span className="font-medium">Version {ready} of the app is ready.</span> Reload to start using it. Your saved
          data stays as it is; finish anything you are typing first, as an open form is cleared.
        </p>
        <div className="flex gap-2">
          <button
            onClick={reloadForNewVersion}
            className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-700"
          >
            Reload
          </button>
          <button
            onClick={() => setLater(ready)}
            className="min-h-11 rounded-lg bg-white px-4 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
          >
            Later
          </button>
        </div>
      </div>
    </div>
  );
}
