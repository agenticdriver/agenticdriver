import { readFileSync } from "node:fs";

/** The installed SDK version, reported truthfully when a native runtime asks who is calling. */
export const SDK_VERSION = (
  JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string }
).version;
