import type { DraftArtifact, OmittedArtifacts } from "./context-types.js";
import type { PortableMessage, SessionInfo } from "./session-types.js";
import type { ProviderMessage } from "./types.js";

/** What a sandboxed run left in its private folder, for the next one in the conversation. */
export interface SessionFiles {
  artifacts: DraftArtifact[];
  /** Past the limits, so the next run does not have them. */
  omitted?: OmittedArtifacts;
}
/** Private persistence record. It can hold a provider's own state; never return it to a client. */
export interface StoredSession {
  info: SessionInfo;
  subject: string;
  account: { hostId: string; accountId?: string };
  history: PortableMessage[];
  instructions?: string;
  messages: ProviderMessage[];
  /** The text of the turn that is running. */
  input?: string;
  /** Size of the kept files. */
  fileBytes: number;
}
/**
 * Trusted host extension with one owner. Every call is complete and durable when it returns, so
 * that a turn is recorded before the provider starts and before its result is reported.
 */
export interface SessionStore {
  load(): StoredSession[];
  /** Without `files`, those already stored stay. */
  save(session: StoredSession, files?: SessionFiles): void;
  files(id: string): SessionFiles | undefined;
  delete(id: string): void;
  close(): void;
}
