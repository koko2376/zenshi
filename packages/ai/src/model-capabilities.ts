/**
 * Production Model Capability & Provider Parameter Compatibility Matrix.
 *
 * Clean-room synthesis of upstream MIT provider rules across Anthropic, OpenAI,
 * Google Gemini, DeepSeek, Qwen/DashScope, Moonshot/Kimi, Z.ai/GLM, xAI, Mistral,
 * Together, Groq, OpenRouter, Ollama, and vLLM so real models work out-of-the-box
 * with zero HTTP 400 parameter rejections and accurate context/output ceilings.
 */

import type { ProtocolDialect, ReasoningEffort } from "./ir.js";

export type GeminiThinkingWireMode = "none" | "budget" | "level";

export type OpenAiChatThinkingFormat =
  | "none"
  | "openai"
  | "deepseek"
  | "zai"
  | "qwen"
  | "openrouter";

export interface ResolvedModelCapabilities {
  readonly contextWindow: number;
  readonly defaultMaxOutputTokens: number;
  readonly maxOutputTokensCeiling: number;
  readonly supportsReasoning: boolean;
  /** Wire thinking control format for `/v1/chat/completions`. */
  readonly openaiThinkingFormat: OpenAiChatThinkingFormat;
  /** Whether `/v1/chat/completions` accepts `reasoning_effort`. */
  readonly openaiSupportsReasoningEffort: boolean;
  /** Whether the GPT generation accepts `xhigh`. Other models have their own wire vocabularies. */
  readonly openaiSupportsXHighEffort: boolean;
  /** Allowed DeepSeek V4 `reasoning_effort` values (`low` supported on Flash; Pro supports `high` | `max`). */
  readonly deepseekSupportsLowEffort: boolean;
  /** Whether `/v1/chat/completions` requires `max_tokens` vs `max_completion_tokens`. */
  readonly openaiMaxTokensField: "max_tokens" | "max_completion_tokens";
  /** Whether assistant tool-call turns require `reasoning_content` replay (DeepSeek V4/R1/Reasoner, Kimi K2.6/K3). */
  readonly openaiRequiresAssistantReasoningContent: boolean;
  /** Whether `/v1/messages` supports `thinking` blocks for this model. */
  readonly anthropicSupportsThinking: boolean;
  /** Whether `/v1/messages` supports `interleaved-thinking-2025-05-14` beta header (budget-thinking Claude 3.7 / 4.0-4.5). */
  readonly anthropicInterleavedThinking: boolean;
  /** Whether `/v1/messages` requires `thinking: { type: "adaptive", display: "summarized" }` + `output_config: { effort }` (Claude 4.6+, 5.x, Fable, Mythos). */
  readonly anthropicAdaptiveThinking: boolean;
  /** Whether `/v1/messages` accepts `temperature` when thinking is inactive (unsupported on Opus 4.7+, Claude 5+, Fable, Mythos). */
  readonly anthropicSupportsTemperature: boolean;
  /** Gemini `thinkingConfig` wire format (`none` for 1.5/2.0-flash, `budget` for 2.5, `level` for 3/4+). */
  readonly geminiThinkingMode: GeminiThinkingWireMode;
  /** Whether Gemini `thinkingLevel` floor is `"MINIMAL"` (Helium / Gemma 4) vs `"LOW"`. */
  readonly geminiSupportsMinimalLevel: boolean;
  /** Whether Gemini 3.6+ / 4+ deprecated `temperature` / `topP` sampling parameters. */
  readonly geminiDeprecatedSampling: boolean;
}

const KNOWN_NON_REASONING_OPENAI_MODEL_RE =
  /(?:^|\/)(?:gpt-3\.5|gpt-4(?:-turbo|o|-0|-1106|-0613|-32k)?(?:-\d{4}-\d{2}-\d{2}|-mini|-latest)?$|gpt-4\.1(?:-mini|-nano)?(?:-\d{4}-\d{2}-\d{2})?$|gpt-4\.5|chatgpt-|deepseek-v3(?:\.\d+)?(?:$|[-_])|deepseek-coder|qwen2\.5|qwen-max|qwen-plus|qwen-turbo|moonshot-v1|glm-4-(?:plus|air|flash)|mistral-(?:small|medium|large)|codestral|llama-3)/i;

const KNOWN_DEEPSEEK_ALWAYS_REASONER_RE = /(?:^|\/)(?:deepseek-reasoner|deepseek-r\d+)/i;
const KNOWN_DEEPSEEK_V4_RE = /(?:^|\/)(?:deepseek-v[4-9]|deepseek-flash)/i;

