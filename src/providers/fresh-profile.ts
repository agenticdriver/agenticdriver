import { lstat, readdir } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { DriverError } from "../errors.js";

/** Sign-in writes only into a new, empty, private profile; existing ones are never replaced. */
export async function requireFreshProfile(name: string, directory: string) {
  if (process.platform !== "linux" || process.arch !== "x64")
    throw new DriverError(
      "SETUP_UNAVAILABLE",
      `Owned ${name} sign-in currently requires the qualified Linux x64 runtime.`,
    );
  const info = isAbsolute(directory) ? await lstat(directory) : undefined;
  if (
    !info?.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid!() ||
    info.mode & 0o077 ||
    (await readdir(directory)).length
  )
    throw new DriverError(
      "SETUP_PROFILE_UNSAFE",
      "Sign-in requires a new private account profile.",
    );
}
