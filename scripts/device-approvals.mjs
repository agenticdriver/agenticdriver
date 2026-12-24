// What an unattended check may approve on a real computer: reads and edits inside one folder.
import { resolve, sep } from "node:path";

export function deviceApprovals(folder) {
  const reads =
    /^(cat|ls|pwd|head|tail|wc|sed -n|rg|grep|find|nl)\b[^;&|<>`$~]*$/;

  /** The command inside Codex's `shell -lc '…'` wrapper. */
  const inner = (command) =>
    /^\S*\/(?:ba|z|da)?sh -l?c (['"])([\s\S]*)\1$/.exec(command)?.[2] ??
    /^\S*\/(?:ba|z|da)?sh -l?c (\S+)$/.exec(command)?.[1] ??
    command;
  const contained = (path) => resolve(folder, path).startsWith(folder + sep);
  function harmless(call) {
    if (call.name === "native_file_change")
      return call.arguments.changes.every(
        (change) => contained(change.path) && !change.movePath,
      );
    if (call.name !== "native_command" || call.arguments.cwd !== folder)
      return false;
    const command = inner(call.arguments.command).replaceAll(folder, ".");
    return (
      reads.test(command) &&
      !command.includes("..") &&
      !/(^|[\s'"=])\//.test(command) &&
      !/-(exec|delete|fprint|ok)|--pre/.test(command)
    );
  }
  return { inner, contained, harmless };
}