const KNOWN_NON_THINKING_CLAUDE_RE =
  /(?:^|\/)claude-(?:2|3-(?:opus|sonnet|haiku)|3-5-(?:sonnet|haiku))/i;

const KNOWN_NON_THINKING_GEMINI_RE =
  /(?:^|\/)gemini-(?:1\.0|1\.5|2\.0-(?:flash(?!-thinking)|pro-exp))/i;

const NAMED_GEMINI_FRONTIER_RE =
  /(?:^|\/)gemini(?:-\d+)?[-_](?:neon|carbon|helium|hydrogen|argon)(?:$|[-_. ])/i;

const GROK_EFFORT_CAPABLE_RE =
  /(?:^|\/)grok-(?:3-mini|4\.20-multi-agent|4\.[356])/i;

interface ParsedSemVer {
  readonly major: number;
  readonly minor: number;
}

function stripRoutingVariantSuffix(modelId: string): string {
  return modelId.replace(/:(?:nitro|floor|exacto|online|batch|us)$/i, "");
}

function extractGptVersion(modelId: string): ParsedSemVer | undefined {
  const m = modelId.match(/(?:^|\/)gpt-(\d+)(?:\.(\d+))?/);
  if (!m?.[1]) return undefined;
  const major = Number.parseInt(m[1], 10);
  const rawMinor = m[2] ? Number.parseInt(m[2], 10) : 0;
  return { major, minor: rawMinor >= 1000 ? 0 : rawMinor };
}

interface ParsedClaudeModel {
  readonly family?: "opus" | "sonnet" | "haiku" | "fable" | "mythos";
  readonly major: number;
  readonly minor: number;
}

