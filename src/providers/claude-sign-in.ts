import { DriverError } from "../errors.js";
import type { SetupMethod } from "../setup-types.js";
import { claudeRule } from "./claude-agent.js";
import { withoutUpdater } from "./claude-api-environment.js";
import { checkedCli } from "./cli-check.js";
import { cliEnvironment, runProcess } from "./cli-process.js";
import { claudeAccount } from "./connection-metadata.js";
import { requireFreshProfile } from "./fresh-profile.js";
import { relayTerminalLogin } from "./terminal-login.js";

/** Where Claude Code's own sign-in pages live. No other URL is shown to the user. */
export const claudeSignInOrigins = [
  "https://claude.ai",
  "https://claude.com",
  "https://platform.claude.com",
  "https://console.anthropic.com",
] as const;

/**
 * The unmodified `claude auth login` in a new private profile. Claude Code exchanges the
 * code and keeps the credential; only its printed link and the pasted code are relayed.
 * `HOME` stays unchanged, and no other profile is read or signed out.
 */
function claudeMethod(id: string, flag: string): SetupMethod {
  return {
    id,
    kind: "claude-code",
    interaction: "browser-code",
    browserOrigins: claudeSignInOrigins,
    async signIn(context) {
      const profile = context.accountDirectory;
      await requireFreshProfile("Claude Code", profile);
      const { path } = await checkedCli(
        claudeRule,
        context.binary ?? "claude",
        context.signal,
      );
      const env: NodeJS.ProcessEnv = {
        ...cliEnvironment(),
        ...withoutUpdater,
        CLAUDE_CONFIG_DIR: profile,
        // The link for this computer's browser returns to a local port, which a remote
        // user cannot reach. Opening nothing leaves the printed link, which shows a code.
        BROWSER: "true",
      };
      const status = async () => {
        let signedIn = false;
        const output = await runProcess(path, ["auth", "status", "--json"], {
          env,
          cwd: profile,
          signal: context.signal,
          acceptedExitCodes: [0, 1],
          onExit: (code) => {
            signedIn = code === 0;
          },
        });
        return claudeAccount(output, signedIn);
      };
      if ((await status()).status !== "signed-out")
        throw new DriverError(
          "SETUP_PROFILE_UNSAFE",
          "Claude Code already reports an account for a new profile.",
        );
      await relayTerminalLogin(
        {
          command: path,
          args: ["auth", "login", flag],
          env,
          cwd: profile,
          origins: claudeSignInOrigins,
          codeRejected: /^Invalid code\b/,
        },
        context,
      );
      context.verifying();
      const account = await status();
      if (account.status !== "signed-in")
        throw new DriverError(
          "SETUP_SIGN_IN_FAILED",
          "Claude Code did not verify the new account.",
        );
      return {
        email: account.email ?? null,
        plan: account.subscription ?? account.method ?? "Not reported",
      };
    },
  };
}

export const claudeSignInMethods: readonly SetupMethod[] = [
  claudeMethod("claude-subscription", "--claudeai"),
  claudeMethod("claude-sso", "--sso"),
  claudeMethod("claude-console", "--console"),
];
