// Devices that share a Google Drive folder: join it, send, load, combine. What each step waits for
// is read from the device's own sync state and from the files in the pretend Drive, never from the
// words in the header: those are for the journeys to check.

import { expect } from "@playwright/test";
import type { Device } from "./devices";
import * as app from "./screens";
import type { World } from "./test";

interface SyncState {
  localVersion: number;
  lastSyncedVersion: number;
}

/** The versions of the data in Drive, the newest first. */
const inDrive = (world: World): number[] =>
  world.google.drive
    .files(world.folder, "portfolio")
    .map((f) => Number(f.appProperties.version))
    .sort((a, b) => b - a);

/** How many versions this device has yet to send, and to load. */
async function versions(world: World, d: Device): Promise<{ unsent: number; behind: number }> {
  const { localVersion, lastSyncedVersion } = (await d.stored()).settings.app as unknown as SyncState;
  return { unsent: localVersion - lastSyncedVersion, behind: inDrive(world)[0] - localVersion };
}

/** Everything on this device is in Drive, and the newest file there is this device's. The app
 *  sends by itself a few seconds after the last change, so those are let go by first. */
export async function sent(world: World, d: Device): Promise<void> {
  await world.seconds(10);
  await expect.poll(() => versions(world, d), `what ${d.name} has yet to send, and to load`).toEqual({ unsent: 0, behind: 0 });
}

export async function send(world: World, d: Device): Promise<void> {
  await app.go(d, "Settings");
  await app.press(d, "Sync now");
  await sent(world, d);
}

/** The first device: a password for the folder, the folder itself, and the first file in it. */
export async function shareFrom(world: World, d: Device, password = app.PASSWORD): Promise<void> {
  await app.protect(d, password);
  await app.connectDrive(d);
  await sent(world, d);
}

/** Another device, still empty, joins the folder with its password and gets what is in it. */
export async function join(world: World, d: Device, password = app.PASSWORD): Promise<void> {
  await app.connectDrive(d);
  await app.enterFolderPassword(d, password);
  await sent(world, d);
}

/** Google's sign-in lasts an hour: after a break the app asks for it again. */
export async function signInAgain(d: Device): Promise<void> {
  await d.reload();
  await app.press(d, "Reconnect");
  await app.button(d.page, "Reconnect").waitFor({ state: "hidden" });
}

/** The app has found something from another device, with nothing unsent here. It loads it by
 *  itself, or asks first when it can't tell that nothing here is newer (in releases before 1.2.0:
 *  whenever something would go). Done once this device holds the newest version there is. */
export async function takeIn(world: World, d: Device): Promise<void> {
  const agree = app.button(app.dialog(d), /^(Bring this device up to date|Load this snapshot)$/);
  await expect(async () => {
    if (await agree.isVisible()) await agree.click({ timeout: 500 });
    expect((await versions(world, d)).behind).toBe(0);
  }).toPass({ timeout: 10_000 });
  await sent(world, d);
}

/** Open the app where another device has sent something. */
export async function load(world: World, d: Device): Promise<void> {
  await d.reload();
  await takeIn(world, d);
}

/** Open the app where both sides have changes: it won't send, and asks what to do. Goes on to the
 *  merge's own screen. */
export async function startMerge(d: Device): Promise<void> {
  await d.reload();
  await combineBoth(d);
}

/** Answer that question with the merge. */
export async function combineBoth(d: Device): Promise<void> {
  // "Merge" when one side deleted something, as the merge then asks about it.
  const merge = app.button(app.dialog(d), /^Merge( and keep both)?$/);
  await merge.click();
  await app.dialog(d).getByRole("heading", { name: "Combine both devices" }).waitFor();
}

/** In the merge: what to do with one entry the devices disagree about. */
export async function choose(d: Device, entry: string, what: "This device" | "Other device" | "Delete it" | "Keep it"): Promise<void> {
  const option = app.dialog(d).getByRole("listitem").filter({ hasText: entry }).getByRole("button", { name: new RegExp(`^${what}`) });
  await option.click();
  await expect(option).toHaveAttribute("aria-pressed", "true");
}

/** What the merge says it will do to balances, in words. */
export async function balancePreview(d: Device): Promise<string> {
  const dialog = app.dialog(d);
  await dialog.getByRole("button", { name: /^What this merge does to your balances/ }).click();
  await dialog.getByText("Net worth", { exact: true }).waitFor();
  return (await dialog.innerText()).replace(/\s+/g, " ");
}

export const finishMerge = (d: Device): Promise<void> => app.finish(d, /^Merge( and keep both)?$/);

/** Undo the last merge, in Settings. */
export async function undoMerge(d: Device): Promise<void> {
  await app.go(d, "Settings");
  await app.press(d, "Undo merge");
  await app.finish(d, "Undo merge");
}

/** Open the app where both devices recorded the same by themselves: there is nothing to combine, and
 *  loading what the other one sent only marks this device as up to date. */
export async function loadSame(world: World, d: Device): Promise<void> {
  await d.reload();
  // The app asks by itself. A tap on "Review now" as well can open the question twice (BUG-151).
  await app.dialog(d).getByText("The data is identical to what you have.").waitFor();
  await app.finish(d, "Load it");
  await sent(world, d);
}

/** Open the app where another device has sent something, and do what it suggests: it loads that by itself,
 *  or it asks, and then its own suggestions are taken as they are. */
export async function asSuggested(world: World, d: Device): Promise<void> {
  await d.reload();
  const suggested = app.button(app.dialog(d), /^(Bring this device up to date|Load this snapshot|Merge( and keep both)?)$/);
  await expect(async () => {
    if (await suggested.isVisible()) await suggested.click({ timeout: 500 });
    expect((await versions(world, d)).behind).toBeLessThanOrEqual(0);
  }).toPass({ timeout: 20_000 });
  await sent(world, d);
}
