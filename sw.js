// Minimal, conservative service worker: enables install/offline without risking
// stale app code. Navigations are network-first (so new deploys win), with the offline
// copy when the new page or one of its files doesn't arrive; other same-origin GETs are
// stale-while-revalidate. Non-GET and cross-origin (Google APIs, FX endpoint) always
// go straight to the network. Only a good answer is ever kept.

const CACHE = "pf-shell-v1";

// The build this worker belongs to (version and build time). The build writes it in
// (vite.config.ts), so each release's worker is a different file: that is how the browser notices
// a release and installs it. A page of another version offers a reload (src/lib/app-update.ts).
const BUILD = "1.6.0+2027-01-01T12:00:51.794Z";

// How long an opening waits for the new page and its files when there is an offline copy, in ms.
const PATIENCE = 5000;

// Can the browser use `res` for `url`? A website in trouble can send its error page, or no type, with a
// status that says all is well. A script needs a script's type; the page ("./") and a style must not
// have the type of something else. Any other file only mustn't be a page.
const good = (res, url) => {
  const type = res?.headers.get("Content-Type") ?? "";
  const fits = url.endsWith(".js") ? /script/i : url.endsWith(".css") ? /^$|css/i : url === "./" ? /^$|text\/html/i : /^(?!.*html)/i;
  return !!res?.ok && fits.test(type);
};

// Ask the website, and when a good answer has the wrong type, once more past the browser's own cache:
// the browser holds on to such an answer, and to its type for as long as the file doesn't change.
async function ask(req, url = req) {
  const res = await fetch(req);
  if (!res.ok || good(res, url)) return res;
  const again = await fetch(req, { cache: "reload" }).catch(() => res);
  return good(again, url) ? again : res;
}

// Keep `res`, the app's page, for offline use, with the hashed JS/CSS it references (we parse the
// HTML because this static worker can't know their names). The page goes in last, once each of its
// files is there: until then the copy of the release before stays, whole (BUG-142). A file kept as
// "not found", as workers up to 1.2.0 did, is fetched again. Fails when something doesn't arrive or
// can't be stored. A page without such files (an icon opened in a tab) isn't kept.
async function keep(res) {
  const page = res.clone();
  const html = await res.text();
  // A release that goes wrong can answer "not found" for everything, so not only a 5xx.
  if (res.status >= 400) throw new TypeError(`The site answered ${res.status}`);
  const files = [...html.matchAll(/(?:src|href)="([^"]*assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
  if (files.length === 0) return;
  if (!good(res, "./")) throw new TypeError("The page wasn't sent as a page");
  const cache = await caches.open(CACHE);
  const came = await Promise.all(
    files.map(async (file) => {
      if (good(await cache.match(file), file)) return;
      const got = await ask(file);
      if (!good(got, file)) throw new TypeError(`${file} is missing`);
      await got.clone().arrayBuffer(); // to its end, as it can still break off
      return got;
    }),
  );
  // Only now: with no room left, a file that can't be kept must not hide that another is missing.
  await Promise.all(files.map((file, i) => came[i] && cache.put(file, came[i])));
  // Not written when it is the same: a phone that dies in the middle of a write can lose the page.
  const kept = await cache.match("./");
  if (!good(kept, "./") || (await kept.text()) !== html) await cache.put("./", page);
}

// Precache the app on install, so it can start offline even if the user goes offline (or
// installs the PWA) before a second reload.
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      try {
        await keep(await fetch("./", { cache: "reload" }));
      } catch {
        /* offline or a file is missing: the next opening of the app tries again */
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Only our own: the caches of other apps on the same website are in this list too.
      const keys = (await caches.keys()).filter((k) => k.startsWith("pf-"));
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
      // Tell every open page which release now serves it. A page of another release offers a
      // reload; it never reloads by itself, since a form may be open.
      for (const client of await self.clients.matchAll({ type: "window" })) client.postMessage({ type: "app-build", build: BUILD });
    })(),
  );
});

// A page asks which build serves it when it starts, so a page loaded from an older copy of the app
// (the browser's cache, or the offline copy) still hears of the release that has taken over.
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "which-build" && event.source) event.source.postMessage({ type: "app-build", build: BUILD });
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    // The new page is given once it is kept with all its files: without them it would open empty, and
    // the browser can hand it to us for ten minutes more, even offline (BUG-153). What comes too late
    // is still kept, for the next opening.
    const network = ask(req, "./");
    const whole = network.then((res) => keep(res.clone()));
    event.waitUntil(whole.catch(() => {}));
    const late = new Promise((_, fail) => setTimeout(fail, PATIENCE, new TypeError("Too late")));
    event.respondWith(
      Promise.race([whole, late]).then(
        () => network,
        async (e) => {
          // A TypeError means that something didn't arrive. Any other trouble, as a full disk, must not
          // hold a device on the release before.
          const copy = e instanceof TypeError && (await caches.match("./"));
          return copy?.ok ? copy : network;
        },
      ),
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((kept) => {
      const cached = good(kept, req.url) ? kept : undefined;
      const network = ask(req, req.url)
        .then((res) => {
          if (good(res, req.url)) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});
