import { checkSandbox } from "../src/sandbox.js";

/** Why this machine cannot build the sandbox; undefined when it can. */
export async function sandboxMissing(): Promise<string | undefined> {
  try {
    await checkSandbox(new AbortController().signal);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}
