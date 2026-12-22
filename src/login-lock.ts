import { watch } from "node:fs";

/**
 * An agent may look at the file's time before each request and read it again when that has
 * changed. So the cover shows a time: with `on` the file's own, which the agent has read;
 * with `same` the one from before, because the agent did not read the newer file.
 */
export type Cover = "on" | "same" | "off";

/**
 * Keeps an agent's sign-in out of its own reach while it works. The agent reads the file
 * when it starts; then the file is covered with an unreadable one inside its sandbox. The
 * SDK never opens it.
 *
 * One rule protects the account: while the file is covered, the sign-in service cannot be
 * reached. So a sign-in is never renewed when the new one could not be saved.
 */
export class LoginLock {
  private locked = false;
  /** Whether the file should be covered; `locked` also holds while it is being uncovered. */
  private covered = false;
  private broken = false;
  /** Since the file was last uncovered, the agent may have saved a new sign-in itself. */
  private renewed = false;
  /** Connections to the sign-in service, each with its way to end it. */
  private readonly open = new Set<() => void>();
  private work: Promise<unknown> = Promise.resolve();
  private watcher: ReturnType<typeof watch> | undefined;

  constructor(
    private readonly options: {
      profile: string;
      /** Name of the sign-in file in the profile. */
      file: string;
      cover(state: Cover): Promise<void>;
      /** The file can no longer be covered. The run must not go on. */
      failed(): void;
    },
  ) {}

  /** One change after another. */
  private cover(state: Cover): Promise<void> {
    const result = this.work.then(async () => {
      if (this.broken) throw new Error("The sign-in cannot be protected.");
      try {
        await this.options.cover(state);
      } catch (error) {
        this.fail();
        throw error;
      }
    });
    this.work = result.catch(() => {});
    return result;
  }
  private fail() {
    this.broken = true;
    this.locked = true;
    this.end();
    this.options.failed();
  }
  private end() {
    for (const close of this.open) close();
    this.open.clear();
  }

  /** Whether the file is covered, or about to be. */
  get active() {
    return this.locked;
  }

  /** Call once the agent has started, before it gets a prompt. */
  async lock(): Promise<void> {
    if (this.locked) return void (await this.work);
    this.locked = this.covered = true;
    this.end();
    // Another process may renew the same sign-in. That replaces the file, and with it the
    // cover, so it is put back.
    this.watcher ??= watch(this.options.profile, (_event, name) => {
      if (this.covered && (name === null || name === this.options.file))
        void this.cover("same").catch(() => {});
    }).on("error", () => this.fail());
    await this.cover(this.renewed ? "same" : "on");
  }

  /** The agent must renew its sign-in. Only while no tool of it can run. */
  async unlock(): Promise<void> {
    this.covered = false;
    await this.cover("off");
    this.renewed = false;
    this.locked = false;
  }

  /** A connection to the sign-in service. Undefined refuses it. */
  connecting(close: () => void): (() => void) | undefined {
    if (this.locked) return undefined;
    this.renewed = true;
    this.open.add(close);
    return () => this.open.delete(close);
  }

  async close(): Promise<void> {
    this.broken = true;
    this.locked = true;
    this.watcher?.close();
    this.end();
    await this.work;
  }
}
