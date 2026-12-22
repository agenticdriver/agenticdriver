import type {
  ProviderConnectionMethod,
  ProviderDefinition,
} from "./management-types.js";

const existingSession: ProviderConnectionMethod = {
  id: "existing-session",
  label: "Use the existing sign-in on this host",
  description:
    "Use the account the official runtime is already signed in to. Credentials stay with that runtime. Saving settings does not start sign-in or test a model.",
  interaction: "external",
  credentialOwner: "native-runtime",
};
const apiMethods: ProviderConnectionMethod[] = [
  {
    id: "api-key",
    label: "Enter an API key",
    description:
      "Send a key once to this host's private credential store. Stored values are never returned. Model calls use this API connection's billing.",
    interaction: "api-key",
    credentialOwner: "host",
  },
  {
    id: "secret-reference",
    label: "Use a host credential",
    description:
      "Reference an environment variable or private file on this host. Its contents stay on the host.",
    interaction: "secret-reference",
    credentialOwner: "host",
  },
];
const definitions: ProviderDefinition[] = [
  {
    kind: "codex",
    name: "Codex",
    category: "native",
    protocol: "Codex app-server",
    description: "Connect an existing official Codex CLI account.",
    methods: [existingSession],
    requirements:
      "Use the managed Codex copy, or a Codex CLI installed on this host (0.157.0 or newer) that passes AgenticDriver's version checks. Complete its official sign-in first. Select its executable and account directory under Advanced settings when needed.",
    docsUrl: "https://developers.openai.com/codex/cli/",
  },
  {
    kind: "claude-code",
    name: "Claude Code",
    category: "native",
    protocol: "Claude Agent SDK",
    description:
      "Connect Claude Code with an existing sign-in or explicit API billing.",
    methods: [existingSession, ...apiMethods],
    requirements:
      "Use the managed Claude Code copy, or one installed on this host (2.1.282 or newer) that passes AgenticDriver's version checks, with the optional @anthropic-ai/claude-agent-sdk@0.3.282 peer. Choose an existing sign-in or a separate API-key connection; saving does not test a model, and a model listing is not a live execution test. Subscription use in third-party products is subject to the provider's supported integration terms.",
    docsUrl: "https://code.claude.com/docs/en/agent-sdk/overview",
  },
  {
    kind: "antigravity",
    name: "Antigravity",
    category: "native",
    protocol: "Antigravity CLI",
    description:
      "Use an existing Antigravity sign-in for isolated text generation.",
    methods: [existingSession],
    requirements:
      "Requires qualified Antigravity CLI 1.5.1 and Bubblewrap on Linux x64. Native actions are blocked; application tools are unavailable. Existing native credentials stay on this host. Saving does not execute a model.",
    docsUrl: "https://antigravity.google/docs/cli/headless/",
  },
  {
    kind: "gemini-cli",
    name: "Gemini CLI",
    category: "native",
    protocol: "Gemini CLI",
    description: "Connect an existing official Gemini CLI account.",
    methods: [existingSession],
    requirements:
      "Install Gemini CLI and complete its official sign-in on this host first. This adapter cannot currently discover an account model inventory; select an explicit model when running. Antigravity is a separate runtime and is not this connection.",
    docsUrl: "https://geminicli.com/docs/get-started/authentication/",
  },
  {
    kind: "openai",
    name: "OpenAI API",
    category: "api",
    protocol: "OpenAI Responses",
    description: "Connect an OpenAI API account using the Responses protocol.",
    methods: apiMethods,
    docsUrl: "https://platform.openai.com/docs/api-reference/authentication",
  },
  {
    kind: "anthropic",
    name: "Anthropic API",
    category: "api",
    protocol: "Anthropic Messages",
    description:
      "Connect an Anthropic API account using the Messages protocol.",
    methods: apiMethods,
    docsUrl: "https://platform.claude.com/docs/en/api/overview",
  },
  {
    kind: "gemini",
    name: "Gemini API",
    category: "api",
    protocol: "Gemini generateContent",
    description: "Connect a Gemini API account with an API key.",
    methods: apiMethods,
    docsUrl: "https://ai.google.dev/gemini-api/docs/api-key",
  },
  {
    kind: "xai",
    name: "xAI Chat Completions",
    category: "api",
    protocol: "OpenAI Chat Completions",
    description:
      "Connect an xAI API account to use Grok through Chat Completions.",
    methods: apiMethods,
    docsUrl: "https://docs.x.ai/developers/rest-api-reference/inference/chat",
  },
  {
    kind: "xai-responses",
    name: "xAI Responses",
    category: "api",
    protocol: "OpenAI Responses",
    description: "Connect an xAI API account to use Grok through Responses.",
    methods: apiMethods,
    docsUrl:
      "https://docs.x.ai/developers/rest-api-reference/inference/responses",
  },
  {
    kind: "openai-compatible",
    name: "Compatible API or gateway",
    category: "compatible",
    protocol: "OpenAI Chat Completions",
    description:
      "Connect an explicitly chosen compatible endpoint, proxy or gateway.",
    methods: apiMethods,
    requirements:
      "An endpoint URL is required. This connection identifies the gateway account; the gateway controls its own upstream routing, credentials and billing. Configure those policies there before relying on a particular upstream account. No vendor compatibility or model availability is implied by saving a URL.",
  },
];

const claudeSignIn = (
  id: string,
  label: string,
  use: string,
): ProviderConnectionMethod => ({
  id,
  label,
  description: `${use} Open the link Claude Code gives, then paste the code it shows. Claude Code keeps it in a new private profile; the existing sign-in on this host stays unchanged.`,
  interaction: "browser-code",
  credentialOwner: "native-runtime",
});

/** Pure metadata. Does not inspect credentials, start a process or contact a provider. */
export function providerDefinitions(
  options: { ownedSignIn?: boolean } = {},
): ProviderDefinition[] {
  const result = structuredClone(definitions);
  if (options.ownedSignIn) {
    const codex = result.find((p) => p.kind === "codex")!;
    codex.description = "Connect an official Codex CLI account on this host.";
    codex.requirements =
      "Uses the managed Codex copy, or a Codex CLI on this Linux x64 host that passes AgenticDriver's version checks. Device sign-in creates a separate private profile; existing accounts stay unchanged. Your ChatGPT account must allow device-code sign-in.";
    codex.methods.unshift({
      id: "codex-device",
      label: "Add a separate ChatGPT account",
      description:
        "Open the official device page, enter the displayed code, then confirm the verified account. Codex keeps it in a new private profile; the existing sign-in on this host stays unchanged.",
      interaction: "device-code",
      credentialOwner: "native-runtime",
    });
    const claude = result.find((p) => p.kind === "claude-code")!;
    claude.requirements =
      "Uses the managed Claude Code copy, or a Claude Code on this Linux x64 host that passes AgenticDriver's version checks, with the optional @anthropic-ai/claude-agent-sdk@0.3.282 peer. Claude Code signs in to a new private profile and keeps the credentials; existing accounts stay unchanged. Sign in here only on a host you own. Subscription use in third-party products is subject to the provider's supported integration terms.";
    claude.methods.unshift(
      claudeSignIn(
        "claude-subscription",
        "Add a separate Claude account",
        "Uses a Claude subscription.",
      ),
      claudeSignIn(
        "claude-sso",
        "Add a work account with single sign-on",
        "For an organization that manages Claude accounts through SSO.",
      ),
      claudeSignIn(
        "claude-console",
        "Add an Anthropic Console account",
        "Model calls use that organization's API billing, not a subscription.",
      ),
    );
  }
  return result;
}