function extractClaudeModel(modelId: string): ParsedClaudeModel | undefined {
  const clean = modelId.replace(/^~?anthropic\//, "").replace(/^(?:us|eu|global)\.anthropic\./, "");
  const familyFirst = clean.match(
    /claude-(opus|sonnet|haiku|fable|mythos)(?:-(\d+)(?:[.-](\d+))?)?/,
  );
  if (familyFirst?.[1]) {
    const family = familyFirst[1] as ParsedClaudeModel["family"];
    const major = familyFirst[2]
      ? Number.parseInt(familyFirst[2], 10)
      : family === "fable" || family === "mythos"
        ? 5
        : 4;
    const rawMinor = familyFirst[3] ? Number.parseInt(familyFirst[3], 10) : 0;
    return { family, major, minor: rawMinor >= 1000 ? 0 : rawMinor };
  }
  const versionFirst = clean.match(
    /claude-(\d+)(?:[.-](\d+))?(?:-(opus|sonnet|haiku|fable|mythos))?/,
  );
  if (versionFirst?.[1]) {
    const major = Number.parseInt(versionFirst[1], 10);
    const rawMinor = versionFirst[2] ? Number.parseInt(versionFirst[2], 10) : 0;
    const family = versionFirst[3] as ParsedClaudeModel["family"] | undefined;
    return {
      ...(family ? { family } : {}),
      major,
      minor: rawMinor >= 1000 ? 0 : rawMinor,
    };
  }
  return undefined;
}

function extractGeminiVersion(modelId: string): ParsedSemVer | undefined {
  const id = modelId.toLowerCase();
  const m = id.match(/gemini(?:-live)?-(\d+)(?:\.(\d+))?/);
  if (m?.[1]) {
    return {
      major: Number.parseInt(m[1], 10),
      minor: m[2] ? Number.parseInt(m[2], 10) : 0,
    };
  }
  if (NAMED_GEMINI_FRONTIER_RE.test(id)) {
    return { major: 4, minor: 0 };
  }
  return undefined;
}

function usesGeminiThinkingLevel(modelId: string): boolean {
  const id = modelId.toLowerCase();
  const ver = extractGeminiVersion(id);
  return (
    /gemini-3(?:\.\d+)?-(?:pro|flash)/.test(id) ||
    (ver !== undefined && ver.major >= 3) ||
    /(?:^|\/)gemini-[a-z0-9.-]+-latest$/.test(id) ||
    NAMED_GEMINI_FRONTIER_RE.test(id) ||
    /gemma-?4/.test(id)
  );
}

/**
 * Resolve exact context window (in tokens) from model identifier and upstream host,
 * matching authoritative 2026 provider catalogs across DeepSeek V4/Flash (1M),
 * GPT-5.4+/6.x (1.05M), Claude 4.6+/5.x/Fable/Mythos (1M), Gemini 2.5/3/4 (1,048,576),
 * GLM-5.2/5.3 (1,048,576), Kimi K3 (1,048,576), Qwen 3.6+/3.8 (1M), MiniMax M3/M4 (1M),
 * Grok 4-Fast (2M) / 4.20-4.3 (1M) / 4.5-4.7 (500K), and MiMo V2.5/V2.6 / Muse Spark (1M).
 */
export function resolveCatalogContextWindow(modelId: string, baseUrl = ""): number {
  return lookupCatalogContextWindow(modelId, baseUrl) ?? 200_000;
}

/** Leave unmatched limits unknown for reporting, without changing the runtime budget fallback. */
export function lookupCatalogContextWindow(modelId: string, baseUrl = ""): number | undefined {
  const raw = modelId.trim().toLowerCase();
  if (!raw) return undefined;
  const id = stripRoutingVariantSuffix(raw);
  const host = baseUrl.trim().toLowerCase();
  const bare = id.split("/").pop() ?? id;

  // Explicit 1M tag convention (`claude-sonnet-5[1m]`, `*-1m`)
  if (id.includes("[1m]") || /(?:^|[-_])1m(?:$|[-_])/.test(id)) {
    return 1_000_000;
  }

  // 2M-token tier
  if (
    /grok-4-fast/.test(bare) ||
    id === "openrouter/auto" ||
    (bare === "auto" && host.includes("openrouter.ai"))
  ) {
    return 2_000_000;
  }

  // OpenAI GPT family
  const gptVer = extractGptVersion(id);
  if (gptVer !== undefined) {
    if (gptVer.major >= 6) return 1_050_000;
    if (gptVer.major === 5) {
      if (bare.startsWith("gpt-5.1-chat") || bare.includes("-spark")) return 128_000;
      if (bare.startsWith("gpt-5.4-mini") || bare.startsWith("gpt-5.4-nano")) return 400_000;
      if (gptVer.minor >= 4) return 1_050_000;
      return 400_000;
    }
    if (gptVer.major === 4 && gptVer.minor === 1) return 1_047_576;
    return 128_000;
  }

  // Anthropic Claude family (4.6+, 5.x, Fable, Mythos are 1M; older 200K)
  const claude = extractClaudeModel(id);
  if (claude !== undefined || /^~?anthropic\/claude-[a-z]+-latest$/.test(id)) {
    if (
      /^~?anthropic\/claude-[a-z]+-latest$/.test(id) ||
      claude?.family === "fable" ||
      claude?.family === "mythos" ||
      (claude !== undefined && claude.major >= 5) ||
      (claude !== undefined &&
        claude.major === 4 &&
        ((claude.family === "opus" && claude.minor >= 6) ||
          (claude.family === "sonnet" && claude.minor >= 6)))
    ) {
      return 1_000_000;
    }
    return 200_000;
  }

  // Google Gemini & Gemma
  const geminiVer = extractGeminiVersion(id);
  if (
    (geminiVer !== undefined && geminiVer.major >= 3) ||
    /gemini-2\.5/.test(bare) ||
    /gemini-1\.5-pro/.test(bare) ||
    /^gemini-[a-z0-9.-]+-latest$/.test(bare)
  ) {
    return 1_048_576;
  }
  if (/gemma-?4/.test(bare)) return 256_000;
  if (/gemma-?3/.test(bare)) return 131_072;

  // DeepSeek: V4 / V4.1-Flash / deepseek-flash / deepseek-chat / deepseek-reasoner / R2+ are 1M;
  // explicit legacy V3.2 is 65,536; V3 / R1 / Coder are 128,000.
  if (bare.includes("deepseek")) {
    if (/deepseek-v3\.2/.test(bare)) return 65_536;
    if (/deepseek-(?:v3|r1|coder|v2)/.test(bare)) return 128_000;
    const dsV = bare.match(/deepseek-v(\d+)/)?.[1];
    const dsR = bare.match(/deepseek-r(\d+)/)?.[1];
    if (
      (dsV !== undefined && Number.parseInt(dsV, 10) >= 4) ||
      (dsR !== undefined && Number.parseInt(dsR, 10) >= 2) ||
      /^deepseek-(?:flash|chat|reasoner)(?:$|[-_:])/.test(bare)
    ) {
      return 1_000_000;
    }
    return 128_000;
  }

  // Z.AI / GLM: 5.2 (non-free), 5.3+, 6+ are 1,048,576; 5.2:free is 256K; 5/5.1/4.6/4.7 are 204,800
  if (bare.startsWith("glm-")) {
    if (id.endsWith(":free") && bare.startsWith("glm-5.2")) return 256_000;
    const glmVer = bare.match(/^glm-(\d+)(?:\.(\d+))?/);
    const gMaj = glmVer?.[1] ? Number.parseInt(glmVer[1], 10) : 4;
    const gMin = glmVer?.[2] ? Number.parseInt(glmVer[2], 10) : 0;
    if (gMaj >= 6 || (gMaj === 5 && gMin >= 2)) return 1_048_576;
    if (bare.startsWith("glm-4.6v")) return 131_072;
    if (bare.includes("-turbo") || bare.startsWith("glm-4.7-flash")) return 202_752;
    if (gMaj === 5 || (gMaj === 4 && gMin >= 6)) return 204_800;
    return 128_000;
  }

  // Moonshot / Kimi: K3 (non-256k) is 1,048,576; K2.x / kimi-for-coding / k3-256k are 262,144
  if (bare.startsWith("kimi-") || /^k[23](?:$|[.-])/.test(bare) || bare.startsWith("moonshot-")) {
    if ((bare.startsWith("kimi-k3") || /^k3(?:$|[.-])/.test(bare)) && !bare.includes("256k")) {
      return 1_048_576;
    }
    if (bare.startsWith("moonshot-v1-128k")) return 128_000;
    if (bare.startsWith("moonshot-v1")) return 128_000;
    return 262_144;
  }

  // Alibaba / Qwen: 3.6-plus, 3.7-plus -> 1,048,576; 3.8-*, qwen3-coder-plus, qwen4+ -> 1,000,000; qwen3-coder/max -> 262,144
  if (bare.startsWith("qwen")) {
    if (/^qwen3\.[67]-plus/.test(bare)) return 1_048_576;
    if (/^qwen(?:3\.[89]|[4-9])/.test(bare) || bare.startsWith("qwen3-coder-plus")) {
      return 1_000_000;
    }
    if (/^qwen\d*-coder/.test(bare) || bare.startsWith("qwen3-max")) return 262_144;
    return 131_072;
  }

  // MiniMax: M3 / M4+ are 1,000,000; M2.x is 204,800
  if (bare.startsWith("minimax")) {
    const mm = bare.match(/^minimax-m(\d+)/)?.[1];
    if (mm !== undefined && Number.parseInt(mm, 10) >= 3) return 1_000_000;
    return 204_800;
  }

  // xAI Grok: 4.20 / 4.3 -> 1M; 4.5 / 4.6 / 4.7 / build-latest -> 500K; 4 / code-fast / build -> 256K
  if (bare.startsWith("grok-")) {
    if (/^grok-4\.(?:20|3)/.test(bare)) return 1_000_000;
    if (/^grok-4\.[567]/.test(bare) || bare === "grok-build-latest") return 500_000;
    if (bare.startsWith("grok-composer")) return 200_000;
    if (bare.startsWith("grok-4") || bare.startsWith("grok-code-fast") || bare.startsWith("grok-build")) {
      return 256_000;
    }
    return 131_072;
  }

  // Xiaomi MiMo, Meta Muse Spark, Thinking Machines Inkling, NVIDIA Nemotron 3.5, Tencent HY4, Upstage Solar
  if (/^mimo-v2(?:\.[5-9]|-pro)/.test(bare)) return 1_048_576;
  if (bare.startsWith("mimo-v2")) return 262_144;
  if (
    bare.startsWith("muse-spark") ||
    bare.startsWith("inkling") ||
    bare.startsWith("hy4") ||
    bare.startsWith("ergo-1") ||
    bare.startsWith("ox-alpha") ||
    bare.startsWith("x-preview-f")
  ) {
    return 1_048_576;
  }
  if (
    bare.startsWith("nemotron-3.5-lightning") ||
    bare.startsWith("nemotron-3.5-super") ||
    id === "openrouter/fusion"
  ) {
    return 1_000_000;
  }
  if (bare.startsWith("solar-")) {
    if (bare.startsWith("solar-open2")) return 262_144;
    if (bare.startsWith("solar-pro3")) return 131_072;
    if (bare.startsWith("solar-pro2")) return 65_536;
    if (bare.startsWith("solar-mini")) return 32_768;
    return 524_288;
  }
  if (
    bare.startsWith("hy3") ||
    bare.startsWith("laguna-") ||
    bare.startsWith("union-alpha")
  ) {
    return 262_144;
  }

  if (/^(?:o1|o3|o4)/.test(bare)) return 200_000;
  if (
    host.includes("deepseek.com") ||
    host.includes("api.x.ai") ||
    /^(?:llama-|mistral-|codestral|nemotron)/.test(bare)
  ) {
    return 128_000;
  }

  return undefined;
}

/**
 * Infer accurate production capabilities and wire compatibility flags from any
 * model identifier and base URL without manual user parameter tuning.
 */
export function inferModelCapabilities(
  modelId: string,
  baseUrl = "",
  _dialect?: ProtocolDialect,
): ResolvedModelCapabilities {
  const rawId = modelId.trim().toLowerCase();
  const id = stripRoutingVariantSuffix(rawId);
  const bare = id.split("/").pop() ?? id;
  const host = baseUrl.trim().toLowerCase();

  const isOpenRouterHost = host.includes("openrouter.ai");
  const isDeepSeekHost = host.includes("deepseek.com") || bare.includes("deepseek");
  const isMoonshotHost =
    host.includes("api.moonshot.") ||
    host.includes("api.kimi.com") ||
    bare.startsWith("kimi-") ||
    /^k[23](?:$|[.-])/.test(bare) ||
    bare.startsWith("moonshot");
  const isZaiHost =
    host.includes("open.bigmodel.cn") || host.includes("api.z.ai") || bare.startsWith("glm-");
  const isTogetherHost = host.includes("api.together.");
  const isNvidiaHost = host.includes("integrate.api.nvidia.com");
  const isGrokHost =
    host.includes("api.x.ai") || host.includes("grok.com") || bare.startsWith("grok-");
  const isQwenHost =
    host.includes("dashscope") ||
    host.includes("qwencloudapi.com") ||
    host.includes("qianwenaiapi.com") ||
    host.includes("portal.qwen.ai");
  const isLocalEngineHost =
    host.includes(":11434") ||
    host.includes(":1234") ||
    host.includes(":8000") ||
    host.includes("ollama");
  const isCloudflareGateway = host.includes("gateway.ai.cloudflare.com");

  const gptVer = extractGptVersion(id);
  const claude = extractClaudeModel(id);
  const geminiVer = extractGeminiVersion(id);
  const isDeepSeekV4 = KNOWN_DEEPSEEK_V4_RE.test(id);
  const isDeepSeekFlash = /deepseek-(?:v[4-9](?:\.\d+)?-)?flash/.test(bare);
  const isKimiK3 = bare.startsWith("kimi-k3") || /^k3(?:$|[.-])/.test(bare);
  const isKimiK26OrThinking =
    bare.startsWith("kimi-k2.6") || bare.includes("k2-thinking") || bare.startsWith("kimi-for-coding");

  // 1. Context Window Resolution
  const contextWindow = resolveCatalogContextWindow(rawId, host);

  // 2. Default Max Output Tokens & Published Ceiling Resolution
  let defaultMaxOutputTokens = 8_192;
  let maxOutputTokensCeiling = 32_768;

  if (isDeepSeekV4 || /^deepseek-(?:chat|reasoner)(?:$|[-_:])/.test(bare)) {
    defaultMaxOutputTokens = 64_000;
    maxOutputTokensCeiling = 384_000;
  } else if (
    claude?.family === "fable" ||
    claude?.family === "mythos" ||
    (claude !== undefined && claude.major >= 5) ||
    (gptVer !== undefined &&
      (gptVer.major >= 6 ||
        (gptVer.major === 5 &&
          gptVer.minor >= 4 &&
          !bare.startsWith("gpt-5.4-mini") &&
          !bare.startsWith("gpt-5.4-nano"))))
  ) {
    defaultMaxOutputTokens = 128_000;
    maxOutputTokensCeiling = 128_000;
  } else if (isKimiK3) {
    defaultMaxOutputTokens = 65_536;
    maxOutputTokensCeiling = 131_072;
  } else if (
    (geminiVer !== undefined && geminiVer.major >= 3) ||
    /gemini-2\.5/.test(bare) ||
    /^gemini-[a-z0-9.-]+-latest$/.test(bare)
  ) {
    defaultMaxOutputTokens = 65_535;
    maxOutputTokensCeiling = 65_535;
  } else if (
    (claude !== undefined &&
      claude.major === 4 &&
      ((claude.family === "opus" && claude.minor >= 6) ||
        (claude.family === "sonnet" && claude.minor >= 6))) ||
    /^glm-(?:5\.[2-9]|[6-9])/.test(bare)
  ) {
    defaultMaxOutputTokens = 64_000;
    maxOutputTokensCeiling = 128_000;
  } else if (
    (claude !== undefined && claude.major === 4) ||
    KNOWN_DEEPSEEK_ALWAYS_REASONER_RE.test(id) ||
    (gptVer !== undefined && gptVer.major === 5) ||
    /^(?:o3|o4|qwen(?:3\.[5-9]|[4-9])|qwen\d*-coder|glm-5|minimax-m[3-9])/.test(bare)
  ) {
    defaultMaxOutputTokens = 32_000;
    maxOutputTokensCeiling = 64_000;
  } else if (
    (claude !== undefined && claude.major === 3 && claude.minor >= 7) ||
    /^(?:gpt-4\.1|gpt-4o|o1|qwen3|kimi-k2|glm-4)/.test(bare)
  ) {
    defaultMaxOutputTokens = 16_384;
    maxOutputTokensCeiling = 32_768;
  }

  // 3. Anthropic Thinking, Adaptive Display & Beta Compatibility
  const anthropicSupportsThinking = !KNOWN_NON_THINKING_CLAUDE_RE.test(id);
  const anthropicAdaptiveThinking =
    anthropicSupportsThinking &&
    (/^~?anthropic\/claude-[a-z]+-latest$/.test(id) ||
      claude?.family === "fable" ||
      claude?.family === "mythos" ||
      (claude !== undefined && claude.major >= 5) ||
      (claude !== undefined &&
        claude.major === 4 &&
        ((claude.family === "opus" && claude.minor >= 6) ||
          (claude.family === "sonnet" && claude.minor >= 6))) ||
      /^minimax-m[3-9]/.test(bare));
  const anthropicInterleavedThinking =
    anthropicSupportsThinking &&
    !anthropicAdaptiveThinking &&
    ((claude !== undefined &&
      (claude.major >= 4 || (claude.major === 3 && claude.minor >= 7))) ||
      host.includes("api.anthropic.com"));
  const anthropicSupportsTemperature = !(
    claude?.family === "fable" ||
    claude?.family === "mythos" ||
    (claude !== undefined &&
      ((claude.family === "opus" && (claude.major >= 5 || (claude.major === 4 && claude.minor >= 7))) ||
        (claude.family === "sonnet" && claude.major >= 5) ||
        (claude.family === "haiku" &&
          (claude.major > 5 || (claude.major === 5 && claude.minor >= 5)))))
  );

  // 4. Gemini `thinkingConfig` Mode (`none` vs `budget` vs `level`)
  let geminiThinkingMode: GeminiThinkingWireMode = "budget";
  if (KNOWN_NON_THINKING_GEMINI_RE.test(id)) {
    geminiThinkingMode = "none";
  } else if (usesGeminiThinkingLevel(id)) {
    geminiThinkingMode = "level";
  }
  const geminiSupportsMinimalLevel =
    /gemini(?:-4)?-helium/.test(bare) || /gemma-?4/.test(bare);
  const geminiDeprecatedSampling =
    geminiVer !== undefined &&
    (geminiVer.major >= 4 || (geminiVer.major === 3 && geminiVer.minor >= 6));

  // 5. Reasoning Support & OpenAI Chat Wire Thinking Format
  const supportsReasoning =
    isDeepSeekV4 ||
    KNOWN_DEEPSEEK_ALWAYS_REASONER_RE.test(id) ||
    isKimiK3 ||
    GROK_EFFORT_CAPABLE_RE.test(id) ||
    ((id.includes("claude") ? anthropicSupportsThinking : true) &&
      !KNOWN_NON_REASONING_OPENAI_MODEL_RE.test(id) &&
      !KNOWN_NON_THINKING_GEMINI_RE.test(id));

  let openaiThinkingFormat: OpenAiChatThinkingFormat = "openai";
  if (!supportsReasoning) {
    openaiThinkingFormat = "none";
  } else if (isOpenRouterHost) {
    openaiThinkingFormat = "openrouter";
  } else if (isQwenHost && /^qwen(?:3|[4-9])/.test(bare)) {
    openaiThinkingFormat = "qwen";
  } else if (isDeepSeekV4 && !isQwenHost) {
    openaiThinkingFormat = "deepseek";
  } else if (isZaiHost && /^glm-(?:4\.[6-9]|[5-9])/.test(bare)) {
    openaiThinkingFormat = "zai";
  } else if (
    isDeepSeekHost ||
    (isMoonshotHost && !isKimiK3) ||
    isZaiHost ||
    isTogetherHost ||
    isNvidiaHost ||
    (isGrokHost && !GROK_EFFORT_CAPABLE_RE.test(id)) ||
    isQwenHost ||
    isCloudflareGateway ||
    (isLocalEngineHost && !/^minimax-m(?:4|3\.1-flash)(?:$|[-.:])/.test(bare) && !isKimiK3)
  ) {
    openaiThinkingFormat = "none";
  }

  const openaiSupportsReasoningEffort =
    openaiThinkingFormat === "openai" || openaiThinkingFormat === "deepseek";

  const openaiSupportsXHighEffort =
    gptVer !== undefined &&
    (gptVer.major >= 6 || (gptVer.major === 5 && gptVer.minor >= 2));

  const useLegacyMaxTokens =
    !isOpenRouterHost &&
    (isDeepSeekHost ||
      isMoonshotHost ||
      isZaiHost ||
      isTogetherHost ||
      isNvidiaHost ||
      isQwenHost ||
      isCloudflareGateway ||
      isLocalEngineHost ||
      KNOWN_NON_REASONING_OPENAI_MODEL_RE.test(id));

  const openaiRequiresAssistantReasoningContent =
    (isDeepSeekHost && (isDeepSeekV4 || KNOWN_DEEPSEEK_ALWAYS_REASONER_RE.test(id))) ||
    isKimiK3 ||
    isKimiK26OrThinking;

  return {
    contextWindow,
    defaultMaxOutputTokens,
    maxOutputTokensCeiling,
    supportsReasoning,
    openaiThinkingFormat,
    openaiSupportsReasoningEffort,
    openaiSupportsXHighEffort,
    deepseekSupportsLowEffort: isDeepSeekFlash,
    openaiMaxTokensField: useLegacyMaxTokens ? "max_tokens" : "max_completion_tokens",
    openaiRequiresAssistantReasoningContent,
    anthropicSupportsThinking,
    anthropicInterleavedThinking,
    anthropicAdaptiveThinking,
    anthropicSupportsTemperature,
    geminiThinkingMode,
    geminiSupportsMinimalLevel,
    geminiDeprecatedSampling,
  };
}

export const ACTIVE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/** Preserve a supported request, otherwise use the closest lower tier (or the model's floor). */
export function clampReasoningEffort(
  effort: ReasoningEffort,
  supported: readonly ReasoningEffort[],
): ReasoningEffort | undefined {
  if (effort === "none") return undefined;
  const allowed = ACTIVE_EFFORTS.filter((level) => supported.includes(level));
  const index = ACTIVE_EFFORTS.indexOf(effort);
  return allowed.findLast((level) => ACTIVE_EFFORTS.indexOf(level) <= index) ?? allowed[0];
}

/** Apply limits to the concrete wire model on each attempt, never to the routing group or saved selection. */
export function resolveWireEffort(
  effort: ReasoningEffort | undefined,
  endpoint: { model: string; baseUrl: string; reasoningEfforts?: readonly ReasoningEffort[] },
  dialect: ProtocolDialect,
): ReasoningEffort | undefined {
  if (!effort || effort === "none") return effort;
  const declared = endpoint.reasoningEfforts;
  if (Array.isArray(declared)) return clampReasoningEffort(effort, declared);
  const id = stripRoutingVariantSuffix(endpoint.model.trim().toLowerCase());
  const model = id.split("/").pop() ?? id;
  const top = effort === "max" || effort === "xhigh";
  const basic = top ? "high" : effort;
  if (dialect === "gemini" || /^gemini-/.test(model)) {
    return top && /^gemini-(?:4-)?(?:neon|hydrogen|helium)(?:$|[-.:])/.test(model) ? "xhigh" : basic;
  }
  if (KNOWN_DEEPSEEK_V4_RE.test(id)) {
    if (top && !/azure\.com|services\.ai\.azure/i.test(endpoint.baseUrl)) return "max";
    return effort === "low" && /(?:^|-)flash(?:$|[-.:])/.test(model) ? "low" : "high";
  }
  if (/^(?:kimi-)?k3(?:$|[-.:])/.test(model)) return top ? "max" : effort === "medium" ? "high" : effort;
  if (/^glm-5\.[23](?:$|[-.:])/.test(model)) return top ? "max" : model.startsWith("glm-5.2") ? "high" : effort;
  if (/^minimax-m(?:4|3\.1-flash)(?:$|[-.:])/.test(model)) return effort;
  if (dialect === "anthropic-messages" || /^claude-/.test(model)) {
    const claude = extractClaudeModel(id);
    if (effort === "xhigh" && !(claude && (claude.major >= 5 || (claude.major === 4 && claude.minor >= 7)))) return "max";
    return effort;
  }
  if (!top) return effort;
  const gpt = extractGptVersion(id);
  if (gpt) {
    if (/^gpt-(?:5\.6|6(?:\.\d+)?-(?:astra|sol|luna|terra))(?:$|[-.:])/.test(model)) return effort;
    return gpt.major >= 6 || (gpt.major === 5 && gpt.minor >= 2) ? "xhigh" : "high";
  }
  if (/^grok-4\.[6-9](?:$|[-.:])/.test(model)) return "xhigh";
  if (/^(?:o[1-9]|gpt-|grok-|kimi-k2|k2|glm-|qwen|moonshot-|deepseek-|minimax-m[12])/.test(model)) return "high";
  // Custom OpenAI-compatible gateways can publish more levels than the original three.
  return /^(?:https?:\/\/)?(?:[a-z]+\.)?api\.openai\.com(?:\/|$)/i.test(endpoint.baseUrl) ? "high" : effort;
}

/**
 * Fit `maxTokens` safely into `contextWindow` keeping a 15% (min `4096` token)
 * headroom buffer for upstream tokenizer overcounts (e.g. OpenRouter / LiteLLM / vLLM).
 */
export function clampMaxTokensToContextWindow(
  contextWindow: number,
  estimatedInputTokens: number,
  requestedMaxTokens: number,
): number {
  if (contextWindow <= 0 || estimatedInputTokens <= 0) {
    return Math.max(1, requestedMaxTokens);
  }
  const safetyFixed = 4_096;
  const safetyMargin = Math.max(safetyFixed, Math.ceil(estimatedInputTokens * 0.15));
  let room = contextWindow - estimatedInputTokens - safetyMargin;
  if (room < 32_768) {
    room = Math.min(32_768, contextWindow - estimatedInputTokens - safetyFixed);
  }
  if (room <= 256) {
    // Leave overflow detection / auto-compaction to handle truly full windows
    return Math.min(requestedMaxTokens, 1_024);
  }
  return Math.min(requestedMaxTokens, Math.max(1, room));
}

/**
 * Map Zenshi `ReasoningEffort` onto Google Gemini 3/4 discrete `thinkingLevel` wire enum.
 */
export function toGeminiThinkingLevel(
  effort: ReasoningEffort | undefined,
): "LOW" | "MEDIUM" | "HIGH" | "XHIGH" | undefined {
  switch (effort) {
    case "low":
      return "LOW";
    case "medium":
      return "MEDIUM";
    case "xhigh":
      return "XHIGH";
    case "high":
    case "max":
      return "HIGH";
    case "none":
    case undefined:
      return undefined;
  }
}

/**
 * Compute model-calibrated Gemini 2.5 `thinkingBudget` (respecting 24,576 cap on
 * 2.5-Flash and 32,768 cap on 2.5-Pro).
 */
export function resolveGemini25ThinkingBudget(
  modelId: string,
  effort: ReasoningEffort | undefined,
  explicitBudget?: number,
): number | undefined {
  if (explicitBudget !== undefined && explicitBudget >= 0) {
    return Math.floor(explicitBudget);
  }
  const id = modelId.toLowerCase();
  const isFlash = id.includes("flash");
  if (effort === "none") {
    return isFlash ? 0 : undefined;
  }
  if (effort === undefined) return undefined;
  const highCap = isFlash ? 24_576 : 32_768;
  switch (effort) {
    case "low":
      return 2_048;
    case "medium":
      return 8_192;
    case "high":
      return Math.min(16_384, highCap);
    case "max":
      return highCap;
  }
}

const PROVIDER_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /prompt (?:is )?too long/i,
  /prompt exceeds max length/i,
  /(?<![a-z0-9_])request_too_large(?![a-z0-9_])/i,
  /decoded body exceeds \d+ bytes/i,
  /input is too long for requested model/i,
  /exceeds the context window/i,
  /exceeds (?:the )?(?:model'?s )?maximum context length/i,
  /context window exceeded/i,
  /input token count.*exceeds the maximum/i,
  /maximum prompt length is \d+/i,
  /reduce the length of the messages/i,
  /maximum context length is \d+ tokens/i,
  /exceeds (?:the )?maximum allowed input length/i,
  /is longer than the model'?s context length/i,
  /exceeds the available context size/i,
  /greater than the context length/i,
  /context window exceeds limit/i,
  /exceeded model token limit/i,
  /too large for model with \d+ maximum context length/i,
  /configured context size is [\d,]+ tokens/i,
  /model_context_window_exceeded/i,
  /prompt too long; exceeded (?:max )?context length/i,
  /range of input length should be/i,
  /context[_ ]length[_ ]exceeded/i,
  /payload too large/i,
  /request too large/i,
  /token limit exceeded/i,
  /\b413\b.*(?:too large|failed to parse|entity)/i,
];

const NON_OVERFLOW_EXCLUSIONS: readonly RegExp[] = [
  /^(?:Throttling error|ThrottlingException|Service unavailable):/i,
  /\brate[\s_-]?limit/i,
  /\btoo many requests\b/i,
];

/**
 * Detect context-window or payload-size overflow errors across 25+ providers
 * while excluding rate-limit / throttling false positives.
 */
export function isProviderContextOverflowError(text: string): boolean {
  if (!text) return false;
  if (NON_OVERFLOW_EXCLUSIONS.some((re) => re.test(text))) {
    return false;
  }
  return PROVIDER_OVERFLOW_PATTERNS.some((re) => re.test(text));
}
