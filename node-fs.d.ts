// The two Node file functions vite.config.ts uses to write the release into the service worker,
// typed here so the build doesn't need the whole of @types/node.
declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function writeFileSync(path: string, data: string): void;
}
