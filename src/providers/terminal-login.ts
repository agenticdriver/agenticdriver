import { DriverError } from "../errors.js";
import type { SetupMethodContext } from "../setup-types.js";
import { runProcess } from "./cli-process.js";

export interface TerminalLogin {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  /** `browser-code` URLs are published only from these origins. */
  origins: readonly string[];
  /** Printed by a program that refuses the pasted code and keeps waiting for another. */
  codeRejected?: RegExp;
}
const failed = () =>
  new DriverError(
    "SETUP_SIGN_IN_FAILED",
    "The native runtime did not complete sign-in.",
  );

/**
 * Relay a vendor program's own terminal login. The first printed URL on an allowed
 * origin is published as a `browser-code` interaction for the user to open, and only
 * then is the pasted code awaited and written to the program once. Other output is read
 * and dropped, never logged.
 */
export async function relayTerminalLogin(
  login: TerminalLogin,
  context: Pick<SetupMethodContext, "signal" | "interaction" | "code">,
) {
  let published = false;
  let delivered = false;
  let write: (data: string) => void = () => {};
  const scan = (line: string) => {
    if (delivered && login.codeRejected?.test(line)) throw failed();
    if (published) return;
    // Control characters end a URL: some programs print it as a terminal hyperlink.
    for (const match of line.matchAll(
      /https:\/\/[^\s"'<>\u0000-\u001f\u007f]+/g,
    )) {
      let url: URL;
      try {
        url = new URL(match[0]);
      } catch {
        continue;
      }
      if (!login.origins.includes(url.origin) || url.username || url.password)
        continue;
      published = true;
      context.interaction({ type: "browser-code", url: url.href });
      context.code().then(
        (code) => {
          delivered = true;
          write(code + "\n");
        },
        () => {},
      );
      return;
    }
  };
  await runProcess(login.command, login.args, {
    env: login.env,
    cwd: login.cwd,
    signal: context.signal,
    retainOutput: false,
    onStart(writer) {
      write = writer;
    },
    onLine: scan,
    onStderrLine: scan,
  }).catch((error: unknown) => {
    if (error instanceof DriverError && error.code === "CLI_FAILED")
      throw failed();
    throw error;
  });
  if (!published || !delivered)
    throw new DriverError(
      "SETUP_PROTOCOL_ERROR",
      "The native runtime returned an unsupported sign-in response.",
    );
}
