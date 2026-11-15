import { lstat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { request } from "node:http";
import { z } from "zod";
import { RetrievalIdSchema } from "./retrieval-types.js";
import type { RetrievalCorpus } from "./retrieval.js";

const decision = z
  .object({
    namespace: RetrievalIdSchema,
    sources: z.record(RetrievalIdSchema, RetrievalIdSchema),
  })
  .strict()
  .nullable();

/** Same-principal IPC only. The app owns source permissions; no decision is cached. */
export function unixRetrievalAuthorizer(options: {
  socketPath: string;
  hostBindingId: string;
  timeoutMs?: number;
}): RetrievalCorpus["authorize"] {
  const { socketPath, hostBindingId, timeoutMs = 10_000 } = options;
  if (
    !isAbsolute(socketPath) ||
    resolve(socketPath) !== socketPath ||
    !RetrievalIdSchema.safeParse(hostBindingId).success ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1
  )
    throw new Error("Invalid retrieval bridge configuration");
  return async ({ corpus, operation, sourceIds }, context) => {
    context.signal.throwIfAborted();
    if (!context.subject || Buffer.byteLength(context.subject, "utf8") > 256)
      return null;
    if (
      !sourceIds?.length ||
      sourceIds.length > 1000 ||
      new Set(sourceIds).size !== sourceIds.length ||
      !sourceIds.every((id) => RetrievalIdSchema.safeParse(id).success)
    )
      return null;
    try {
      // Trusted same-user processes can replace the endpoint. Other principals
      // must not be able to replace any component of its pathname.
      let parent = dirname(socketPath);
      const immediate = await lstat(parent);
      if (
        immediate.uid !== process.getuid?.() ||
        (immediate.mode & 0o777) !== 0o700
      )
        return null;
      while (true) {
        const stat = await lstat(parent);
        if (
          !stat.isDirectory() ||
          stat.isSymbolicLink() ||
          (stat.uid !== 0 && stat.uid !== process.getuid?.()) ||
          stat.mode & 0o022
        )
          return null;
        const next = dirname(parent);
        if (next === parent) break;
        parent = next;
      }
      const socket = await lstat(socketPath);
      if (
        !socket.isSocket() ||
        socket.isSymbolicLink() ||
        socket.uid !== process.getuid?.() ||
        (socket.mode & 0o777) !== 0o600
      )
        return null;
      context.signal.throwIfAborted();
      return await new Promise<z.infer<typeof decision>>((done) => {
        let settled = false;
        const finish = (value: z.infer<typeof decision>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          done(value);
        };
        const req = request(
          {
            socketPath,
            path: "/v1/retrieval/authorize",
            method: "POST",
            signal: context.signal,
            headers: { "Content-Type": "application/json" },
          },
          (res) => {
            const chunks: Buffer[] = [];
            let bytes = 0;
            res.on("data", (chunk: Buffer) => {
              bytes += chunk.length;
              if (bytes > 256 * 1024) {
                finish(null);
                req.destroy();
                res.destroy();
              } else chunks.push(chunk);
            });
            res.on("error", () => finish(null));
            res.on("end", () => {
              if (res.statusCode !== 200) return finish(null);
              try {
                const parsed = decision.safeParse(
                  JSON.parse(Buffer.concat(chunks).toString("utf8")),
                );
                const value = parsed.success ? parsed.data : null;
                if (
                  value &&
                  (Object.keys(value.sources).length !== sourceIds.length ||
                    !sourceIds.every((id) => Object.hasOwn(value.sources, id)))
                )
                  return finish(null);
                finish(value);
              } catch {
                finish(null);
              }
            });
          },
        );
        const timer = setTimeout(() => {
          finish(null);
          req.destroy();
        }, timeoutMs);
        req.on("error", () => finish(null));
        req.end(
          JSON.stringify({
            version: 1,
            hostBindingId,
            subject: context.subject,
            corpus,
            operation,
            sourceIds,
          }),
        );
      });
    } catch {
      context.signal.throwIfAborted();
      return null;
    } finally {
      context.signal.throwIfAborted();
    }
  };
}
