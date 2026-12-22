import { execFile, spawn } from "node:child_process";
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { Socket } from "node:net";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import { z } from "zod";

/**
 * Runs an agent's commands outside the agent's own sandbox. The stand-in programs there
 * (native/stand-in) ask through named pipes, which also work where an agent's own sandbox
 * forbids sockets. What a command may see is the caller's decision; the agent only chooses
 * the program's name, its arguments and a folder.
 */

/** Where the agent's sandbox shows the pipes. The same path is in native/stand-in. */
export const COMMANDS_PATH = "/run/agenticdriver/commands";
/** The programs that exist in the agent's sandbox, all of them the stand-in. */
export const STAND_INS = ["bash", "dash", "env", "git", "rg", "sh", "zsh"];

const MAX_COMMANDS = 64;
const MAX_REQUEST = 4 * 1024 ** 2; // The kernel's own limit on arguments is 2 MiB.
const requestSchema = z.object({
  name: z.string().refine((name) => STAND_INS.includes(name)),
  args: z.array(z.string().refine((value) => !value.includes("\0"))),
  cwd: z.string(),
});
export type CommandRequest = z.infer<typeof requestSchema>;

const frame = (kind: string, data: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(kind, "latin1");
  head.writeUInt32BE(data.length, 1);
  return Buffer.concat([head, data]);
};

/** Resolves when more may be written, or never will be. */
const written = (stream: Writable, data: Buffer) =>
  new Promise<void>((resolve) => {
    if (stream.destroyed || stream.write(data)) return resolve();
    const done = () => {
      stream.off("drain", done).off("close", done);
      resolve();
    };
    stream.on("drain", done).on("close", done);
  });

/** One frame after another from the stand-in. Ends when the stand-in does. */
async function* frames(source: Readable) {
  let buffer = Buffer.alloc(0);
  for await (const chunk of source) {
    buffer = Buffer.concat([buffer, chunk as Buffer]);
    while (buffer.length >= 5) {
      const size = buffer.readUInt32BE(1);
      if (size > MAX_REQUEST) throw new Error("The request is too large.");
      if (buffer.length < 5 + size) break;
      yield {
        kind: String.fromCharCode(buffer[0]!),
        data: buffer.subarray(5, 5 + size),
      };
      buffer = buffer.subarray(5 + size);
    }
  }
}

/** Serve the stand-ins that use `directory`. Returns its close, which ends every command. */
export async function serveCommands(
  directory: string,
  launch: (request: CommandRequest) => { command: string; args: string[] },
): Promise<() => Promise<void>> {
  await mkdir(directory, { mode: 0o700 });
  const requests = join(directory, "requests");
  await promisify(execFile)("mkfifo", ["-m", "600", requests]);
  const active = new Set<Promise<void>>();
  const stopping = new AbortController();
  /**
   * A pipe the stand-in made, as a bare descriptor for a socket to own. Never a link or a
   * file, and opening it never waits for the other end.
   */
  const pipe = (id: string, end: "up" | "down") => {
    const fd = openSync(
      join(directory, `${id}.${end}`),
      constants.O_NOFOLLOW |
        constants.O_NONBLOCK |
        (end === "up" ? constants.O_RDONLY : constants.O_WRONLY),
    );
    if (fstatSync(fd).isFIFO()) return fd;
    closeSync(fd);
    throw new Error("Not a pipe.");
  };
  const serve = async (id: string) => {
    const down = pipe(id, "down");
    // A socket reads and writes a pipe without holding a thread. It takes the descriptor.
    const answer = new Socket({ fd: down, readable: false, writable: true });
    answer.on("error", () => {});
    let up: number;
    try {
      up = pipe(id, "up");
    } catch (error) {
      answer.destroy();
      throw error;
    }
    const asked = new Socket({ fd: up, readable: true, writable: false });
    asked.on("error", () => {});
    const stop = () => {
      asked.destroy();
      answer.destroy();
    };
    stopping.signal.addEventListener("abort", stop, { once: true });
    const send = (kind: string, data: Buffer) =>
      written(answer, frame(kind, data));
    try {
      const incoming = frames(asked);
      const first = (await incoming.next()).value;
      if (first?.kind !== "R") throw new Error("Not a request.");
      const { command, args } = launch(
        requestSchema.parse(JSON.parse(first.data.toString("utf8"))),
      );
      const child = spawn(command, args, {
        env: {},
        stdio: ["pipe", "pipe", "pipe"],
      });
      child.stdin.on("error", () => {});
      const exited = new Promise<number>((resolve) => {
        child.once("error", () => resolve(127));
        child.once("close", (code) => resolve(code ?? 137));
      });
      const input = (async () => {
        for await (const { kind, data } of incoming) {
          if (kind === "E") child.stdin.end();
          else if (kind === "I") await written(child.stdin, data);
        }
      })()
        .catch(() => {})
        // The stand-in is gone: so is whoever wanted this command.
        .finally(() => child.kill("SIGKILL"));
      const output = [
        ["O", child.stdout],
        ["F", child.stderr],
      ] as const;
      await Promise.all(
        output.map(async ([kind, stream]) => {
          for await (const chunk of stream) await send(kind, chunk as Buffer);
        }),
      ).catch(() => {});
      await send("X", Buffer.from([(await exited) & 255]));
      await new Promise<void>((resolve) => {
        if (answer.destroyed) resolve();
        else answer.end(resolve);
        answer.once("close", resolve);
      });
      asked.destroy();
      await input;
    } finally {
      stopping.signal.removeEventListener("abort", stop);
      stop();
    }
  };

  // Held open for writing too, so that it does not end between two commands.
  const listener = new Socket({
    fd: openSync(requests, constants.O_RDWR | constants.O_NONBLOCK),
    readable: true,
    writable: false,
  });
  listener.on("error", () => {});
  let pending = "";
  listener.on("data", (chunk) => {
    pending += chunk.toString("latin1");
    const lines = pending.split("\n");
    pending = lines.pop()!.slice(0, 64);
    for (const id of lines) {
      // An unanswered stand-in gives up by itself and reports a failed command.
      if (!/^[0-9a-f]{32}$/.test(id) || active.size >= MAX_COMMANDS) continue;
      const running: Promise<void> = serve(id)
        .catch(() => {})
        .finally(() => active.delete(running));
      active.add(running);
    }
  });
  return async () => {
    listener.destroy();
    stopping.abort();
    await Promise.all(active);
    await rm(directory, { recursive: true, force: true });
  };
}
