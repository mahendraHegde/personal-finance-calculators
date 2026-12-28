// What every journey starts with: `world`, which has the clock, Google, the price services and as
// many devices as the journey asks for. It closes them afterwards and fails a journey that left an
// error on a page or asked the internet for something nobody plays.

import { writeFileSync } from "node:fs";
import { expect, test as base, type TestInfo } from "@playwright/test";
import type { Build } from "./builds";
import { Device } from "./devices";
import { type AtGoogle, Google } from "./google";
import { Services } from "./services";

const DAY = 24 * 3600_000;

export class World {
  readonly google: Google;
  readonly services = new Services(() => this.now());
  /** The one Google account of these journeys, and the folder in its Drive. */
  readonly owner;
  readonly folder = "folder-1";
  private readonly devices: Device[] = [];
  private readonly people = new Map<Device, AtGoogle>();
  private readonly scratch: (name: string) => string;
  /** How far the world's clock is from the real one. */
  private ahead: number;

  constructor(scratch: (name: string) => string, begins: string) {
    this.scratch = scratch;
    this.ahead = Date.parse(begins) - Date.now();
    this.google = new Google(() => this.now());
    this.owner = this.google.drive.account("asha@example.com");
    this.google.drive.folder(this.folder, "Family money", this.owner);
  }

  now(): number {
    return Date.now() + this.ahead;
  }

  /** A new, empty device with the app open on it. */
  async device(name: string, build: Build = "current"): Promise<Device> {
    const person: AtGoogle = { account: this.owner, folder: this.folder };
    const device = new Device(name, build, this.scratch(name), () => this.now(), { ...this.google.services(person), ...this.services.services() });
    this.devices.push(device);
    this.people.set(device, person);
    await device.start();
    return device;
  }

  /** What the person at this device does in Google's windows from now on. */
  atGoogle(device: Device): AtGoogle {
    return this.people.get(device)!;
  }

  /** Time goes by with the app open on every device. */
  async seconds(n: number): Promise<void> {
    this.ahead += n * 1000;
    await Promise.all(this.devices.map((d) => d.pass(n * 1000)));
  }

  minutes(n: number): Promise<void> {
    return this.seconds(n * 60);
  }

  /** The app is closed on every device, and opened again days later. Closed first: a request still on
   *  its way when the days go by would come from a sign-in that has run out meanwhile. */
  async days(n: number): Promise<void> {
    await Promise.all(this.devices.map((d) => d.close()));
    this.ahead += n * DAY;
    await Promise.all(this.devices.map((d) => d.open()));
  }

  /** What every device shows, for the report of a journey that failed. */
  async lastScreens(report: TestInfo): Promise<void> {
    for (const d of this.devices) {
      for (const [i, page] of d.pages().entries()) {
        const name = `${d.name}${i ? ` tab ${i + 1}` : ""}`;
        const picture = await page.screenshot({ fullPage: true }).catch(() => null);
        if (picture) await report.attach(name, { body: picture, contentType: "image/png" });
        const words = await page.locator("body").ariaSnapshot().catch(() => null);
        if (words) writeFileSync(report.outputPath(`${name}.txt`), words);
      }
    }
  }

  troubles(): string[] {
    return this.devices.flatMap((d) => d.troubles());
  }

  async end(): Promise<void> {
    await Promise.all(this.devices.map((d) => d.end()));
  }
}

export const test = base.extend<{ begins: string; world: World }>({
  /** When a journey starts. A Tuesday in the middle of a month, unless the journey says otherwise. */
  begins: ["2026-12-15T10:00:00+05:30", { option: true }],
  world: async ({ begins }, play, info) => {
    const world = new World((name) => info.outputPath("devices", name), begins);
    await play(world);
    const troubles = world.troubles();
    if (info.status !== info.expectedStatus) await world.lastScreens(info);
    await world.end();
    expect(troubles, "errors on a page, or addresses nobody plays").toEqual([]);
  },
});

export { expect };
