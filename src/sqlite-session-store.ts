import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { DriverError } from "./errors.js";
import type {
  SessionFiles,
  SessionStore,
  StoredSession,
} from "./session-store.js";
import { PortableMessageSchema, SessionInfoSchema } from "./session-types.js";
import { sqliteFile } from "./sqlite-file.js";

const StoredSchema = z.object({
  info: SessionInfoSchema,
  subject: z.string(),
  account: z.object({ hostId: z.string(), accountId: z.string().optional() }),
  history: z.array(PortableMessageSchema),
  instructions: z.string().optional(),
  messages: z.array(z.looseObject({ role: z.string() })),
  input: z.string().optional(),
  fileBytes: z.number(),
});
const mismatch = () =>
  new DriverError(
    "SESSION_STORAGE_MISMATCH",
    "Use a dedicated AgenticDriver conversation database; automatic migrations are not enabled.",
  );

/** Conversations in one private SQLite file, which its host locks for as long as it runs. */
export class SqliteSessionStore implements SessionStore {
  private closed = false;
  private constructor(private readonly db: DatabaseSync) {}

  static async open(path: string): Promise<SqliteSessionStore> {
    const file = await sqliteFile(path, true, "SESSION");
    let sqlite: typeof import("node:sqlite");
    try {
      sqlite = await import("node:sqlite");
    } catch {
      throw new DriverError(
        "SQLITE_UNAVAILABLE",
        "The SQLite conversation store requires Node 22.13 or later.",
      );
    }
    const db = new sqlite.DatabaseSync(file.path);
    try {
      // Exclusive mode keeps the first lock until the process or the store ends. The journal is
      // emptied after each write, so deleted text does not stay there.
      db.exec(
        "PRAGMA locking_mode=EXCLUSIVE; PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;",
      );
      db.exec("BEGIN EXCLUSIVE");
      const tables = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .all()
        .map((row) => row.name);
      const version = db.prepare("PRAGMA user_version").get()?.user_version;
      if (!tables.length && version === 0)
        db.exec(
          "CREATE TABLE ad_sessions(id TEXT PRIMARY KEY, payload TEXT NOT NULL, files TEXT); PRAGMA user_version=1;",
        );
      else if (version !== 1 || tables.join() !== "ad_sessions")
        throw mismatch();
      db.exec("COMMIT; PRAGMA journal_mode=TRUNCATE;");
      return new SqliteSessionStore(db);
    } catch (error) {
      db.close();
      const code = (error as { errcode?: number }).errcode;
      if (code === 5)
        throw new DriverError(
          "SESSION_STORE_BUSY",
          "Another host is using this conversation database.",
          true,
        );
      throw code === 26 ? mismatch() : error; // 26: not an SQLite file.
    }
  }
  private guard<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (error instanceof DriverError) throw error;
      throw new DriverError(
        "SESSION_STORE_ERROR",
        "Conversation storage did not acknowledge the operation. Read the conversation before continuing it.",
      );
    }
  }
  load(): StoredSession[] {
    return this.guard(() =>
      this.db
        .prepare("SELECT payload FROM ad_sessions ORDER BY rowid")
        .all()
        .map(({ payload }) => {
          let value: unknown;
          try {
            value = JSON.parse(String(payload));
          } catch {
            throw mismatch();
          }
          const parsed = StoredSchema.safeParse(value);
          if (!parsed.success) throw mismatch();
          return parsed.data as StoredSession;
        }),
    );
  }
  save(session: StoredSession, files?: SessionFiles) {
    this.guard(() => {
      const id = session.info.id;
      const payload = JSON.stringify(session);
      if (files)
        this.db
          .prepare(
            "INSERT INTO ad_sessions VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, files=excluded.files",
          )
          .run(id, payload, JSON.stringify(files));
      else
        this.db
          .prepare(
            "INSERT INTO ad_sessions(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
          )
          .run(id, payload);
    });
  }
  files(id: string): SessionFiles | undefined {
    return this.guard(() => {
      const row = this.db
        .prepare("SELECT files FROM ad_sessions WHERE id=?")
        .get(id);
      return row?.files
        ? (JSON.parse(String(row.files)) as SessionFiles)
        : undefined;
    });
  }
  delete(id: string) {
    this.guard(() =>
      this.db.prepare("DELETE FROM ad_sessions WHERE id=?").run(id),
    );
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
