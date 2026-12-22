import { z } from "zod";
import { WorkspaceIdSchema } from "./workspace.js";

/** Same form as a workspace id: a name the host owner chose, never a path. */
export const SetupProfileIdSchema = WorkspaceIdSchema;
export const SetupProfileConfigSchema = z
  .object({ id: SetupProfileIdSchema, path: z.string().min(1).max(4096) })
  .strict();
export type SetupProfileConfig = z.infer<typeof SetupProfileConfigSchema>;

const line = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\u0000-\u001f\u007f]*$/);
const details = {
  id: SetupProfileIdSchema,
  name: line(100),
  version: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/),
  skills: z
    .array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/))
    .max(100),
};
/** What a sandboxed run made available to the agent. */
export const UsedSetupProfileSchema = z.object({
  ...details,
  /** The rules file that was loaded; null when the profile has none for this agent. */
  rules: line(100).nullable(),
});
export type UsedSetupProfile = z.infer<typeof UsedSetupProfileSchema>;
/** Something the profile's author chose that is not in the folder, and why. */
export const LeftOutSchema = z.object({
  /** `skill`, `manual`, `program`, `connector`, `plugin`, `import`, or a later one. */
  kind: line(50),
  name: line(1000),
  reason: line(2000),
});
/** For the host's owner: a configured profile's current contents, or why it cannot be used. */
export const SetupProfileStatusSchema = z.object({
  id: details.id,
  name: details.name.optional(),
  version: details.version.optional(),
  skills: details.skills.optional(),
  /** Every rules file present, whichever agent it is for. */
  rules: z.array(line(100)).max(100).optional(),
  leftOut: z.array(LeftOutSchema).max(1000).optional(),
  error: z.string().min(1).max(2000).optional(),
});
export type SetupProfileStatus = z.infer<typeof SetupProfileStatusSchema>;
