// Google, as the browser meets it: the sign-in and folder-picker scripts, and Drive behind them.
// Drive itself is the pretend one the tests in tests/ use (what it assumes about the real one is
// written there). Here it only gets addresses. The two windows are the one thing a person doesn't
// see in a journey: the script asks the test which account was picked, and which folder.

import { type Trouble, FakeGoogle } from "../../tests/_fake-google";
import type { GoogleAccount } from "../../src/lib/google/drive-identity";
import type { Asked, Service } from "./internet";

export type { Trouble };

const script = (code: string): Response => new Response(code, { headers: { "Content-Type": "text/javascript" } });
const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

const SIGN_IN = `window.google = window.google || {};
google.accounts = { oauth2: { initTokenClient: (config) => {
  const client = { callback: config.callback, error_callback: undefined, requestAccessToken: () => {
    fetch("https://accounts.google.com/pretend/sign-in", { method: "POST" }).then((r) => r.json()).then(
      (answer) => answer.failed ? client.error_callback?.({ type: answer.failed }) : client.callback(answer),
      () => client.error_callback?.({ type: "popup_closed" }));
  } };
  return client;
} } };`;

const PICKER = `window.google = window.google || {};
window.gapi = { load: (_name, ready) => setTimeout(ready, 0) };
(() => {
  class DocsView { setSelectFolderEnabled() { return this; } setIncludeFolders() { return this; } }
  class PickerBuilder {
    addView() { return this; } setDeveloperKey() { return this; } setTitle() { return this; }
    setOAuthToken(token) { this.token = token; return this; }
    setCallback(tell) { this.tell = tell; return this; }
    build() { return { setVisible: () => fetch("https://apis.google.com/pretend/pick", { method: "POST", headers: { Authorization: "Bearer " + this.token } })
      .then((r) => r.json()).then((folder) => this.tell(folder ? { action: "picked", docs: [folder] } : { action: "cancel" })) }; }
  }
  google.picker = { DocsView, PickerBuilder, ViewId: { FOLDERS: "folders" }, Action: { PICKED: "picked", CANCEL: "cancel" } };
})();`;

/** What the person at one device does in Google's windows. */
export interface AtGoogle {
  account: GoogleAccount;
  folder: string | null;
  /** The sign-in window ends without an answer, in Google's words ("popup_closed"). */
  failsWith?: string;
}

export class Google {
  readonly drive = new FakeGoogle();
  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  /** Google's addresses for one device. */
  services(person: AtGoogle): Record<string, Service> {
    const at = (act: Service): Service => (asked) => {
      this.drive.now = this.now();
      return act(asked);
    };
    return {
      "accounts.google.com": at(({ url, method }) => {
        if (method === "GET" && url.pathname === "/gsi/client") return script(SIGN_IN);
        if (`${method} ${url.pathname}` !== "POST /pretend/sign-in") throw new Error("nobody plays this address");
        if (person.failsWith) return json({ failed: person.failsWith });
        return json({ access_token: this.drive.token(person.account), expires_in: 3599 });
      }),
      "apis.google.com": at(({ url, method }) => {
        if (method === "GET" && url.pathname === "/js/api.js") return script(PICKER);
        if (`${method} ${url.pathname}` !== "POST /pretend/pick") throw new Error("nobody plays this address");
        return json(person.folder && this.drive.open(person.folder, person.account));
      }),
      "www.googleapis.com": at((asked: Asked) =>
        this.drive.fetch(asked.url, { method: asked.method, headers: asked.headers, body: asked.body, signal: new AbortController().signal }),
      ),
    };
  }
}
