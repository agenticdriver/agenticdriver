// A host that is killed while a turn is running. See sessions.test.ts.
import { SessionManager } from "../src/sessions.js";
import { SqliteSessionStore } from "../src/sqlite-session-store.js";

const manager = new SessionManager(
  { retentionMs: 60_000 },
  () => ({ hostId: "host", accountId: "account" }),
  () => ({ capabilities: { historyContinuation: true } }) as never,
  await SqliteSessionStore.open(process.argv[2]!),
);
const { session } = manager.create({
  provider: "codex",
  model: "gpt-6-luna",
  mode: "history",
});
manager
  .begin(
    {
      provider: "codex",
      model: "gpt-6-luna",
      input: "Write the brand guide.",
      session: { id: session.id, revision: 0 },
    },
    {},
  )!
  .started();
console.log(session.id);
setInterval(() => {}, 1000);
