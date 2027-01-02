import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BarChart3,
  Bell,
  BookOpen,
  Briefcase,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  Globe,
  Info,
  Keyboard,
  KeyRound,
  LogOut,
  Mic,
  Monitor,
  Moon,
  MousePointerClick,
  Palette,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
  Shield,
  Sparkles,
  Star,
  Sun,
  Terminal,
  Trash2,
  Wrench,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  inferDesktopModelContextWindow,
  MAX_ZOOM_LEVEL,
  MIN_ZOOM_LEVEL,
  resolveExecutionPresetPatch,
  ZOOM_STEP,
  type AppearanceSettings,
  type AppUpdaterState,
  type BillingMode,
  type BrowserViewportPreset,
  type ConversationWidthPreset,
  type DesktopSettings,
  type DiagnosticsExportResult,
  type DiscoveredModelLimit,
  type EndpointTier,
  type ExecutionPolicyMode,
  type ExecutionSettings,
  type ExternalEditorId,
  type FileAccessPolicy,
  type InternetPolicy,
  type LocalUserProfile,
  type MascotCompanionStyle,
  type MemoryRuleTargetId,
  type ModelEndpointConfig,
  type PluginCatalogItem,
  type PluginMascotContract,
  type PluginRegistrySettings,
  type ProjectSettingsOverride,
  type ProjectWorkspace,
  type ProtocolDialect,
  type ProviderKeyEntry,
  type RouteTraceRecord,
  type RoutingConditionRule,
  type RoutingGroupConfig,
  type RoutingPoolConfig,
  type RoutingRuleConditionKind,
  type RoutingStrategy,
  type SessionSummary,
  type SettingsTabId,
  type SubscriptionAccountStatus,
  type SubscriptionVendorId,
  type UpdateChannel,
  type UsageLedgerRollup,
  type UsageLedgerSnapshot,
  type WebSearchBackendMode,
  type WebSearchSettings,
} from "../../../shared/contracts.js";
import { APP_ICON_CATALOG } from "../../lib/app-icons.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { ModelConcurrencyInput, ProviderConnectionEditor } from "./ProviderConnectionEditor.js";
import { isRoutingPaused, keyAllowsModel, resolveWireModel } from "../../../shared/provider-defaults.js";
import { ProviderHeading, ProviderKeyRows } from "./ProviderPauseControls.js";
import { newModelAvailability, setProviderEnabled, setRoutingPause, toggleModelEnabled } from "./provider-pause.js";
import {
  maskApiKey,
  patchConnection,
  patchProvider,
  providerDefaults,
  providerKeyEdits,
  providerKeyPool,
  withConcurrency,
  type ProviderDefaults,
} from "./provider-connection.js";
import { SUPPORTED_LOCALES, useI18n } from "../../lib/i18n.js";
import { formatShortcut, formatShortcutDisplay, isMacPlatform } from "../../lib/shortcuts.js";
import { detectCurrentLiquidVariant, sweepThemeWithLiquid } from "../../lib/liquid-fx.js";
import { applyStudioThemeToRoot } from "../../../shared/theme-presets.js";
import { tokenizeCodeLine } from "../../lib/syntax-highlight.js";
import { usePresence } from "../../lib/use-presence.js";
import {
  computeWcagContrastRatio,
  DARK_THEME_PRESETS,
  LIGHT_THEME_PRESETS,
  normalizeHexColor,
  parseThemeBundleJson,
  resolveActiveThemePreset,
  serializeThemeBundleJson,
} from "../../../shared/theme-presets.js";
import { ModelBrandIcon } from "../common/ModelBrandIcon.js";
import { StudioSelect } from "../common/StudioSelect.js";
import { RouteGraphCanvas } from "../route-graph/RouteGraphCanvas.js";
import { routeGraphGroup } from "../route-graph/route-sources.js";
import { GroupFailoverSwitch, RoutingGroupsCard } from "./RoutingGroupsCard.js";
import { withRoutingEndpoints } from "../../../shared/routing-membership.js";
import { delegationDefault, delegationOptions, eligibleGroups } from "../../lib/delegation.js";
import { SkillsSettingsTab } from "./SkillsSettingsTab.js";
import { McpSettingsTab } from "./McpSettingsTab.js";
import { memoryBuffer, MemoryRuleEditor } from "./memory-rule-editor.js";
import { ProjectSettingsTab } from "./ProjectSettingsTab.js";
import { AboutAppTab } from "./AboutAppTab.js";
import { ComputerUseSettingsTab } from "./ComputerUseSettingsTab.js";
import type {
  ComputerRuntimeSnapshot,
  ComputerUseSettings,
} from "../../../shared/computer-types.js";
import { parseCurlProviderSnippet } from "../../lib/curl-import.js";
import { buildOrderedProviderGroups } from "../../lib/model-grouping.js";
import { providerModelRows, reorderEndpointPriority, reorderRoutingRows } from "../../lib/routing-order.js";
import { RoutingOrderHandle, RoutingOrderRow } from "./RoutingOrderHandle.js";

export interface SettingsViewProps {
  readonly open?: boolean;
  readonly modal?: boolean;
  readonly currentUser?: LocalUserProfile | null;
  readonly onLogout?: () => void;
  readonly client?: ZenshiDesktopClient;
  readonly settings: DesktopSettings;
  readonly projects?: readonly ProjectWorkspace[];
  readonly activeProjectId?: string | null;
  readonly sessions?: readonly SessionSummary[];
  readonly activeSessionId?: string | null;
  readonly initialRouteTraces?: readonly RouteTraceRecord[];
  readonly routeTraces?: readonly RouteTraceRecord[];
  readonly plugins?: readonly PluginCatalogItem[];
  readonly pluginMascots?: readonly PluginMascotContract[];
  readonly activeTab?: SettingsTabId;
  readonly initialTab?: SettingsTabId;
  readonly onTabChange?: (tab: SettingsTabId) => void;
  readonly onSettingsChange?: (next: DesktopSettings) => void;
  readonly onTrySkillInChat?: (slashPrompt: string) => void;
  readonly floatingRouteHudOpen?: boolean;
  readonly onToggleFloatingRouteHud?: () => void;
  readonly updaterState?: AppUpdaterState | null;
  readonly onUpdaterStateChange?: (next: AppUpdaterState) => void;
  readonly computerSnapshot?: ComputerRuntimeSnapshot | null;
  readonly onUpdateComputerSettings?: (patch: Partial<ComputerUseSettings>) => Promise<void> | void;
  readonly onRequestComputerPermissions?: () => Promise<void> | void;
  readonly onRemoveComputerAppApproval?: (appId: string) => Promise<void> | void;
  readonly onStopComputer?: () => Promise<void> | void;
  readonly onRefreshComputerWindows?: () => Promise<number> | void;
  readonly onClose?: () => void;
}

const DIALECT_OPTIONS: readonly ProtocolDialect[] = [
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
  "gemini",
];

const PRIMARY_STRATEGY_IDS: readonly RoutingStrategy[] = [
  "smart",
  "orchestrator",
  "sequential",
  "round-robin",
  "weighted",
];

const STRATEGY_OPTIONS: readonly {
  readonly id: RoutingStrategy;
  readonly zh: string;
  readonly en: string;
}[] = [
  { id: "smart", zh: "智能分级", en: "Smart Tier" },
  { id: "orchestrator", zh: "协同双模", en: "Orchestrator" },
  { id: "fastest", zh: "极速优先", en: "Fastest" },
  { id: "cheapest", zh: "最低成本", en: "Lowest Cost" },
  { id: "context-fit", zh: "窗口自适应", en: "Context Fit" },
  { id: "drain", zh: "订阅优先", en: "Quota Drain" },
  { id: "pace", zh: "余量配速", en: "Quota Pace" },
  { id: "pace-drain", zh: "到期耗尽", en: "Pace-Drain" },
  { id: "free-first", zh: "免费与本地", en: "Free & Local" },
  { id: "free-cheap", zh: "免费低价", en: "Free-Cheap" },
  { id: "sequential", zh: "主备顺序", en: "Sequential" },
  { id: "round-robin", zh: "公平轮询", en: "Round-Robin" },
  { id: "least-used", zh: "最低负载", en: "Least-Used" },
  { id: "weighted", zh: "平滑加权", en: "Weighted" },
  { id: "manual", zh: "手动固定", en: "Manual Pin" },
];

/**
 * Curated first-party model labs, major clouds, official aggregators, and local
 * runtimes (strictly excluding unofficial third-party reseller relays).
 */
const PROVIDER_PRESETS: readonly {
  readonly id: string;
  readonly group: "first-party" | "cloud" | "local";
  readonly label: string;
  readonly dialect: ProtocolDialect;
  readonly baseUrl: string;
  readonly model: string;
  readonly billing: BillingMode;
  readonly tier: EndpointTier;
}[] = [
  { id: "openai", group: "first-party", label: "OpenAI", dialect: "openai-chat", baseUrl: "https://api.openai.com/v1", model: "gpt-5.4", billing: "payg", tier: "flagship" },
  { id: "anthropic", group: "first-party", label: "Anthropic", dialect: "anthropic-messages", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-6", billing: "payg", tier: "flagship" },
  { id: "gemini", group: "first-party", label: "Google Gemini", dialect: "gemini", baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-2.5-pro", billing: "payg", tier: "flagship" },
  { id: "deepseek", group: "first-party", label: "DeepSeek", dialect: "openai-chat", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-v4.1-flash-1214", billing: "payg", tier: "reasoning" },
  { id: "xai", group: "first-party", label: "xAI Grok", dialect: "openai-chat", baseUrl: "https://api.x.ai/v1", model: "grok-4", billing: "payg", tier: "flagship" },
  { id: "moonshot", group: "first-party", label: "Moonshot Kimi", dialect: "openai-chat", baseUrl: "https://api.moonshot.cn/v1", model: "kimi-k2.5", billing: "payg", tier: "flagship" },
  { id: "zhipu", group: "first-party", label: "Zhipu GLM", dialect: "openai-chat", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4.5", billing: "payg", tier: "flagship" },
  { id: "minimax", group: "first-party", label: "MiniMax (CN)", dialect: "anthropic-messages", baseUrl: "https://api.minimaxi.com/anthropic", model: "MiniMax-M2", billing: "payg", tier: "flagship" },
  { id: "minimax-intl", group: "first-party", label: "MiniMax (Global)", dialect: "anthropic-messages", baseUrl: "https://api.minimax.io/anthropic", model: "MiniMax-M2", billing: "payg", tier: "flagship" },
  { id: "dashscope-cn", group: "first-party", label: "Alibaba Qwen (CN)", dialect: "openai-chat", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen3-coder-plus", billing: "payg", tier: "flagship" },
  { id: "dashscope-intl", group: "first-party", label: "Alibaba Qwen (Intl)", dialect: "openai-chat", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", model: "qwen3-coder-plus", billing: "payg", tier: "flagship" },
  { id: "stepfun", group: "first-party", label: "StepFun", dialect: "openai-chat", baseUrl: "https://api.stepfun.ai/step_plan/v1", model: "step-3", billing: "payg", tier: "flagship" },
  { id: "xiaomi-mimo", group: "first-party", label: "Xiaomi MiMo", dialect: "openai-chat", baseUrl: "https://api.xiaomimimo.com/v1", model: "mimo-v2-pro", billing: "payg", tier: "flagship" },
  { id: "mistral", group: "first-party", label: "Mistral AI", dialect: "openai-chat", baseUrl: "https://api.mistral.ai/v1", model: "mistral-large-latest", billing: "payg", tier: "flagship" },
  { id: "nous", group: "first-party", label: "Nous Portal", dialect: "openai-chat", baseUrl: "https://inference-api.nousresearch.com/v1", model: "Hermes-4", billing: "payg", tier: "flagship" },
  { id: "openrouter", group: "cloud", label: "OpenRouter", dialect: "openai-chat", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4.6", billing: "payg", tier: "flagship" },
  { id: "nvidia", group: "cloud", label: "NVIDIA NIM", dialect: "openai-chat", baseUrl: "https://integrate.api.nvidia.com/v1", model: "nvidia/nemotron-3.5-super", billing: "payg", tier: "flagship" },
  { id: "siliconflow", group: "cloud", label: "SiliconFlow", dialect: "openai-chat", baseUrl: "https://api.siliconflow.cn/v1", model: "deepseek-ai/DeepSeek-V3", billing: "payg", tier: "standard" },
  { id: "tencent-tokenhub", group: "cloud", label: "Tencent Cloud", dialect: "openai-chat", baseUrl: "https://api.lkeap.cloud.tencent.com/v1", model: "deepseek-v3", billing: "payg", tier: "standard" },
  { id: "fireworks", group: "cloud", label: "Fireworks AI", dialect: "openai-chat", baseUrl: "https://api.fireworks.ai/inference/v1", model: "accounts/fireworks/models/deepseek-v3", billing: "payg", tier: "fast" },
  { id: "together", group: "cloud", label: "Together AI", dialect: "openai-chat", baseUrl: "https://api.together.xyz/v1", model: "meta-llama/Llama-4-Maverick", billing: "payg", tier: "fast" },
  { id: "groq", group: "cloud", label: "Groq", dialect: "openai-chat", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", billing: "payg", tier: "fast" },
  { id: "vercel-gateway", group: "cloud", label: "Vercel AI Gateway", dialect: "openai-chat", baseUrl: "https://ai-gateway.vercel.sh/v1", model: "anthropic/claude-sonnet-4.6", billing: "payg", tier: "flagship" },
  { id: "huggingface", group: "cloud", label: "Hugging Face", dialect: "openai-chat", baseUrl: "https://router.huggingface.co/v1", model: "Qwen/Qwen3-Coder", billing: "payg", tier: "standard" },
  { id: "nebius", group: "cloud", label: "Nebius", dialect: "openai-chat", baseUrl: "https://api.tokenfactory.nebius.com/v1", model: "deepseek-ai/DeepSeek-V3", billing: "payg", tier: "standard" },
  { id: "ollama", group: "local", label: "Ollama", dialect: "openai-chat", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5-coder:14b", billing: "local", tier: "standard" },
  { id: "lmstudio", group: "local", label: "LM Studio", dialect: "openai-chat", baseUrl: "http://127.0.0.1:1234/v1", model: "local-model", billing: "local", tier: "standard" },
  { id: "custom-relay", group: "local", label: "Custom Endpoint", dialect: "openai-chat", baseUrl: "https://", model: "", billing: "payg", tier: "flagship" },
];

function normalizeProviderUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

function normalizeProviderBrandBase(url: string): string {
  return normalizeProviderUrl(url).replace(/\/(?:v1beta(?:\/openai)?|v1)$/, "");
}

const CONTEXT_WINDOW_PRESETS = [
  { label: "32K", tokens: 32_000 },
  { label: "64K", tokens: 64_000 },
  { label: "128K", tokens: 128_000 },
  { label: "200K", tokens: 200_000 },
  { label: "256K", tokens: 256_000 },
  { label: "400K", tokens: 400_000 },
  { label: "1M", tokens: 1_000_000 },
  { label: "1.05M", tokens: 1_050_000 },
  { label: "2M", tokens: 2_000_000 },
] as const;

function formatContextBadge(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    const rounded = Number.isInteger(millions)
      ? String(millions)
      : millions.toFixed(tokens % 100_000 === 0 ? 1 : 2).replace(/\.?0+$/, "");
    return `${rounded}M`;
  }
  return `${Math.max(1, Math.round(tokens / 1000))}K`;
}

function parseContextWindowInput(raw: string): number | undefined {
  const clean = raw.trim().toLowerCase().replace(/[,_\s]/g, "");
  if (!clean) return undefined;
  const mMatch = clean.match(/^(\d+(?:\.\d+)?)m$/);
  if (mMatch) {
    const val = Math.round(Number.parseFloat(mMatch[1]!) * 1_000_000);
    return Number.isFinite(val) && val >= 1024 ? val : undefined;
  }
  const kMatch = clean.match(/^(\d+(?:\.\d+)?)k$/);
  if (kMatch) {
    const val = Math.round(Number.parseFloat(kMatch[1]!) * 1_000);
    return Number.isFinite(val) && val >= 1024 ? val : undefined;
  }
  if (/^\d+$/.test(clean)) {
    const val = Number.parseInt(clean, 10);
    return Number.isFinite(val) && val >= 1024 ? val : undefined;
  }
  return undefined;
}

function inferModelCapabilityFlags(modelId: string): {
  readonly reasoning: boolean;
  readonly vision: boolean;
  readonly tools: boolean;
} {
  const id = modelId.trim().toLowerCase();
  const reasoning =
    /(?:opus|sonnet|fable|mythos|gpt-[56]|o[134]|deepseek-(?:r|v4|reasoner)|gemini-(?:2\.5|3|4)|qwen3|qwq|glm-(?:4\.[567]|5|6)|kimi-k[23]|grok-[34]|minimax-m[123])/i.test(
      id,
    );
  const vision =
    /(?:claude|gpt-(?:4o|4\.1|[56])|gemini|grok-4|qwen.*vl|qwen3\.[56789]|glm-4\.6v|kimi-k[23]|pixtral|vision|omni)/i.test(
      id,
    );
  const tools = !/(?:whisper|tts|embedding|rerank|moderation)/i.test(id);
  return { reasoning, vision, tools };
}

interface ProviderGroupView {
  readonly key: string;
  readonly presetId?: string;
  readonly title: string;
  readonly isBuiltin: boolean;
  readonly dialect: ProtocolDialect;
  readonly baseUrl: string;
  readonly endpoints: readonly ModelEndpointConfig[];
  readonly defaults: ProviderDefaults;
  readonly keyEntries: readonly ProviderKeyEntry[];
  readonly upstreamModels: readonly string[];
  readonly keySelectionMode: "round-robin" | "sticky-primary";
  readonly hasApiKey: boolean;
  readonly apiKeyMasked?: string;
  readonly anyEnabled: boolean;
  readonly pausedUntil?: number;
  readonly isLocal: boolean;
}

function buildProviderGroups(
  endpoints: readonly ModelEndpointConfig[],
  providerOrder?: readonly string[],
): readonly ProviderGroupView[] {
  const orderedGroups = buildOrderedProviderGroups(endpoints, providerOrder);
  const map = new Map<
    string,
    {
      dialect: ProtocolDialect;
      baseUrl: string;
      list: ModelEndpointConfig[];
    }
  >();

  for (const grp of orderedGroups) {
    const first = grp.endpoints[0];
    if (!first) continue;
    map.set(grp.key, {
      dialect: first.dialect,
      baseUrl: first.baseUrl.trim(),
      list: [...grp.endpoints],
    });
  }

  const groups: ProviderGroupView[] = [];
  for (const [key, entry] of map.entries()) {
    const normUrl = normalizeProviderUrl(entry.baseUrl);
    const normBrandBase = normalizeProviderBrandBase(entry.baseUrl);
    const matchedPreset = PROVIDER_PRESETS.find(
      (p) =>
        p.id !== "custom-relay" &&
        (normalizeProviderUrl(p.baseUrl) === normUrl ||
          normalizeProviderBrandBase(p.baseUrl) === normBrandBase),
    );
    let hostTitle = entry.baseUrl;
    try {
      const parsed = new URL(entry.baseUrl);
      hostTitle = parsed.host;
    } catch {
      hostTitle = entry.baseUrl.replace(/^https?:\/\//i, "").split("/")[0] || "Custom Provider";
    }
    const explicitProviderLabel = entry.list
      .map((e) => e.providerLabel?.trim() ?? "")
      .find((lbl) => lbl.length > 0);
    const legacyCustomLabel = entry.list
      .map((e) => {
        const lbl = e.label.trim();
        return lbl && lbl !== e.model.trim() ? lbl : "";
      })
      .find((lbl) => lbl.length > 0);
    const title = matchedPreset
      ? matchedPreset.label
      : explicitProviderLabel || legacyCustomLabel || hostTitle;

    // Deduplicate model rows inside the provider card (1 row per unique model ID)
    const dedupedEndpoints = providerModelRows(entry.list).map((row) => row[0]!);

    const keyEntries = providerKeyPool(entry.list);
    const defaults = providerDefaults(entry.list);
    const isLocal =
      normUrl.includes("127.0.0.1") ||
      normUrl.includes("localhost") ||
      entry.list.some((e) => e.billing === "local");
    const masked =
      keyEntries.find((k) => k.isPrimary)?.keyMasked ||
      keyEntries[0]?.keyMasked ||
      entry.list.find((e) => e.apiKeyMasked)?.apiKeyMasked;
    const hasApiKey =
      isLocal ||
      keyEntries.some((k) => k.enabled !== false) ||
      entry.list.some((e) => Boolean(e.hasApiKey));
    groups.push({
      key,
      ...(matchedPreset ? { presetId: matchedPreset.id } : {}),
      title,
      isBuiltin: Boolean(matchedPreset),
      dialect: entry.dialect,
      baseUrl: entry.baseUrl,
      endpoints: dedupedEndpoints,
      defaults,
      keyEntries,
      upstreamModels: [...new Set(entry.list.map(resolveWireModel))],
      keySelectionMode: defaults.keySelectionMode ?? "round-robin",
      hasApiKey,
      ...(masked ? { apiKeyMasked: masked } : {}),
      anyEnabled: entry.list.some((e) => e.enabled),
      pausedUntil: entry.list.find((ep) => isRoutingPaused(ep.pausedUntil))?.pausedUntil,
      isLocal,
    });
  }
  return groups;
}

function SwitchRow({
  testId,
  label,
  description,
  checked,
  onChange,
  disabled = false,
}: {
  readonly testId?: string;
  readonly label: string;
  readonly description?: string;
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly disabled?: boolean;
}): React.ReactElement {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3.5">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-zenshi-fg">{label}</div>
        {description ? (
          <p className="mt-0.5 max-w-[60ch] text-xs text-zenshi-muted">{description}</p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        data-testid={testId}
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full px-1 transition-colors duration-150 motion-reduce:transition-none disabled:opacity-50 ${
          checked ? "bg-zenshi-fg" : "bg-[var(--zenshi-switch-off-bg)]"
        }`}
      >
        <span
          className={`inline-block h-5 w-5 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
            checked ? "translate-x-5" : "translate-x-0"
          }`}
        />
      </button>
    </div>
  );
}

function SegmentedPill<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
}: {
  readonly ariaLabel: string;
  readonly value: T;
  readonly options: readonly {
    readonly id: T;
    readonly label: string;
    readonly disabled?: boolean;
    readonly title?: string;
    readonly Icon?: React.ComponentType<{
      readonly className?: string;
      readonly "aria-hidden"?: boolean | "true" | "false";
    }>;
  }[];
  readonly onChange: (next: T) => void;
}): React.ReactElement {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex shrink-0 select-none items-center gap-0.5 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5"
    >
      {options.map((opt) => {
        const active = opt.id === value;
        const OptIcon = opt.Icon;
        return (
          <button
            key={opt.id}
            type="button"
            disabled={opt.disabled}
            title={opt.title}
            aria-pressed={active}
            onClick={() => {
              if (!opt.disabled) onChange(opt.id);
            }}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors duration-150 motion-reduce:transition-none ${
              active
                ? "bg-zenshi-card font-medium text-zenshi-fg"
                : opt.disabled
                  ? "cursor-not-allowed text-zenshi-muted/45"
                  : "text-zenshi-muted hover:text-zenshi-fg"
            }`}
            style={active ? { boxShadow: "var(--zenshi-shadow-sm)" } : undefined}
          >
            {OptIcon ? <OptIcon className="h-3.5 w-3.5" aria-hidden="true" /> : null}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function SeedColorInput({
  ariaLabel,
  value,
  onCommit,
}: {
  readonly ariaLabel: string;
  readonly value: string;
  readonly onCommit: (hex: string) => void;
}): React.ReactElement {
  const cleanHex = value.replace(/^#/, "").toUpperCase();
  const [draft, setDraft] = useState(cleanHex);

  useEffect(() => {
    setDraft(value.replace(/^#/, "").toUpperCase());
  }, [value]);

  return (
    <div className="inline-flex items-center gap-2">
      <label
        className="relative inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md border border-zenshi-border-strong"
        style={{ backgroundColor: value }}
      >
        <input
          type="color"
          aria-label={ariaLabel}
          value={value}
          onChange={(e) => onCommit(e.target.value)}
          className="sr-only"
        />
      </label>
      <div className="inline-flex h-7 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-2 font-mono text-xs text-zenshi-fg">
        <span className="mr-0.5 select-none text-zenshi-muted">#</span>
        <input
          type="text"
          maxLength={6}
          aria-label={`${ariaLabel} hex`}
          value={draft}
          onChange={(e) => {
            const raw = e.target.value.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
            setDraft(raw);
            if (raw.length === 6) {
              const normalized = normalizeHexColor(`#${raw}`);
              if (normalized) onCommit(normalized);
            }
          }}
          onBlur={() => {
            const normalized = normalizeHexColor(`#${draft}`);
            if (normalized) {
              setDraft(normalized.replace(/^#/, ""));
              onCommit(normalized);
            } else {
              setDraft(cleanHex);
            }
          }}
          className="w-16 bg-transparent uppercase text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
        />
      </div>
    </div>
  );
}

export function MemoryWorkspaceSwitcher({
  projects,
  value,
  onChange,
  ariaLabel,
}: {
  readonly projects: readonly ProjectWorkspace[];
  readonly value: string;
  readonly onChange: (projectId: string) => void;
  readonly ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selectedIndex = Math.max(
    0,
    projects.findIndex((p) => p.id === value),
  );
  const selected = projects[selectedIndex] ?? projects[0];

  useEffect(() => {
    setActiveIndex(selectedIndex);
  }, [selectedIndex, open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (projects.length === 0) return null;

  const selectProject = (project?: ProjectWorkspace) => {
    if (project && project.id !== value) onChange(project.id);
    setOpen(false);
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        setActiveIndex((prev) => (prev + 1) % projects.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        setActiveIndex((prev) => (prev - 1 + projects.length) % projects.length);
      }
    } else if (event.key === "Home" && open) {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === "End" && open) {
      event.preventDefault();
      setActiveIndex(projects.length - 1);
    } else if ((event.key === "Enter" || event.key === " ") && open) {
      event.preventDefault();
      selectProject(projects[activeIndex]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        type="button"
        data-testid="memory-workspace-switcher"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={handleTriggerKeyDown}
        className="inline-flex h-8 max-w-[220px] items-center justify-between gap-2 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 text-xs text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
      >
        <span className="truncate">{selected?.name || selected?.path || ""}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-zenshi-muted transition-transform duration-150 motion-reduce:transition-none ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      <div
        role="listbox"
        aria-label={ariaLabel}
        aria-hidden={!open}
        hidden={!open}
        data-testid="memory-workspace-switcher-popover"
        className="absolute left-0 top-full z-40 mt-1 max-h-64 min-w-[220px] max-w-[300px] overflow-y-auto rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1 shadow-[var(--zenshi-shadow-md)]"
      >
        {projects.map((proj, idx) => {
          const isSelected = proj.id === value;
          const isHighlighted = idx === activeIndex;
          return (
            <button
              key={proj.id}
              type="button"
              role="option"
              aria-selected={isSelected}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => selectProject(proj)}
              className={`flex h-8 w-full items-center justify-between gap-2 rounded-md px-2.5 text-left text-xs outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                isSelected
                  ? "bg-[var(--zenshi-fill-subtle)] font-medium text-zenshi-fg"
                  : isHighlighted
                    ? "bg-[var(--zenshi-hover)] text-zenshi-fg"
                    : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              }`}
            >
              <span className="truncate">{proj.name || proj.path}</span>
              {isSelected ? (
                <Check className="h-3.5 w-3.5 shrink-0 text-zenshi-primary" aria-hidden="true" />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function SettingsView({
  open = true,
  modal = true,
  currentUser = null,
  onLogout,
  client,
  settings,
  projects = [],
  activeProjectId = null,
  sessions = [],
  activeSessionId = null,
  initialRouteTraces,
  routeTraces,
  plugins = [],
  pluginMascots = [],
  activeTab: controlledTab,
  initialTab = "general",
  onTabChange,
  onSettingsChange,
  onTrySkillInChat,
  floatingRouteHudOpen = false,
  onToggleFloatingRouteHud,
  updaterState: externalUpdaterState,
  onUpdaterStateChange,
  computerSnapshot = null,
  onUpdateComputerSettings,
  onRequestComputerPermissions,
  onRemoveComputerAppApproval,
  onStopComputer,
  onRefreshComputerWindows,
  onClose,
}: SettingsViewProps): React.ReactElement | null {
  const { t, locale } = useI18n();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const latestSettingsRef = useRef<DesktopSettings>(settings);
  latestSettingsRef.current = settings;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const normalizeTab = (tab: SettingsTabId): SettingsTabId => {
    if (tab === "plugins-registry") return "about";
    return tab;
  };

  const [internalTab, setInternalTab] = useState<SettingsTabId>(
    normalizeTab(controlledTab ?? initialTab),
  );
  const currentTab = normalizeTab(controlledTab ?? internalTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [showAdvancedTopology, setShowAdvancedTopology] = useState(false);

  const setTab = useCallback(
    (next: SettingsTabId) => {
      if (controlledTab === undefined) {
        setInternalTab(next);
      }
      onTabChange?.(next);
    },
    [controlledTab, onTabChange],
  );

  // Modal focus trap + Escape close + focus return
  useEffect(() => {
    if (!open || !modal || typeof document === "undefined") return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      if (ev.key === "Tab" && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (ev.shiftKey && document.activeElement === first) {
          ev.preventDefault();
          last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      previousFocusRef.current?.focus?.();
    };
  }, [open, modal]);

  const [scope, setScope] = useState<"global" | string>("global");
  const [selectedEndpointId, setSelectedEndpointId] = useState<string | null>(
    settings?.routing?.endpoints?.[0]?.id ?? null,
  );
  const [editingApiKey, setEditingApiKey] = useState("");
  const [showApiKeyInput, setShowApiKeyInput] = useState(false);
  const [newEndpointOpen, setNewEndpointOpen] = useState(false);
  const [draftEndpoint, setDraftEndpoint] = useState<{
    label: string;
    dialect: ProtocolDialect;
    baseUrl: string;
    model: string;
    apiKey: string;
    authMode?: "auto" | "api-key" | "bearer" | "oauth";
    headers?: Readonly<Record<string, string>>;
    contextWindow: string;
    tier: EndpointTier;
    billing: BillingMode;
    weight: number;
  }>({
    label: "",
    dialect: "openai-chat",
    baseUrl: "",
    model: "",
    apiKey: "",
    authMode: "auto",
    contextWindow: "",
    tier: "flagship",
    billing: "payg",
    weight: 30,
  });

  const [newAllowCmd, setNewAllowCmd] = useState("");
  const [newDenyCmd, setNewDenyCmd] = useState("");
  const [permSubview, setPermSubview] = useState<"main" | "file" | "command" | "mcp" | "sites">(
    "main",
  );
  const [modelsSubTab, setModelsSubTab] = useState<
    "providers" | "subscriptions" | "defaults" | "routing"
  >("providers");
  const [subscriptions, setSubscriptions] = useState<readonly SubscriptionAccountStatus[]>([]);
  const [loadingSubscriptions, setLoadingSubscriptions] = useState(false);
  const [subNotice, setSubNotice] = useState<{ readonly ok: boolean; readonly text: string } | null>(
    null,
  );
  const [subTokenDrafts, setSubTokenDrafts] = useState<Record<string, string>>({});
  const [subModelDrafts, setSubModelDrafts] = useState<Record<string, string>>({});
  const [subAddMultiMap, setSubAddMultiMap] = useState<Record<string, boolean>>({});
  const [expandedSubVendor, setExpandedSubVendor] = useState<SubscriptionVendorId | null>(null);
  const [themeSyntaxPreviewOpen, setThemeSyntaxPreviewOpen] = useState(false);
  const [darkSyntaxPreviewOpen, setDarkSyntaxPreviewOpen] = useState(false);
  const [themeImportOpen, setThemeImportOpen] = useState(false);
  const [themeImportDraft, setThemeImportDraft] = useState("");
  const [themeImportNotice, setThemeImportNotice] = useState<{
    readonly ok: boolean;
    readonly text: string;
  } | null>(null);
  const [newRuleCondition, setNewRuleCondition] =
    useState<RoutingRuleConditionKind>("code-refactor");
  const [newRuleEndpointId, setNewRuleEndpointId] = useState<string>("");
  const [expandedProviderKeys, setExpandedProviderKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [providerNameDrafts, setProviderNameDrafts] = useState<Record<string, string>>({});
  const [providerKeyDrafts, setProviderKeyDrafts] = useState<Record<string, string>>({});
  const [providerKeyNoteDraft, setProviderKeyNoteDraft] = useState<Record<string, string>>({});
  const [providerNewKeyOpen, setProviderNewKeyOpen] = useState<Record<string, boolean>>({});
  const [providerKeyInlineNotes, setProviderKeyInlineNotes] = useState<Record<string, string>>({});
  const [providerKeyVisible, setProviderKeyVisible] = useState<Record<string, boolean>>({});
  const [providerBaseUrlDrafts, setProviderBaseUrlDrafts] = useState<Record<string, string>>({});
  const [providerAddModelDrafts, setProviderAddModelDrafts] = useState<Record<string, string>>({});
  const [editingCtxEpId, setEditingCtxEpId] = useState<string | null>(null);
  const [ctxCustomDraft, setCtxCustomDraft] = useState<string>("");
  const [copiedKeyToken, setCopiedKeyToken] = useState<string | null>(null);
  const copyFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current) clearTimeout(copyFeedbackTimerRef.current);
    };
  }, []);
  const [probingProviderKey, setProbingProviderKey] = useState<string | null>(null);
  const [providerDiscovery, setProviderDiscovery] = useState<{
    readonly groupKey: string;
    readonly ok: boolean;
    readonly text: string;
    readonly models: readonly string[];
    readonly limits?: Readonly<Record<string, DiscoveredModelLimit>>;
  } | null>(null);
  const [providerDiscoveredSelected, setProviderDiscoveredSelected] = useState<readonly string[]>(
    [],
  );
  const [providerDiscoveredFilter, setProviderDiscoveredFilter] = useState("");
  const [newPluginDir, setNewPluginDir] = useState("");
  const [retryKeywordDraft, setRetryKeywordDraft] = useState("");
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [testingEpId, setTestingEpId] = useState<string | null>(null);
  const [epTestNotice, setEpTestNotice] = useState<{
    readonly ok: boolean;
    readonly text: string;
    readonly discoveredModels?: readonly string[];
    readonly discoveredModelLimits?: Readonly<Record<string, DiscoveredModelLimit>>;
  } | null>(null);
  const [probingDraft, setProbingDraft] = useState(false);
  const [draftProbeNotice, setDraftProbeNotice] = useState<{
    readonly ok: boolean;
    readonly text: string;
    readonly discoveredModels?: readonly string[];
    readonly discoveredModelLimits?: Readonly<Record<string, DiscoveredModelLimit>>;
  } | null>(null);
  const [discoveredFilter, setDiscoveredFilter] = useState("");
  const [selectedDiscoveredModels, setSelectedDiscoveredModels] = useState<readonly string[]>([]);

  // Buffered inspector fields (prevents IPC write on every single keystroke)
  const [inspectorBaseUrl, setInspectorBaseUrl] = useState("");
  const [inspectorModel, setInspectorModel] = useState("");

  // Account profile & password management state
  const [profileDisplayNameDraft, setProfileDisplayNameDraft] = useState(
    currentUser?.displayName ?? settings?.appearance?.displayName ?? "",
  );
  const [selectedSettingsProjectId, setSelectedSettingsProjectId] = useState<string>(
    activeProjectId ?? projects[0]?.id ?? "",
  );
  const [passwordFormOpen, setPasswordFormOpen] = useState(false);
  const [currentPasswordInput, setCurrentPasswordInput] = useState("");
  const [newPasswordInput, setNewPasswordInput] = useState("");
  const [accountNotice, setAccountNotice] = useState<{
    readonly ok: boolean;
    readonly text: string;
  } | null>(null);

  // Memory & Rules editor state
  const [activeMemoryId, setActiveMemoryId] = useState<MemoryRuleTargetId>("user-memory");
  const memoryEditor = useMemo(() => new MemoryRuleEditor(client), [client]);
  const memoryState = React.useSyncExternalStore(
    memoryEditor.subscribe, memoryEditor.snapshot, memoryEditor.snapshot,
  );

  // Persistent Usage Ledger & Activity Heatmap state
  const [usageRange, setUsageRange] = useState<"month" | "7d" | "30d" | "90d" | "all">("month");
  const [usageLedger, setUsageLedger] = useState<UsageLedgerSnapshot | null>(null);
  const [confirmResetLedger, setConfirmResetLedger] = useState(false);
  const [heatmapViewMode, setHeatmapViewMode] = useState<"year" | "month">("year");
  const [heatmapMetric, setHeatmapMetric] = useState<"tokens" | "requests" | "cost">("tokens");
  const [heatmapMonthOffset, setHeatmapMonthOffset] = useState<number>(0);
  const [selectedHeatmapDay, setSelectedHeatmapDay] = useState<string | null>(null);
  const [hoveredHeatmapTip, setHoveredHeatmapTip] = useState<{
    readonly key: string;
    readonly tokens: number;
    readonly requests: number;
    readonly costUsd: number;
    readonly leftPx: number;
    readonly topPx: number;
  } | null>(null);
  const heatmapGridWrapRef = useRef<HTMLDivElement | null>(null);
  const [browserSessionNotice, setBrowserSessionNotice] = useState<string | null>(null);
  const [webSearchKeysOpen, setWebSearchKeysOpen] = useState(false);
  const [webKeyDrafts, setWebKeyDrafts] = useState<Record<string, string>>({});
  const [searxngUrlDraft, setSearxngUrlDraft] = useState(
    settings.webSearch?.searxngUrl ?? "",
  );

  const [localUpdaterState, setLocalUpdaterState] = useState<AppUpdaterState>(() => ({
    currentVersion: "0.1.23",
    channel: "stable",
    feedUrl: "https://github.com/Zenshi-dev/zenshi/releases/latest/download/latest.yml",
    status: "idle",
    isPackaged: false,
    downloadProgressPct: 0,
    runtime: {
      activeVersion: "0.1.23",
      activeEntryPath: null,
      lastKnownGoodVersion: null,
      lastKnownGoodEntryPath: null,
      installedVersions: ["0.1.23"],
      updatedAt: Date.now(),
    },
  }));
  const updaterState = externalUpdaterState ?? localUpdaterState;
  const setUpdaterState = useCallback(
    (
      nextOrUpdater:
        | AppUpdaterState
        | ((prev: AppUpdaterState) => AppUpdaterState),
    ) => {
      if (typeof nextOrUpdater === "function") {
        const computed = nextOrUpdater(externalUpdaterState ?? localUpdaterState);
        setLocalUpdaterState(computed);
        onUpdaterStateChange?.(computed);
      } else {
        setLocalUpdaterState(nextOrUpdater);
        onUpdaterStateChange?.(nextOrUpdater);
      }
    },
    [externalUpdaterState, localUpdaterState, onUpdaterStateChange],
  );
  const [updaterBusy, setUpdaterBusy] = useState(false);
  const [updaterNotice, setUpdaterNotice] = useState<string | null>(null);
  const [diagnosticsResult, setDiagnosticsResult] = useState<DiagnosticsExportResult | null>(null);

  const mergedTraces = initialRouteTraces ?? routeTraces ?? [];

  useEffect(() => {
    if (!saveFeedback) return;
    const timer = setTimeout(() => setSaveFeedback(null), 1500);
    return () => clearTimeout(timer);
  }, [saveFeedback]);

  useEffect(() => {
    setProfileDisplayNameDraft(
      currentUser?.displayName ?? settings?.appearance?.displayName ?? "",
    );
  }, [currentUser?.displayName, settings?.appearance?.displayName]);

  useEffect(() => {
    if (!client || !open) return;
    let disposed = false;
    void client
      .invoke("updater.getState", {})
      .then((state) => {
        if (!disposed) setUpdaterState(state);
      })
      .catch(() => {});
    void client
      .invoke("usage.getLedger", {})
      .then((snap) => {
        if (!disposed) setUsageLedger(snap);
      })
      .catch(() => {});
    const unsubUpdater = client.on("updater:state", (state) => {
      if (!disposed) setUpdaterState(state);
    });
    const unsubUsage = client.on("usage:ledger", (snap) => {
      if (!disposed) setUsageLedger(snap);
    });
    return () => {
      disposed = true;
      unsubUpdater();
      unsubUsage();
    };
  }, [client, open]);

  const activeWorkspaceCwd = useMemo(() => {
    const activeProj = activeProjectId
      ? projects.find((p) => p.id === activeProjectId)
      : projects[0];
    return activeProj?.path;
  }, [activeProjectId, projects]);

  const [memoryWorkspaceId, setMemoryWorkspaceId] = useState<string>(
    () => activeProjectId ?? projects[0]?.id ?? "",
  );
  const memoryWorkspace = projects.find((p) => p.id === memoryWorkspaceId)
    ?? projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const memoryWorkspaceCwd = memoryWorkspace?.path ?? "";
  const hasProjectAgents = !!memoryBuffer(memoryState, memoryWorkspaceCwd, "workspace-agents").file;

  useEffect(() => {
    setMemoryWorkspaceId(memoryWorkspace?.id ?? "");
  }, [memoryWorkspace?.id]);

  useEffect(() => {
    if (!open || currentTab !== "memory-rules") return;
    void memoryEditor.load(memoryWorkspaceCwd);
  }, [open, currentTab, memoryEditor, memoryWorkspaceCwd]);

  const commitSettings = useCallback(
    async (
      next: DesktopSettings,
      patch?: Partial<Omit<DesktopSettings, "schemaVersion">>,
    ): Promise<void> => {
      latestSettingsRef.current = next;
      onSettingsChange?.(next);
      setSaveFeedback(t("settings.saved"));
      if (client) {
        try {
          const updated = await client.invoke("settings.update", {
            patch: patch ?? {
              routing: next.routing,
              execution: next.execution,
              appearance: next.appearance,
              pluginsRegistry: next.pluginsRegistry,
              projectOverrides: next.projectOverrides,
            },
          });
          latestSettingsRef.current = updated;
          onSettingsChange?.(updated);
        } catch {
          // Keep optimistic local state
        }
      }
    },
    [client, onSettingsChange, t],
  );

  const commitRouting = useCallback(
    async (nextRouting: RoutingPoolConfig, pauseChange = false): Promise<void> => {
      const previous = latestSettingsRef.current.routing;
      const nextSettings: DesktopSettings = {
        ...latestSettingsRef.current,
        routing: nextRouting,
      };
      latestSettingsRef.current = nextSettings;
      onSettingsChange?.(nextSettings);
      setSaveFeedback(pauseChange ? null : t("settings.modelsUpdated"));
      if (client) {
        try {
          const persisted = await client.updateRouting(nextRouting);
          if (latestSettingsRef.current.routing !== nextRouting) return;
          const synced: DesktopSettings = { ...latestSettingsRef.current, routing: persisted };
          latestSettingsRef.current = synced;
          onSettingsChange?.(synced);
        } catch {
          if (!pauseChange || latestSettingsRef.current.routing !== nextRouting) return;
          const actual = await client.invoke("router.getConfig", {}).catch(() => previous);
          if (latestSettingsRef.current.routing !== nextRouting) return;
          const restored = { ...latestSettingsRef.current, routing: actual };
          latestSettingsRef.current = restored;
          onSettingsChange?.(restored);
          setSaveFeedback(locale.startsWith("zh") ? "暂停设置未保存" : "Pause settings weren’t saved");
        }
      }
    },
    [client, locale, onSettingsChange, t],
  );

  const updateAppearance = useCallback(
    async (patch: Partial<AppearanceSettings>): Promise<void> => {
      const cur = latestSettingsRef.current;
      const resetCuratedPalette =
        patch.surfacePalette === undefined &&
        (patch.lightThemePreset !== undefined || patch.darkThemePreset !== undefined)
          ? ({ surfacePalette: "default" as const })
          : {};
      const nextAppearance: AppearanceSettings = {
        ...cur.appearance,
        ...resetCuratedPalette,
        ...patch,
      };
      const themeOrPaletteChanged =
        (patch.theme !== undefined && patch.theme !== cur.appearance.theme) ||
        (patch.surfacePalette !== undefined &&
          patch.surfacePalette !== cur.appearance.surfacePalette);

      if (themeOrPaletteChanged && client && typeof window !== "undefined") {
        const sourceVariant = detectCurrentLiquidVariant();
        const prefersDark =
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-color-scheme: dark)").matches;
        const resolvedNext: "light" | "dark" =
          nextAppearance.theme === "dark"
            ? "dark"
            : nextAppearance.theme === "light"
              ? "light"
              : prefersDark
                ? "dark"
                : "light";
        const targetVariant =
          resolvedNext === "dark"
            ? ("dark" as const)
            : nextAppearance.surfacePalette === "sakura"
              ? ("sakura" as const)
              : ("light" as const);
        sweepThemeWithLiquid(
          { clientX: Math.round(window.innerWidth * 0.62), clientY: 168 },
          targetVariant,
          () => {
            void client.applyTheme(nextAppearance.theme);
            if (typeof document !== "undefined") {
              document.documentElement.classList.toggle("dark", resolvedNext === "dark");
              document.documentElement.dataset.theme = resolvedNext;
              document.documentElement.dataset.palette =
                nextAppearance.surfacePalette ?? "default";
              applyStudioThemeToRoot(
                document.documentElement,
                resolvedNext,
                nextAppearance,
              );
            }
          },
          sourceVariant,
        );
      } else if (patch.theme && client) {
        await client.applyTheme(patch.theme);
      }
      if (patch.reducedMotion !== undefined && typeof document !== "undefined") {
        document.documentElement.dataset.reducedMotion = patch.reducedMotion ? "true" : "false";
      }
      if (patch.conversationWidth && typeof document !== "undefined") {
        const colMax = patch.conversationWidth === "full" ? "100%" : patch.conversationWidth;
        document.documentElement.style.setProperty("--zenshi-col-max", colMax);
      }
      await commitSettings({ ...cur, appearance: nextAppearance }, { appearance: nextAppearance });
    },
    [client, commitSettings],
  );

  const updateWebSearch = useCallback(
    async (patch: Partial<WebSearchSettings>): Promise<void> => {
      const cur = latestSettingsRef.current;
      const nextWs: WebSearchSettings = {
        preferredBackend: cur.webSearch?.preferredBackend ?? "auto",
        ...(cur.webSearch ?? {}),
        ...patch,
      };
      await commitSettings({ ...cur, webSearch: nextWs }, { webSearch: nextWs });
    },
    [commitSettings],
  );

  const scopedProjectId = scope === "global" ? null : scope;
  const activeProjectOverride: ProjectSettingsOverride | undefined = scopedProjectId
    ? settings.projectOverrides?.[scopedProjectId]
    : undefined;

  const effectiveExecution: ExecutionSettings = useMemo(() => {
    if (!activeProjectOverride?.execution) return settings.execution;
    return {
      ...settings.execution,
      ...activeProjectOverride.execution,
      commandAllowlist:
        activeProjectOverride.execution.commandAllowlist ?? settings.execution.commandAllowlist,
      commandDenylist:
        activeProjectOverride.execution.commandDenylist ?? settings.execution.commandDenylist,
      pathAllowlist:
        activeProjectOverride.execution.pathAllowlist ?? settings.execution.pathAllowlist ?? [],
      pathDenylist:
        activeProjectOverride.execution.pathDenylist ?? settings.execution.pathDenylist ?? [],
      urlAllowlist:
        activeProjectOverride.execution.urlAllowlist ?? settings.execution.urlAllowlist ?? [],
      urlDenylist:
        activeProjectOverride.execution.urlDenylist ?? settings.execution.urlDenylist ?? [],
      mcpAllowlist:
        activeProjectOverride.execution.mcpAllowlist ?? settings.execution.mcpAllowlist ?? [],
      mcpDenylist:
        activeProjectOverride.execution.mcpDenylist ?? settings.execution.mcpDenylist ?? [],
    };
  }, [settings.execution, activeProjectOverride]);

  const refreshSubscriptions = useCallback(async () => {
    if (!client) return;
    setLoadingSubscriptions(true);
    try {
      const list = await client.invoke("router.detectSubscriptions", {});
      setSubscriptions(list);
    } catch {
      // Ignore detection errors in offline preview
    } finally {
      setLoadingSubscriptions(false);
    }
  }, [client]);

  useEffect(() => {
    if (open && currentTab === "models-routing") {
      void refreshSubscriptions();
    }
  }, [open, currentTab, refreshSubscriptions]);

  const resetProjectPermissionsOverride = useCallback(async (): Promise<void> => {
    if (!scopedProjectId) return;
    const nextOverrides = { ...settings.projectOverrides };
    delete nextOverrides[scopedProjectId];
    onSettingsChange?.({ ...settings, projectOverrides: nextOverrides });
    setSaveFeedback(t("settings.saved"));
    if (client) {
      try {
        const updated = await client.invoke("settings.resetProjectOverride", {
          projectId: scopedProjectId,
        });
        onSettingsChange?.(updated);
      } catch {
        // Keep optimistic reset
      }
    }
  }, [client, onSettingsChange, scopedProjectId, settings, t]);

  const updateExecution = useCallback(
    async (patch: Partial<ExecutionSettings>): Promise<void> => {
      if (!scopedProjectId) {
        const nextExec: ExecutionSettings = { ...settings.execution, ...patch };
        await commitSettings({ ...settings, execution: nextExec }, { execution: nextExec });
        return;
      }
      const nextOverride: ProjectSettingsOverride = {
        ...activeProjectOverride,
        projectId: scopedProjectId,
        execution: { ...activeProjectOverride?.execution, ...patch },
      };
      const nextSettings: DesktopSettings = {
        ...settings,
        projectOverrides: { ...settings.projectOverrides, [scopedProjectId]: nextOverride },
      };
      onSettingsChange?.(nextSettings);
      if (client) {
        try {
          const updated = await client.invoke("settings.updateProjectOverride", {
            override: nextOverride,
          });
          onSettingsChange?.(updated);
        } catch {
          // Keep optimistic override
        }
      }
    },
    [scopedProjectId, activeProjectOverride, settings, commitSettings, client, onSettingsChange],
  );

  const updatePluginsRegistry = useCallback(
    async (patch: Partial<PluginRegistrySettings>): Promise<void> => {
      const nextReg: PluginRegistrySettings = { ...settings.pluginsRegistry, ...patch };
      await commitSettings({ ...settings, pluginsRegistry: nextReg }, { pluginsRegistry: nextReg });
    },
    [settings, commitSettings],
  );

  const activeGroup: RoutingGroupConfig = useMemo(() => {
    const groups = settings?.routing?.groups ?? [];
    const endpoints = settings?.routing?.endpoints ?? [];
    return (
      groups.find((g) => g.id === settings?.routing?.activeGroupId) ??
      groups[0] ?? {
        id: "group/smart-default",
        label: "Smart Auto-Router",
        strategy: "smart",
        endpointIds: endpoints.map((e) => e.id),
      }
    );
  }, [settings?.routing]);

  const selectedEndpoint: ModelEndpointConfig | null = useMemo(() => {
    const endpoints = settings?.routing?.endpoints ?? [];
    return (
      endpoints.find((e) => e.id === selectedEndpointId) ??
      endpoints[0] ??
      null
    );
  }, [settings?.routing?.endpoints, selectedEndpointId]);

  useEffect(() => {
    if (!selectedEndpoint) return;
    setInspectorBaseUrl(selectedEndpoint.baseUrl);
    setInspectorModel(selectedEndpoint.model);
  }, [selectedEndpoint?.id, selectedEndpoint?.baseUrl, selectedEndpoint?.model]);

  const handleTestEndpoint = useCallback(
    async (ep: ModelEndpointConfig): Promise<void> => {
      if (!client) return;
      setTestingEpId(ep.id);
      setEpTestNotice(null);
      try {
        const res = await client.invoke("router.testEndpoint", {
          dialect: ep.dialect,
          baseUrl: ep.baseUrl,
          model: ep.model,
          ...(ep.authMode ? { authMode: ep.authMode } : {}),
          ...(ep.headers ? { headers: ep.headers } : {}),
          billing: ep.billing,
          ...(ep.proxyUrl ? { proxyUrl: ep.proxyUrl } : {}),
          ...(editingApiKey.trim()
            ? { apiKey: editingApiKey.trim() }
            : ep.apiKey
              ? { apiKey: ep.apiKey }
              : {}),
        });
        setEpTestNotice({
          ok: res.ok,
          text: res.message,
          ...(res.discoveredModels && res.discoveredModels.length > 0
            ? { discoveredModels: res.discoveredModels }
            : {}),
          ...(res.discoveredModelLimits ? { discoveredModelLimits: res.discoveredModelLimits } : {}),
        });
        if (res.ok) {
          const matchedLimits = res.discoveredModelLimits?.[ep.model];
          const routing = latestSettingsRef.current.routing;
          const nextEndpoints = routing.endpoints.map((item) =>
            item.id === ep.id
              ? {
                  ...item,
                  health: "healthy" as const,
                  avgTtftMs: res.latencyMs,
                  ...(matchedLimits?.reasoningEfforts ? { reasoningEfforts: matchedLimits.reasoningEfforts } : {}),
                  ...(matchedLimits?.contextWindow !== undefined
                    ? { contextWindow: matchedLimits.contextWindow }
                    : {}),
                  ...(matchedLimits?.maxOutputTokens !== undefined
                    ? { maxOutputTokens: matchedLimits.maxOutputTokens }
                    : {}),
                }
              : item,
          );
          void commitRouting({ ...routing, endpoints: nextEndpoints });
        }
      } catch (err) {
        setEpTestNotice({
          ok: false,
          text: err instanceof Error ? err.message : "Probe failed",
        });
      } finally {
        setTestingEpId(null);
      }
    },
    [client, editingApiKey, commitRouting],
  );

  const handleProbeDraftEndpoint = useCallback(async (): Promise<void> => {
    if (!client || !draftEndpoint.baseUrl.trim()) return;
    setProbingDraft(true);
    setDraftProbeNotice(null);
    setDiscoveredFilter("");
    try {
      const res = await client.invoke("router.testEndpoint", {
        dialect: draftEndpoint.dialect,
        baseUrl: draftEndpoint.baseUrl.trim(),
        model: draftEndpoint.model.trim(),
        ...(draftEndpoint.authMode && draftEndpoint.authMode !== "auto"
          ? { authMode: draftEndpoint.authMode }
          : {}),
        ...(draftEndpoint.headers ? { headers: draftEndpoint.headers } : {}),
        billing: draftEndpoint.billing,
        ...(draftEndpoint.apiKey.trim() ? { apiKey: draftEndpoint.apiKey.trim() } : {}),
      });
      setDraftProbeNotice({
        ok: res.ok,
        text: res.message,
        ...(res.discoveredModels && res.discoveredModels.length > 0
          ? { discoveredModels: res.discoveredModels }
          : {}),
        ...(res.discoveredModelLimits ? { discoveredModelLimits: res.discoveredModelLimits } : {}),
      });
      const models = res.discoveredModels ?? [];
      const firstModel = models[0];
      if (res.ok && firstModel) {
        setSelectedDiscoveredModels((prev) =>
          prev.length > 0 ? prev.filter((id) => models.includes(id)) : [firstModel],
        );
        if (!draftEndpoint.model.trim()) {
          setDraftEndpoint((p) => ({
            ...p,
            model: firstModel,
            label: p.label.trim() || firstModel,
          }));
        }
      } else {
        setSelectedDiscoveredModels([]);
      }
    } catch (err) {
      setDraftProbeNotice({
        ok: false,
        text: err instanceof Error ? err.message : "Probe failed",
      });
    } finally {
      setProbingDraft(false);
    }
  }, [client, draftEndpoint]);

  const handleBatchImportDiscovered = useCallback(() => {
    const urlTrimmed = draftEndpoint.baseUrl.trim();
    if (!urlTrimmed || selectedDiscoveredModels.length === 0) return;
    const cleanKey = draftEndpoint.apiKey.trim();
    const customName = draftEndpoint.label.trim();
    const parsedDraftCtx = parseContextWindowInput(draftEndpoint.contextWindow);
    const isLocal =
      draftEndpoint.billing === "local" ||
      urlTrimmed.includes("127.0.0.1") ||
      urlTrimmed.includes("localhost");
    const targetNorm = `${draftEndpoint.dialect}::${normalizeProviderUrl(urlTrimmed)}`;

    const existingGroupEps = settings.routing.endpoints.filter(
      (ep) => `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}` === targetNorm,
    );
    const preservedLabel =
      existingGroupEps.find((ep) => ep.providerLabel?.trim())?.providerLabel?.trim() ||
      customName ||
      undefined;

    const nextEntries = providerKeyPool(existingGroupEps, cleanKey);
    const keysForModel = providerKeyEdits(providerKeyPool(existingGroupEps), nextEntries);
    const defaults = providerDefaults(existingGroupEps);
    const discoveredLimits = draftProbeNotice?.discoveredModelLimits;
    const updatedExisting = settings.routing.endpoints.map((ep) => {
      if (`${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}` === targetNorm) {
        const lim = discoveredLimits?.[ep.model];
        const matchesImported = selectedDiscoveredModels.includes(ep.model);
        const nextCtx =
          matchesImported && parsedDraftCtx !== undefined
            ? parsedDraftCtx
            : matchesImported && lim?.contextWindow !== undefined && ep.contextWindow === undefined
              ? lim.contextWindow
              : ep.contextWindow;
        return {
          ...ep,
          ...(preservedLabel ? { providerLabel: preservedLabel } : {}),
          ...(nextEntries.length > 0
            ? {
                apiKeyEntries: keysForModel(ep),
                hasApiKey: nextEntries.some((e) => e.enabled !== false),
                health: "healthy" as const,
              }
            : {}),
          ...(nextCtx !== undefined ? { contextWindow: nextCtx } : {}),
          ...(matchesImported && lim?.reasoningEfforts ? { reasoningEfforts: lim.reasoningEfforts } : {}),
          ...(matchesImported && lim?.maxOutputTokens !== undefined
            ? { maxOutputTokens: lim.maxOutputTokens }
            : {}),
        };
      }
      return ep;
    });

    const existingKeys = new Set(
      updatedExisting.map(
        (ep) => `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}::${ep.model.trim().toLowerCase()}`,
      ),
    );

    const createdList: ModelEndpointConfig[] = [];
    for (const modelId of selectedDiscoveredModels) {
      const dedupKey = `${targetNorm}::${modelId.trim().toLowerCase()}`;
      if (existingKeys.has(dedupKey)) continue;
      existingKeys.add(dedupKey);
      const id = `ep-${Math.random().toString(36).slice(2, 9)}`;
      const lim = discoveredLimits?.[modelId];
      const ctxVal = parsedDraftCtx ?? lim?.contextWindow;
      createdList.push({
        id,
        label: modelId,
        ...(preservedLabel ? { providerLabel: preservedLabel } : {}),
        dialect: draftEndpoint.dialect,
        baseUrl: urlTrimmed,
        model: modelId,
        ...defaults,
        ...(cleanKey ? { apiKey: cleanKey, apiKeyMasked: maskApiKey(cleanKey) } : {}),
        ...(nextEntries.length > 0 ? { apiKeyEntries: nextEntries } : {}),
        ...(draftEndpoint.authMode && draftEndpoint.authMode !== "auto"
          ? { authMode: draftEndpoint.authMode }
          : {}),
        ...(draftEndpoint.headers && Object.keys(draftEndpoint.headers).length > 0
          ? { headers: draftEndpoint.headers }
          : {}),
        hasApiKey: Boolean(cleanKey || nextEntries.some((e) => e.enabled !== false)),
        tier: draftEndpoint.tier,
        billing: draftEndpoint.billing,
        priority: updatedExisting.length + createdList.length + 1,
        weight: draftEndpoint.weight,
        ...newModelAvailability(existingGroupEps),
        health: cleanKey || isLocal || nextEntries.length > 0 ? "healthy" : "disabled",
        quotaUsedPct: 0,
        ...(ctxVal !== undefined ? { contextWindow: ctxVal } : {}),
        ...(lim?.reasoningEfforts ? { reasoningEfforts: lim.reasoningEfforts } : {}),
        ...(lim?.maxOutputTokens !== undefined ? { maxOutputTokens: lim.maxOutputTokens } : {}),
      });
    }

    const nextEndpoints = [...updatedExisting, ...createdList];
    if (createdList[0]) {
      setSelectedEndpointId(createdList[0].id);
    }
    setExpandedProviderKeys((prev) => {
      const next = new Set(prev);
      next.add(targetNorm);
      return next;
    });
    setNewEndpointOpen(false);
    setDraftProbeNotice(null);
    setSelectedDiscoveredModels([]);
    setDiscoveredFilter("");
    setDraftEndpoint((prev) => ({
      ...prev,
      label: "",
      baseUrl: "",
      model: "",
      apiKey: "",
      contextWindow: "",
    }));
    void commitRouting(withRoutingEndpoints(settings.routing, nextEndpoints));
  }, [commitRouting, draftEndpoint, draftProbeNotice, selectedDiscoveredModels, settings.routing]);

  const handleCreateEndpoint = (ev: React.FormEvent) => {
    ev.preventDefault();
    const modelTrimmed = draftEndpoint.model.trim();
    const urlTrimmed = draftEndpoint.baseUrl.trim();
    if (!modelTrimmed || !urlTrimmed) return;
    const cleanKey = draftEndpoint.apiKey.trim();
    const customName = draftEndpoint.label.trim();
    const parsedDraftCtx = parseContextWindowInput(draftEndpoint.contextWindow);
    const isLocal =
      draftEndpoint.billing === "local" ||
      urlTrimmed.includes("127.0.0.1") ||
      urlTrimmed.includes("localhost");
    const matchedLim = draftProbeNotice?.discoveredModelLimits?.[modelTrimmed];
    const targetNorm = `${draftEndpoint.dialect}::${normalizeProviderUrl(urlTrimmed)}`;
    const existingGroupEps = settings.routing.endpoints.filter(
      (ep) => `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}` === targetNorm,
    );
    const existingModelEp = existingGroupEps.find(
      (ep) => ep.model.trim().toLowerCase() === modelTrimmed.toLowerCase(),
    );
    const preservedLabel =
      existingGroupEps.find((ep) => ep.providerLabel?.trim())?.providerLabel?.trim() ||
      customName ||
      undefined;

    const mergedPool = providerKeyPool(existingGroupEps, cleanKey);
    const keysForModel = providerKeyEdits(providerKeyPool(existingGroupEps), mergedPool);
    const defaults = providerDefaults(existingGroupEps);

    let nextEndpoints: ModelEndpointConfig[];
    let focusId: string;
    if (existingModelEp) {
      focusId = existingModelEp.id;
      const ctxVal = parsedDraftCtx ?? existingModelEp.contextWindow ?? matchedLim?.contextWindow;
      nextEndpoints = settings.routing.endpoints.map((ep) => {
        if (`${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}` !== targetNorm) return ep;
        const isTargetModel = ep.id === existingModelEp.id;
        return {
          ...ep,
          ...(preservedLabel ? { providerLabel: preservedLabel } : {}),
          ...(mergedPool.length > 0
            ? {
                apiKeyEntries: keysForModel(ep),
                hasApiKey: mergedPool.some((k) => k.enabled !== false),
                health: "healthy" as const,
              }
            : {}),
          ...(isTargetModel && matchedLim?.reasoningEfforts ? { reasoningEfforts: matchedLim.reasoningEfforts } : {}),
          ...(isTargetModel && ctxVal !== undefined ? { contextWindow: ctxVal } : {}),
        };
      });
    } else {
      const id = `ep-${Math.random().toString(36).slice(2, 9)}`;
      focusId = id;
      const ctxVal = parsedDraftCtx ?? matchedLim?.contextWindow;
      const created: ModelEndpointConfig = {
        id,
        label: preservedLabel || modelTrimmed,
        ...(preservedLabel ? { providerLabel: preservedLabel } : {}),
        dialect: draftEndpoint.dialect,
        baseUrl: urlTrimmed,
        model: modelTrimmed,
        ...defaults,
        ...(draftEndpoint.authMode && draftEndpoint.authMode !== "auto"
          ? { authMode: draftEndpoint.authMode }
          : {}),
        ...(draftEndpoint.headers && Object.keys(draftEndpoint.headers).length
          ? { headers: draftEndpoint.headers }
          : {}),
        ...(cleanKey ? { apiKey: cleanKey, apiKeyMasked: maskApiKey(cleanKey) } : {}),
        ...(mergedPool.length > 0 ? { apiKeyEntries: mergedPool } : {}),
        hasApiKey: Boolean(cleanKey || mergedPool.some((k) => k.enabled !== false)),
        tier: draftEndpoint.tier,
        billing: draftEndpoint.billing,
        priority: settings.routing.endpoints.length + 1,
        weight: draftEndpoint.weight,
        ...newModelAvailability(existingGroupEps),
        health: cleanKey || isLocal || mergedPool.length > 0 ? "healthy" : "disabled",
        quotaUsedPct: 0,
        ...(ctxVal !== undefined ? { contextWindow: ctxVal } : {}),
        ...(matchedLim?.reasoningEfforts ? { reasoningEfforts: matchedLim.reasoningEfforts } : {}),
        ...(matchedLim?.maxOutputTokens !== undefined
          ? { maxOutputTokens: matchedLim.maxOutputTokens }
          : {}),
      };
      nextEndpoints = [
        ...settings.routing.endpoints.map((ep) =>
          `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}` === targetNorm
            ? {
                ...ep,
                ...(preservedLabel ? { providerLabel: preservedLabel } : {}),
                ...(mergedPool.length > 0
                  ? {
                      apiKeyEntries: keysForModel(ep),
                      hasApiKey: mergedPool.some((k) => k.enabled !== false),
                    }
                  : {}),
              }
            : ep,
        ),
        created,
      ];
    }

    setSelectedEndpointId(focusId);
    setExpandedProviderKeys((prev) => {
      const next = new Set(prev);
      next.add(targetNorm);
      return next;
    });
    setNewEndpointOpen(false);
    setDraftProbeNotice(null);
    setDraftEndpoint((prev) => ({
      ...prev,
      label: "",
      baseUrl: "",
      model: "",
      apiKey: "",
      contextWindow: "",
    }));
    void commitRouting(withRoutingEndpoints(settings.routing, nextEndpoints));
  };

  const handleDeleteEndpoint = (epId: string) => {
    const nextEndpoints = settings.routing.endpoints.filter((e) => e.id !== epId);
    if (selectedEndpointId === epId) {
      setSelectedEndpointId(nextEndpoints[0]?.id ?? null);
    }
    void commitRouting(withRoutingEndpoints(settings.routing, nextEndpoints));
  };

  const usageStats = useMemo(() => {
    const nowDate = new Date();
    const monthStartKey = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, "0")}-01`;
    const monthStartMs = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1).getTime();

    if (usageLedger && (usageLedger.totals.requests > 0 || Object.keys(usageLedger.byDay).length > 0)) {
      let rollup: UsageLedgerRollup = usageLedger.totals;
      if (usageRange !== "all") {
        const cutoffDate =
          usageRange === "month"
            ? monthStartKey
            : (() => {
                const daysWindow = usageRange === "7d" ? 7 : usageRange === "30d" ? 30 : 90;
                const d = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - (daysWindow - 1));
                return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
              })();
        let requests = 0;
        let errors = 0;
        let inputTokens = 0;
        let outputTokens = 0;
        let cacheReadTokens = 0;
        let cacheWriteTokens = 0;
        let totalTokens = 0;
        let estimatedCostUsd = 0;
        let savedUsd = 0;
        for (const [dayKey, dayRollup] of Object.entries(usageLedger.byDay)) {
          if (dayKey >= cutoffDate) {
            requests += dayRollup.requests;
            errors += dayRollup.errors;
            inputTokens += dayRollup.inputTokens;
            outputTokens += dayRollup.outputTokens;
            cacheReadTokens += dayRollup.cacheReadTokens;
            cacheWriteTokens += dayRollup.cacheWriteTokens;
            totalTokens += dayRollup.totalTokens;
            estimatedCostUsd += dayRollup.estimatedCostUsd;
            savedUsd += dayRollup.savedUsd;
          }
        }
        rollup = {
          requests,
          errors,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          totalTokens,
          estimatedCostUsd,
          savedUsd,
        };
      }
      const cachePct =
        rollup.inputTokens > 0
          ? Math.min(100, Math.round((rollup.cacheReadTokens / rollup.inputTokens) * 100))
          : 0;
      return {
        requestCount: rollup.requests,
        inputTokens: rollup.inputTokens,
        outputTokens: rollup.outputTokens,
        totalTokens: rollup.totalTokens,
        cachePct,
        savedUsd: rollup.savedUsd,
        totalCostUsd: rollup.estimatedCostUsd,
      };
    }

    const cutoffMs =
      usageRange === "all"
        ? 0
        : usageRange === "month"
          ? monthStartMs
          : Date.now() - (usageRange === "7d" ? 7 : usageRange === "30d" ? 30 : 90) * 86_400_000;
    const filteredTraces = mergedTraces.filter((tr) => tr.timestamp >= cutoffMs);
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let savedUsd = 0;
    let totalCostUsd = 0;
    for (const tr of filteredTraces) {
      savedUsd += tr.savedUsd ?? 0;
      if (tr.usage) {
        inputTokens += tr.usage.inputTokens;
        outputTokens += tr.usage.outputTokens;
        cacheReadTokens += tr.usage.cacheReadTokens;
        totalCostUsd += tr.usage.estimatedCostUsd ?? 0;
      }
    }
    for (const s of sessions) {
      if (s.messageCount > 0 && filteredTraces.length === 0 && s.updatedAt >= cutoffMs) {
        inputTokens += s.contextUsedTokens;
        totalCostUsd += s.estimatedCostUsd;
      }
    }
    const cachePct =
      inputTokens > 0 ? Math.min(100, Math.round((cacheReadTokens / inputTokens) * 100)) : 0;
    return {
      requestCount: filteredTraces.length,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      cachePct,
      savedUsd,
      totalCostUsd,
    };
  }, [mergedTraces, sessions, usageLedger, usageRange]);

  const usageHeatmapModel = useMemo(() => {
    const toLocalDayKey = (d: Date): string => {
      const yr = d.getFullYear();
      const mo = String(d.getMonth() + 1).padStart(2, "0");
      const da = String(d.getDate()).padStart(2, "0");
      return `${yr}-${mo}-${da}`;
    };

    const byDay = new Map<
      string,
      { tokens: number; requests: number; costUsd: number }
    >();

    const addDaySample = (
      dayKey: string,
      tokens: number,
      requests: number,
      costUsd: number,
    ) => {
      const prev = byDay.get(dayKey) ?? { tokens: 0, requests: 0, costUsd: 0 };
      byDay.set(dayKey, {
        tokens: prev.tokens + Math.max(0, tokens),
        requests: prev.requests + Math.max(0, requests),
        costUsd: prev.costUsd + Math.max(0, costUsd),
      });
    };

    if (usageLedger && Object.keys(usageLedger.byDay).length > 0) {
      for (const [dayKey, r] of Object.entries(usageLedger.byDay)) {
        addDaySample(dayKey, r.totalTokens, r.requests, r.estimatedCostUsd);
      }
    } else if (mergedTraces.length > 0) {
      for (const tr of mergedTraces) {
        const key = toLocalDayKey(new Date(tr.timestamp));
        const tok = tr.usage ? tr.usage.inputTokens + tr.usage.outputTokens : 0;
        addDaySample(key, tok, 1, tr.usage?.estimatedCostUsd ?? 0);
      }
    } else {
      for (const s of sessions) {
        if (s.messageCount > 0) {
          const key = toLocalDayKey(new Date(s.updatedAt));
          addDaySample(
            key,
            Math.max(s.contextUsedTokens, s.messageCount * 420),
            Math.max(1, Math.ceil(s.messageCount / 2)),
            s.estimatedCostUsd,
          );
        }
      }
    }

    const metricOf = (entry: { tokens: number; requests: number; costUsd: number } | undefined): number => {
      if (!entry) return 0;
      if (heatmapMetric === "requests") return entry.requests;
      if (heatmapMetric === "cost") return entry.costUsd;
      return entry.tokens;
    };

    let peakMetric = 0;
    let peakDayKey = "";
    let activeDays = 0;
    let yearTotalTokens = 0;
    for (const [k, v] of byDay.entries()) {
      const m = metricOf(v);
      if (v.tokens > 0 || v.requests > 0 || v.costUsd > 0) {
        activeDays += 1;
      }
      yearTotalTokens += v.tokens;
      if (m > peakMetric) {
        peakMetric = m;
        peakDayKey = k;
      }
    }

    const levelOf = (val: number): 0 | 1 | 2 | 3 | 4 | 5 => {
      if (val <= 0 || peakMetric <= 0) return 0;
      const bucket = Math.max(1, Math.min(5, Math.ceil((val / peakMetric) * 5)));
      return bucket as 1 | 2 | 3 | 4 | 5;
    };

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayKey = toLocalDayKey(today);

    // Current streak ending today or yesterday
    let streak = 0;
    for (let back = 0; back < 366; back += 1) {
      const probe = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
      const key = toLocalDayKey(probe);
      const sample = byDay.get(key);
      const active = Boolean(sample && (sample.tokens > 0 || sample.requests > 0));
      if (active) {
        streak += 1;
      } else if (back > 0) {
        break;
      }
    }

    // 26-week rolling contribution matrix (~182 days, crisp cell proportions)
    const startSunday = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - 181,
    );
    startSunday.setDate(startSunday.getDate() - startSunday.getDay());
    const totalDays = Math.floor(
      (today.getTime() - startSunday.getTime()) / (24 * 60 * 60 * 1000),
    ) + 1;
    const weekCount = Math.max(1, Math.ceil(totalDays / 7));

    const weeks: Array<{
      readonly weekIndex: number;
      readonly monthLabel: number | null;
      readonly days: Array<{
        readonly key: string;
        readonly inFuture: boolean;
        readonly isToday: boolean;
        readonly level: 0 | 1 | 2 | 3 | 4 | 5;
        readonly tokens: number;
        readonly requests: number;
        readonly costUsd: number;
      }>;
    }> = [];

    let lastLabeledMonth = -1;
    let lastLabeledWeek = -10;
    for (let w = 0; w < weekCount; w += 1) {
      const days: Array<{
        readonly key: string;
        readonly inFuture: boolean;
        readonly isToday: boolean;
        readonly level: 0 | 1 | 2 | 3 | 4 | 5;
        readonly tokens: number;
        readonly requests: number;
        readonly costUsd: number;
      }> = [];
      let monthLabel: number | null = null;
      for (let dow = 0; dow < 7; dow += 1) {
        const cellDate = new Date(
          startSunday.getFullYear(),
          startSunday.getMonth(),
          startSunday.getDate() + w * 7 + dow,
        );
        if (
          monthLabel === null &&
          cellDate.getDate() <= 7 &&
          cellDate.getMonth() !== lastLabeledMonth &&
          w - lastLabeledWeek >= 3 &&
          w <= 50
        ) {
          monthLabel = cellDate.getMonth();
          lastLabeledMonth = cellDate.getMonth();
          lastLabeledWeek = w;
        }
        const key = toLocalDayKey(cellDate);
        const inFuture = cellDate.getTime() > today.getTime();
        const sample = byDay.get(key);
        const val = inFuture ? 0 : metricOf(sample);
        days.push({
          key,
          inFuture,
          isToday: key === todayKey,
          level: inFuture ? 0 : levelOf(val),
          tokens: sample?.tokens ?? 0,
          requests: sample?.requests ?? 0,
          costUsd: sample?.costUsd ?? 0,
        });
      }
      weeks.push({ weekIndex: w, monthLabel, days });
    }

    // Monthly calendar matrix for (today.month + heatmapMonthOffset)
    const targetMonthStart = new Date(
      today.getFullYear(),
      today.getMonth() + heatmapMonthOffset,
      1,
    );
    const targetYear = targetMonthStart.getFullYear();
    const targetMonth = targetMonthStart.getMonth();
    const daysInMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
    const leadingBlanks = targetMonthStart.getDay();

    const monthCells: Array<
      | { readonly kind: "blank"; readonly id: string }
      | {
          readonly kind: "day";
          readonly key: string;
          readonly dayOfMonth: number;
          readonly isToday: boolean;
          readonly inFuture: boolean;
          readonly level: 0 | 1 | 2 | 3 | 4 | 5;
          readonly tokens: number;
          readonly requests: number;
          readonly costUsd: number;
        }
    > = [];
    for (let b = 0; b < leadingBlanks; b += 1) {
      monthCells.push({ kind: "blank", id: `blank-${b}` });
    }
    let monthTotalTokens = 0;
    let monthRequests = 0;
    for (let dayNum = 1; dayNum <= daysInMonth; dayNum += 1) {
      const d = new Date(targetYear, targetMonth, dayNum);
      const key = toLocalDayKey(d);
      const inFuture = d.getTime() > today.getTime();
      const sample = byDay.get(key);
      monthTotalTokens += sample?.tokens ?? 0;
      monthRequests += sample?.requests ?? 0;
      monthCells.push({
        kind: "day",
        key,
        dayOfMonth: dayNum,
        isToday: key === todayKey,
        inFuture,
        level: inFuture ? 0 : levelOf(metricOf(sample)),
        tokens: sample?.tokens ?? 0,
        requests: sample?.requests ?? 0,
        costUsd: sample?.costUsd ?? 0,
      });
    }

    // Classic literature token equivalence readout
    const refTokens = Math.max(usageStats.totalTokens, yearTotalTokens);
    const classics = [
      { zh: "《道德经》", en: "Tao Te Ching", tokens: 7_600 },
      { zh: "《小王子》", en: "The Little Prince", tokens: 27_500 },
      { zh: "《1984》", en: "1984", tokens: 136_000 },
      { zh: "《三体》", en: "The Three-Body Problem", tokens: 202_000 },
      { zh: "《红楼梦》", en: "Dream of the Red Chamber", tokens: 904_000 },
    ] as const;
    const chosenBook =
      refTokens >= 700_000
        ? classics[4]
        : refTokens >= 180_000
          ? classics[3]
          : refTokens >= 95_000
            ? classics[2]
            : refTokens >= 20_000
              ? classics[1]
              : classics[0];
    const bookRatio = refTokens > 0 ? refTokens / chosenBook.tokens : 0;

    return {
      byDay,
      weeks,
      monthCells,
      targetYear,
      targetMonth,
      monthTotalTokens,
      monthRequests,
      todayKey,
      activeDays,
      streak,
      peakMetric,
      peakDayKey,
      chosenBook,
      bookRatio,
    };
  }, [
    heatmapMetric,
    heatmapMonthOffset,
    mergedTraces,
    sessions,
    usageLedger,
    usageStats.totalTokens,
  ]);

  const usageByModelRows = useMemo(() => {
    if (usageLedger && Object.keys(usageLedger.byModel).length > 0) {
      return Object.entries(usageLedger.byModel)
        .map(([model, r]) => ({
          model,
          requests: r.requests,
          inputTokens: r.inputTokens,
          outputTokens: r.outputTokens,
          cachePct:
            r.inputTokens > 0
              ? Math.min(100, Math.round((r.cacheReadTokens / r.inputTokens) * 100))
              : 0,
          costUsd: r.estimatedCostUsd,
        }))
        .sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));
    }
    return [];
  }, [usageLedger]);

  const navGroups = useMemo(
    () => [
      {
        groupLabel: t("settings.group.preferences"),
        items: [
          {
            id: "general" as SettingsTabId,
            label: t("settings.tab.general"),
            keywords: "general layout composer enter queue sleep tray 常规 界面布局 输入框 排队 发送 休眠",
            Icon: Settings,
          },
          {
            id: "appearance-shortcuts" as SettingsTabId,
            label: t("settings.tab.appearance"),
            keywords: "appearance theme dark light language icon width zoom keep work details collapsed 外观 主题 语言 图标 列宽 缩放 保持工作过程折叠 思考 工具调用",
            Icon: Palette,
          },
          {
            id: "voice" as SettingsTabId,
            label: t("settings.tab.voice"),
            keywords: "voice microphone dictation speech whisper 语音 麦克风 听写 转写",
            Icon: Mic,
          },
          {
            id: "shortcuts" as SettingsTabId,
            label: t("settings.tab.shortcuts"),
            keywords: "keyboard shortcuts hotkeys 键盘快捷键",
            Icon: Keyboard,
          },
          {
            id: "notifications" as SettingsTabId,
            label: t("settings.tab.notifications"),
            keywords: "notifications alerts desktop 通知 提醒",
            Icon: Bell,
          },
        ],
      },
      {
        groupLabel: t("settings.group.agent"),
        items: [
          {
            id: "models-routing" as SettingsTabId,
            label: t("settings.tab.models"),
            keywords: "models providers api key endpoint router openai anthropic gemini deepseek openrouter dashscope ollama 模型 服务商 密钥 路由 节点",
            Icon: Cpu,
          },
          {
            id: "skills" as SettingsTabId,
            label: locale.startsWith("zh") ? "技能" : "Skills",
            keywords: "skills capabilities skill.md workflow slash prompts 技能 工作流 提示词",
            Icon: Sparkles,
          },
          {
            id: "mcp-servers" as SettingsTabId,
            label: locale.startsWith("zh") ? "MCP 服务器" : "MCP Servers",
            keywords: "mcp server http stdio mcp.json hub tools protocol 服务器 工具 协议",
            Icon: Plug,
          },
          {
            id: "usage" as SettingsTabId,
            label: t("settings.tab.usage"),
            keywords: "usage tokens cost quota cache 用量 额度 成本 缓存",
            Icon: BarChart3,
          },
          {
            id: "execution-permissions" as SettingsTabId,
            label: t("settings.tab.permissions"),
            keywords: "permissions sandbox allowlist denylist security file terminal mcp network 权限 沙箱 命令 文件 网络 安全",
            Icon: Shield,
          },
          {
            id: "browser" as SettingsTabId,
            label: t("settings.tab.browser"),
            keywords: "browser wireframe viewport 浏览器 框线 视口",
            Icon: Globe,
          },
          {
            id: "computer-use" as SettingsTabId,
            label: locale.startsWith("zh") ? "电脑控制" : "Computer Use",
            keywords: "computer desktop screen control gui pip sound 电脑 桌面 屏幕",
            Icon: MousePointerClick,
          },
          {
            id: "memory-rules" as SettingsTabId,
            label: t("settings.tab.memoryRules"),
            keywords: "memory rules agents.md user.md instructions 记忆 规则 指令",
            Icon: BookOpen,
          },
        ],
      },
      {
        groupLabel: t("settings.group.system"),
        items: [
          {
            id: "about" as SettingsTabId,
            label: t("settings.tab.environment"),
            keywords: "environment runtime updates plugins diagnostics version 运行环境 更新 诊断 插件 版本",
            Icon: Monitor,
          },
          {
            id: "about-app" as SettingsTabId,
            label: locale.startsWith("zh") ? "关于 Zenshi" : "About Zenshi",
            keywords: "about github star open source apache license version updates release notes changelog what's new 关于 我们 开源 仓库 更新日志 版本记录 新功能",
            Icon: Info,
          },
        ],
      },
    ],
    [t],
  );

  const filteredNavGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return navGroups;
    return navGroups
      .map((grp) => ({
        ...grp,
        items: grp.items.filter((item) =>
          `${item.label} ${item.keywords}`.toLowerCase().includes(q),
        ),
      }))
      .filter((grp) => grp.items.length > 0);
  }, [navGroups, searchQuery]);

  const presence = usePresence(open, 150);
  if (!presence.mounted) return null;

  const profileName =
    currentUser?.displayName ||
    currentUser?.username ||
    settings?.appearance?.displayName?.trim() ||
    t("settings.localUser");
  const profileInitial = (profileName[0] ?? "U").toUpperCase();
  const layoutPreset = settings?.appearance?.layoutPreset ?? "engineering";
  const midTurnDefault = settings?.appearance?.midTurnDefault ?? "followUp";
  const sendKey = settings?.appearance?.sendKey ?? "enter";

  const dialogInner = (
    <div
      ref={dialogRef}
      role={modal ? "dialog" : "region"}
      aria-modal={modal ? "true" : undefined}
      aria-label={t("settings.title")}
      data-testid="settings-modal"
      data-state={presence.state}
      onClick={(e) => e.stopPropagation()}
      className={`${modal ? "zenshi-dialog " : ""}flex flex-col overflow-hidden rounded-2xl border border-zenshi-border bg-zenshi-card text-zenshi-fg md:flex-row ${
        modal
          ? "h-full max-h-[708px] min-h-0 w-full max-w-[940px] min-w-0"
          : "h-full w-full"
      }`}
      style={{ boxShadow: modal ? "var(--zenshi-shadow-modal)" : "var(--zenshi-shadow-sm)" }}
    >
      {/* Left Categorized Navigation Rail */}
      <aside className="flex shrink-0 flex-col border-b border-zenshi-border bg-zenshi-bg md:w-60 md:border-r md:border-b-0">
        {/* Search Input */}
        <div className="px-3 pt-3 pb-2">
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-3 h-4 w-4 text-zenshi-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                const q = e.target.value.trim().toLowerCase();
                if (q) {
                  for (const grp of navGroups) {
                    const hit = grp.items.find((it) =>
                      `${it.label} ${it.keywords}`.toLowerCase().includes(q),
                    );
                    if (hit) {
                      if (hit.id === "execution-permissions") {
                        setScope("global");
                        setPermSubview("main");
                      }
                      setTab(hit.id);
                      break;
                    }
                  }
                }
              }}
              placeholder={t("settings.searchPlaceholder")}
              aria-label={t("settings.searchPlaceholder")}
              data-testid="settings-search-input"
              className="h-9 w-full rounded-xl border border-zenshi-border bg-zenshi-card pr-3 pl-9 text-sm text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
            />
          </div>
        </div>

        {/* Navigation Groups */}
        <nav
          aria-label={t("settings.title")}
          className="flex gap-1 overflow-x-auto px-2.5 pb-2 md:flex-1 md:flex-col md:space-y-4 md:overflow-y-auto md:py-2"
        >
          {filteredNavGroups.map((grp) => (
            <div key={grp.groupLabel} className="flex shrink-0 items-center gap-1 md:block md:space-y-0.5">
              <div className="hidden px-2.5 pb-1 text-xs font-semibold uppercase tracking-wider text-zenshi-muted md:block">
                {grp.groupLabel}
              </div>
              {grp.items.map((item) => {
                const active =
                  currentTab === item.id &&
                  !(item.id === "execution-permissions" && scope !== "global");
                const NavIcon = item.Icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.id === "execution-permissions") {
                        setScope("global");
                        setPermSubview("main");
                      }
                      setTab(item.id);
                    }}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex h-9 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors duration-150 md:flex md:w-full motion-reduce:transition-none ${
                      active
                        ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                        : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    }`}
                  >
                    <NavIcon
                      className={`h-4 w-4 shrink-0 ${
                        active ? "text-zenshi-fg" : "text-zenshi-muted"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          ))}

          {projects.length > 0 ? (
            <div className="hidden space-y-0.5 pt-1 md:block">
              <div className="px-2.5 pb-1 text-xs font-semibold uppercase tracking-wider text-zenshi-muted">
                {t("settings.group.workspaces")}
              </div>
              {projects.slice(0, 6).map((proj) => {
                const wsActive =
                  (currentTab === "project" && selectedSettingsProjectId === proj.id) ||
                  (currentTab === "execution-permissions" && scope === proj.id);
                const customLabel = settings.projectOverrides[proj.id]?.customName?.trim() || proj.name;
                return (
                  <button
                    key={proj.id}
                    type="button"
                    aria-current={wsActive ? "page" : undefined}
                    onClick={() => {
                      setSelectedSettingsProjectId(proj.id);
                      setScope(proj.id);
                      setTab("project");
                    }}
                    className={`flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors duration-150 motion-reduce:transition-none ${
                      wsActive
                        ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                        : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    }`}
                  >
                    <Folder
                      className={`h-4 w-4 shrink-0 ${
                        wsActive ? "text-zenshi-fg" : "text-zenshi-muted"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate">{customLabel}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </nav>

        {/* Bottom-Left Anchored Signed-In Account Footer */}
        <div className="hidden items-center justify-between gap-1.5 border-t border-zenshi-border px-2.5 py-2.5 md:flex">
          <button
            type="button"
            onClick={() => setTab("account")}
            aria-current={currentTab === "account" ? "page" : undefined}
            className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-150 motion-reduce:transition-none ${
              currentTab === "account"
                ? "bg-[var(--zenshi-fill-muted)]"
                : "hover:bg-[var(--zenshi-hover)]"
            }`}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <span
                aria-hidden="true"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--zenshi-fill-muted)] text-xs font-semibold text-zenshi-fg"
              >
                {profileInitial}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-zenshi-fg">
                  {profileName}
                </span>
                {currentUser && currentUser.username.toLowerCase() !== profileName.toLowerCase() ? (
                  <span className="block truncate text-xs text-zenshi-muted">
                    @{currentUser.username}
                  </span>
                ) : null}
              </span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
          </button>

          {onLogout ? (
            <button
              type="button"
              onClick={onLogout}
              aria-label={t("onboarding.signOut")}
              title={t("onboarding.signOut")}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-danger motion-reduce:transition-none"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </aside>

      {/* Right Content Sheet */}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-zenshi-card">
        {/* Top-Right Close + Save Feedback Pill */}
        <div className="flex shrink-0 items-center justify-end gap-2 px-6 pt-4 pb-1">
          {saveFeedback ? (
            <span className="rounded-full bg-[var(--zenshi-fill-subtle)] px-2.5 py-0.5 text-[11px] text-zenshi-muted">
              {saveFeedback}
            </span>
          ) : null}
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings"
              title="Close (Esc)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {/* Scrollable Active Section Content */}
        <div data-routing-scroll className="min-h-0 flex-1 overflow-y-auto px-6 pb-8 md:px-8">
          {/* 0. ACCOUNT (`账号`) */}
          {currentTab === "account" ? (
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                  {t("settings.tab.account")}
                </h2>
              </div>

              <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--zenshi-fill-muted)] text-sm font-semibold text-zenshi-fg"
                    >
                      {profileInitial}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-zenshi-fg">
                        {profileName}
                      </div>
                      {currentUser ? (
                        <div className="truncate font-mono text-xs text-zenshi-muted">
                          @{currentUser.username}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {currentUser ? (
                      <button
                        type="button"
                        onClick={() => {
                          setPasswordFormOpen((v) => !v);
                          setAccountNotice(null);
                        }}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                      >
                        <KeyRound className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                        <span>{t("settings.changePassword")}</span>
                      </button>
                    ) : null}
                    {onLogout ? (
                      <button
                        type="button"
                        onClick={onLogout}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-danger-soft)] hover:text-zenshi-danger motion-reduce:transition-none"
                      >
                        <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t("onboarding.signOut")}</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const clean = profileDisplayNameDraft.trim();
                    if (!clean) return;
                    if (client) {
                      void client
                        .invoke("auth.updateProfile", { displayName: clean })
                        .then(() => {
                          onSettingsChange?.({
                            ...settings,
                            appearance: { ...settings.appearance, displayName: clean },
                          });
                          setAccountNotice({
                            ok: true,
                            text: t("settings.displayNameUpdated"),
                          });
                        })
                        .catch((err: unknown) => {
                          setAccountNotice({
                            ok: false,
                            text: err instanceof Error ? err.message : "Update failed",
                          });
                        });
                    } else {
                      void updateAppearance({ displayName: clean });
                    }
                  }}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                >
                  <span className="text-sm font-medium text-zenshi-fg">
                    {t("settings.displayNameTitle")}
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={profileDisplayNameDraft}
                      onChange={(e) => setProfileDisplayNameDraft(e.target.value)}
                      aria-label={t("settings.displayNameTitle")}
                      className="h-8 w-52 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 text-xs text-zenshi-fg"
                    />
                    <button
                      type="submit"
                      disabled={!profileDisplayNameDraft.trim()}
                      className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                    >
                      {t("settings.save")}
                    </button>
                  </div>
                </form>

                {passwordFormOpen && currentUser ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!client || !currentPasswordInput || newPasswordInput.length < 4) return;
                      void client
                        .invoke("auth.updateProfile", {
                          currentPassword: currentPasswordInput,
                          newPassword: newPasswordInput,
                        })
                        .then(() => {
                          setCurrentPasswordInput("");
                          setNewPasswordInput("");
                          setPasswordFormOpen(false);
                          setAccountNotice({
                            ok: true,
                            text: t("settings.passwordUpdated"),
                          });
                        })
                        .catch((err: unknown) => {
                          setAccountNotice({
                            ok: false,
                            text: err instanceof Error ? err.message : "Password update failed",
                          });
                        });
                    }}
                    className="space-y-3 px-4 py-3.5"
                  >
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <input
                        type="password"
                        required
                        value={currentPasswordInput}
                        onChange={(e) => setCurrentPasswordInput(e.target.value)}
                        placeholder={t("settings.currentPassword")}
                        aria-label={t("settings.currentPassword")}
                        className="h-8 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 text-xs text-zenshi-fg"
                      />
                      <input
                        type="password"
                        required
                        minLength={4}
                        value={newPasswordInput}
                        onChange={(e) => setNewPasswordInput(e.target.value)}
                        placeholder={t("settings.newPasswordPlaceholder")}
                        aria-label={t("settings.newPassword")}
                        className="h-8 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 text-xs text-zenshi-fg"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setPasswordFormOpen(false);
                          setCurrentPasswordInput("");
                          setNewPasswordInput("");
                        }}
                        className="inline-flex h-8 items-center rounded-md border border-zenshi-border px-3 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
                      >
                        {t("settings.cancel")}
                      </button>
                      <button
                        type="submit"
                        className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg"
                      >
                        {t("settings.save")}
                      </button>
                    </div>
                  </form>
                ) : null}
              </div>

              {accountNotice ? (
                <div
                  className={`text-xs ${
                    accountNotice.ok ? "text-zenshi-success" : "text-zenshi-danger"
                  }`}
                >
                  {accountNotice.text}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 1. GENERAL (`常规`) */}
          {currentTab === "general" ? (
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                  {t("settings.tab.general")}
                </h2>
              </div>

              {/* Interface Layout Cards (`知识工作` vs `软件工程`) */}
              <div className="space-y-2.5">
                <h3 className="text-[13px] font-medium text-zenshi-fg">
                  {t("settings.general.layoutTitle")}
                </h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {(
                    [
                      {
                        id: "knowledge" as const,
                        title: t("settings.general.knowledgeTitle"),
                        desc: t("settings.general.knowledgeDesc"),
                        Icon: Briefcase,
                      },
                      {
                        id: "engineering" as const,
                        title: t("settings.general.engineeringTitle"),
                        desc: t("settings.general.engineeringDesc"),
                        Icon: Wrench,
                      },
                    ] as const
                  ).map((card) => {
                    const selected = layoutPreset === card.id;
                    const CardIcon = card.Icon;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          void updateAppearance({
                            layoutPreset: card.id,
                            conversationWidth: card.id === "knowledge" ? "760px" : "920px",
                          });
                        }}
                        className={`flex flex-col items-start rounded-xl border px-4 py-3.5 text-left transition-colors duration-150 motion-reduce:transition-none ${
                          selected
                            ? "border-zenshi-border-strong bg-[var(--zenshi-fill-subtle)]"
                            : "border-zenshi-border bg-zenshi-card hover:bg-[var(--zenshi-hover)]"
                        }`}
                      >
                        <CardIcon className="mb-2.5 h-4 w-4 text-zenshi-fg" aria-hidden="true" />
                        <span className="text-[13px] font-medium text-zenshi-fg">{card.title}</span>
                        <span className="mt-1 text-xs leading-relaxed text-zenshi-muted">
                          {card.desc}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Composer Preferences Group (`排队消息` + `发送消息`) */}
              <div className="space-y-2.5">
                <h3 className="text-[13px] font-medium text-zenshi-fg">
                  {t("settings.general.composerSection")}
                </h3>
                <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                    <span className="text-[13px] font-medium text-zenshi-fg">
                      {t("settings.general.queueTitle")}
                    </span>
                    <SegmentedPill
                      ariaLabel={t("settings.general.queueTitle")}
                      value={midTurnDefault}
                      options={[
                        { id: "followUp", label: t("settings.general.queueOptQueue") },
                        { id: "steer", label: t("settings.general.queueOptImmediate") },
                      ]}
                      onChange={(next) => {
                        void updateAppearance({ midTurnDefault: next });
                      }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                    <span className="text-[13px] font-medium text-zenshi-fg">
                      {t("settings.general.sendKeyTitle")}
                    </span>
                    <SegmentedPill
                      ariaLabel={t("settings.general.sendKeyTitle")}
                      value={sendKey}
                      options={[
                        { id: "enter", label: "Enter" },
                        { id: "ctrl-enter", label: isMacPlatform() ? "⌘⏎ (Cmd+Enter)" : "Ctrl+Enter" },
                      ]}
                      onChange={(next) => {
                        void updateAppearance({ sendKey: next });
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Application Switches (`防止休眠`, `保留在菜单栏中`, `自动检查更新`) */}
              <div className="space-y-2.5">
                <h3 className="text-[13px] font-medium text-zenshi-fg">
                  {t("settings.general.appSection")}
                </h3>
                <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                  <SwitchRow
                    label={t("settings.general.preventSleep")}
                    checked={settings.appearance.keepAwake}
                    onChange={(next) => {
                      void updateAppearance({ keepAwake: next });
                    }}
                  />
                  <SwitchRow
                    label={t("settings.general.keepInTray")}
                    checked={settings.appearance.backgroundRun}
                    onChange={(next) => {
                      void updateAppearance({ backgroundRun: next });
                    }}
                  />
                  <SwitchRow
                    label={t("settings.general.autoUpdate")}
                    checked={settings.appearance.autoCheckUpdates ?? true}
                    onChange={(next) => {
                      void updateAppearance({ autoCheckUpdates: next });
                    }}
                  />
                  {/* Non-project default chat directory (#31) */}
                  <div
                    data-testid="settings-default-scratch-dir-row"
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-zenshi-fg">
                        {locale.startsWith("zh")
                          ? "非项目聊天根文件夹"
                          : "Non-project chat root folder"}
                      </div>
                      <div
                        data-testid="settings-default-scratch-dir-value"
                        className="mt-0.5 truncate font-mono text-[11px] text-zenshi-muted"
                        title={
                          settings.appearance.defaultScratchDir?.trim() ||
                          (locale.startsWith("zh") ? "文档/Zenshi/Scratch" : "Documents/Zenshi/Scratch")
                        }
                      >
                        {settings.appearance.defaultScratchDir?.trim() ||
                          (locale.startsWith("zh") ? "文档/Zenshi/Scratch" : "Documents/Zenshi/Scratch")}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {settings.appearance.defaultScratchDir?.trim() ? (
                        <button
                          type="button"
                          data-testid="settings-reset-scratch-dir-btn"
                          onClick={() => {
                            void updateAppearance({ defaultScratchDir: "" });
                          }}
                          className="inline-flex h-8 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-muted transition-colors hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                        >
                          {locale.startsWith("zh") ? "重置" : "Reset"}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        data-testid="settings-change-scratch-dir-btn"
                        onClick={() => {
                          if (!client) return;
                          void client
                            .invoke("projects.pickDirectory", {})
                            .then((res) => {
                              if (res.path) {
                                void updateAppearance({ defaultScratchDir: res.path });
                              }
                            })
                            .catch(() => {});
                        }}
                        className="inline-flex h-8 items-center rounded-md border border-zenshi-border-strong bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg transition-colors hover:bg-[var(--zenshi-hover)]"
                      >
                        {locale.startsWith("zh") ? "更改" : "Change"}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* External Editor & Zed ACP Integration */}
              <div className="space-y-2.5">
                <h3 className="text-[13px] font-medium text-zenshi-fg">
                  {t("settings.editorZedTitle")}
                </h3>
                <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                    <span className="text-[13px] font-medium text-zenshi-fg">
                      {t("settings.preferredExternalEditor")}
                    </span>
                    <SegmentedPill<ExternalEditorId>
                      ariaLabel={t("settings.preferredExternalEditor")}
                      value={settings.appearance.preferredExternalEditor ?? "zed"}
                      options={[
                        { id: "zed", label: "Zed" },
                        { id: "vscode", label: "VS Code" },
                        { id: "system", label: t("settings.theme.system") },
                      ]}
                      onChange={(next) => {
                        void updateAppearance({ preferredExternalEditor: next });
                      }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                    <span className="text-[13px] font-medium text-zenshi-fg">
                      Zed ACP (`zenshi --mode acp`)
                    </span>
                    <button
                      type="button"
                      data-testid="copy-zed-acp-config"
                      onClick={() => {
                        const zedAcpJson = JSON.stringify(
                          {
                            agent_servers: {
                              Zenshi: {
                                command: "zenshi",
                                args: ["--mode", "acp"],
                              },
                            },
                          },
                          null,
                          2,
                        );
                        if (typeof navigator !== "undefined" && navigator.clipboard) {
                          void navigator.clipboard.writeText(zedAcpJson);
                        }
                        setSaveFeedback(t("settings.copiedZedConfig"));
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                    >
                      <Terminal className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      <span>{t("settings.copyZedConfig")}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {/* 2. APPEARANCE (`外观`) */}
          {currentTab === "appearance-shortcuts" ? (
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                  {t("settings.tab.appearance")}
                </h2>
              </div>

              <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                {/* Theme Mode (`浅色` | `深色` | `跟随系统`) */}
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <span className="text-[13px] font-medium text-zenshi-fg">
                    {t("settings.theme.label")}
                  </span>
                  <SegmentedPill<"light" | "dark" | "system">
                    ariaLabel={t("settings.theme.label")}
                    value={settings.appearance.theme}
                    options={[
                      { id: "light", label: t("settings.theme.light"), Icon: Sun },
                      { id: "dark", label: t("settings.theme.dark"), Icon: Moon },
                      { id: "system", label: t("settings.theme.system"), Icon: Monitor },
                    ]}
                    onChange={(next) => {
                      void updateAppearance({ theme: next });
                    }}
                  />
                </div>

                {/* Contrast (`默认` | `高`) */}
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <span className="text-[13px] font-medium text-zenshi-fg">
                    {locale.startsWith("zh") ? "对比度" : "Contrast"}
                  </span>
                  <SegmentedPill<"default" | "high">
                    ariaLabel={locale.startsWith("zh") ? "对比度" : "Contrast"}
                    value={settings.appearance.strongContrast ? "high" : "default"}
                    options={[
                      { id: "default", label: locale.startsWith("zh") ? "默认" : "Default" },
                      { id: "high", label: locale.startsWith("zh") ? "高" : "High" },
                    ]}
                    onChange={(next) => {
                      void updateAppearance({ strongContrast: next === "high" });
                    }}
                  />
                </div>

                {/* Colorblind-Safe Diff Palette */}
                <SwitchRow
                  label={locale.startsWith("zh") ? "色觉辅助" : "Colorblind Palette"}
                  checked={settings.appearance.daltonized === true}
                  onChange={(next) => {
                    void updateAppearance({ daltonized: next });
                  }}
                />

                {/* Interface Language */}
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <span className="text-[13px] font-medium text-zenshi-fg">
                    {t("settings.language.label")}
                  </span>
                  <StudioSelect<string>
                    ariaLabel={t("settings.language.label")}
                    value={settings.appearance.locale ?? "system"}
                    options={[
                      { value: "system", label: t("settings.language.system") },
                      ...SUPPORTED_LOCALES.map((loc) => ({
                        value: loc.code,
                        label: loc.nativeName,
                      })),
                    ]}
                    onChange={(next) => {
                      void updateAppearance({
                        locale: next as AppearanceSettings["locale"],
                      });
                    }}
                  />
                </div>

                {/* Conversation Width */}
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <span className="text-[13px] font-medium text-zenshi-fg">
                    {t("settings.width.label")}
                  </span>
                  <SegmentedPill<ConversationWidthPreset>
                    ariaLabel={t("settings.width.label")}
                    value={settings.appearance.conversationWidth}
                    options={[
                      { id: "760px", label: t("settings.widthStandard") },
                      { id: "920px", label: t("settings.widthWide") },
                      { id: "full", label: t("settings.widthFull") },
                    ]}
                    onChange={(next) => {
                      void updateAppearance({ conversationWidth: next });
                    }}
                  />
                </div>

                <SwitchRow
                  testId="settings-keep-work-collapsed"
                  label={locale.startsWith("zh") ? "保持工作过程折叠" : "Keep work details collapsed"}
                  description={locale.startsWith("zh")
                    ? "将思考和工具调用收在一行，回复正文照常显示。"
                    : "Group thinking and tool calls into one row while keeping the reply visible."}
                  checked={settings.appearance.keepWorkCollapsed === true}
                  onChange={(next) => {
                    void updateAppearance({ keepWorkCollapsed: next });
                  }}
                />

                {/* Interface Zoom */}
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <span className="text-[13px] font-medium text-zenshi-fg">
                    {t("settings.interfaceZoom")}
                  </span>
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={settings.appearance.zoomLevel <= MIN_ZOOM_LEVEL}
                      aria-label="Zoom out"
                      onClick={() => {
                        const next = Math.max(
                          MIN_ZOOM_LEVEL,
                          Number((settings.appearance.zoomLevel - ZOOM_STEP).toFixed(2)),
                        );
                        void updateAppearance({ zoomLevel: next });
                      }}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zenshi-border bg-zenshi-bg text-zenshi-fg hover:bg-[var(--zenshi-hover)] disabled:opacity-45"
                    >
                      <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void updateAppearance({ zoomLevel: 0 });
                      }}
                      className="inline-flex h-8 min-w-16 items-center justify-center rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 font-mono text-xs tabular-nums text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                    >
                      {Math.round(Math.pow(1.2, settings.appearance.zoomLevel) * 100)}%
                    </button>
                    <button
                      type="button"
                      disabled={settings.appearance.zoomLevel >= MAX_ZOOM_LEVEL}
                      aria-label="Zoom in"
                      onClick={() => {
                        const next = Math.min(
                          MAX_ZOOM_LEVEL,
                          Number((settings.appearance.zoomLevel + ZOOM_STEP).toFixed(2)),
                        );
                        void updateAppearance({ zoomLevel: next });
                      }}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zenshi-border bg-zenshi-bg text-zenshi-fg hover:bg-[var(--zenshi-hover)] disabled:opacity-45"
                    >
                      <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Mascot Companion */}
                <div className="space-y-3 px-4 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-[13px] font-medium text-zenshi-fg">
                      {t("settings.mascot.label")}
                    </span>
                    <SegmentedPill<MascotCompanionStyle>
                      ariaLabel={t("settings.mascot.label")}
                      value={settings.appearance.mascotStyle ?? "obsidian"}
                      options={[
                        { id: "obsidian", label: t("settings.mascot.obsidian") },
                        { id: "cobalt", label: t("settings.mascot.cobalt") },
                        { id: "off", label: t("settings.mascot.off") },
                      ]}
                      onChange={(next) => {
                        void updateAppearance({ mascotStyle: next });
                      }}
                    />
                  </div>
                  {pluginMascots.length > 0 ? (
                    <div
                      data-testid="settings-plugin-mascots-list"
                      className="grid grid-cols-2 gap-2 sm:grid-cols-3"
                    >
                      {pluginMascots.map((mascot) => {
                        const styleId = (
                          mascot.id.startsWith("plugin:")
                            ? mascot.id
                            : `plugin:${mascot.id}`
                        ) as MascotCompanionStyle;
                        const active =
                          (settings.appearance.mascotStyle ?? "obsidian") === styleId;
                        return (
                          <button
                            key={mascot.id}
                            type="button"
                            data-testid={`plugin-mascot-card-${mascot.id}`}
                            aria-pressed={active}
                            onClick={() => {
                              void updateAppearance({ mascotStyle: styleId });
                            }}
                            className={`flex flex-col items-start gap-1 rounded-md border px-3 py-2.5 text-left outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                              active
                                ? "border-zenshi-border-strong bg-[var(--zenshi-fill-subtle)] text-zenshi-fg"
                                : "border-zenshi-border bg-zenshi-bg text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
                            }`}
                          >
                            <div className="flex w-full items-center justify-between gap-2">
                              <span className="truncate text-xs font-medium text-zenshi-fg">
                                {mascot.name}
                              </span>
                              <span className="shrink-0 rounded-md bg-[var(--zenshi-fill-muted)] px-1.5 py-0.5 text-[11px] text-zenshi-muted">
                                {locale.startsWith("zh") ? "插件" : "Plugin"}
                              </span>
                            </div>
                            {mascot.description ? (
                              <span className="line-clamp-2 text-[11px] text-zenshi-muted">
                                {mascot.description}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                {/* 3 Official Zenshi App Icons */}
                <div className="px-4 py-3.5">
                  <div className="mb-2.5 text-[13px] font-medium text-zenshi-fg">
                    {t("settings.appIcon.label")}
                  </div>
                  <div className="grid grid-cols-3 gap-2.5">
                    {APP_ICON_CATALOG.map((item) => {
                      const active =
                        (settings.appearance.appIcon ?? "portrait-light") === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            void updateAppearance({ appIcon: item.id });
                          }}
                          className={`flex flex-col items-center gap-2 rounded-md border px-3 py-3 text-xs transition-colors duration-150 motion-reduce:transition-none ${
                            active
                              ? "border-zenshi-border-strong bg-[var(--zenshi-fill-subtle)] font-medium text-zenshi-fg"
                              : "border-zenshi-border bg-zenshi-bg text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
                          }`}
                        >
                          <img
                            src={item.dataUrl}
                            alt=""
                            aria-hidden="true"
                            className="h-10 w-10 rounded-md object-contain"
                          />
                          <span className="truncate">{t(item.labelKey)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Smooth Glide Caret, Stream Ink Fade, Streamer Mode & Reduced Motion */}
                <SwitchRow
                  label={locale.startsWith("zh") ? "主播模式（自动打码）" : "Streamer Mode"}
                  description={
                    locale.startsWith("zh")
                      ? "录屏或直播时自动模糊本地路径、自定义请求头、API 密钥与终端输出等敏感信息。"
                      : "Automatically blurs sensitive paths, API keys, custom headers, and terminal outputs during screen sharing."
                  }
                  checked={settings.appearance.streamerMode === true}
                  onChange={(next) => {
                    void updateAppearance({ streamerMode: next });
                  }}
                />
                {settings.appearance.streamerMode === true ? (
                  <div className="space-y-3 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-3 py-2.5">
                    <SwitchRow
                      label={locale.startsWith("zh") ? "整块输出模糊" : "Blur entire output blocks"}
                      description={
                        locale.startsWith("zh")
                          ? "开启后，主播模式下将代码块与工具输出整块模糊，鼠标悬停可临时查看。"
                          : "Blurs entire code blocks and tool outputs while Streamer Mode is active; hover to reveal."
                      }
                      checked={settings.appearance.streamerBlurOutputs === true}
                      onChange={(next) => {
                        void updateAppearance({ streamerBlurOutputs: next });
                      }}
                    />
                    <div className="space-y-1.5 border-t border-zenshi-border pt-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="zenshi-streamer-custom-terms"
                          className="text-xs font-medium text-zenshi-fg"
                        >
                          {locale.startsWith("zh") ? "自定义脱敏词表" : "Custom redaction terms"}
                        </label>
                        {(settings.appearance.streamerCustomTerms?.length ?? 0) > 0 ? (
                          <span className="tabular-nums text-[11px] text-zenshi-muted">
                            {locale.startsWith("zh")
                              ? `已配置 ${settings.appearance.streamerCustomTerms!.length} 项`
                              : `${settings.appearance.streamerCustomTerms!.length} configured`}
                          </span>
                        ) : null}
                      </div>
                      <p className="max-w-[65ch] text-[11px] leading-relaxed text-zenshi-muted">
                        {locale.startsWith("zh")
                          ? "用换行或逗号分隔（仅存本机），主播模式下会自动模糊姓名、公司名或内部代号。"
                          : "Separated by newlines or commas (stored locally). Blurs names, clients, or internal codenames."}
                      </p>
                      <textarea
                        id="zenshi-streamer-custom-terms"
                        data-testid="streamer-custom-terms-input"
                        rows={2}
                        defaultValue={(settings.appearance.streamerCustomTerms ?? []).join("\n")}
                        placeholder={
                          locale.startsWith("zh")
                            ? "例如：客户名称，项目代号"
                            : "e.g. ClientName, ProjectCodename"
                        }
                        onBlur={(e) => {
                          const parsed = Array.from(
                            new Set(
                              e.currentTarget.value
                                .split(/[\r\n,;，；]+/)
                                .map((s) => s.trim())
                                .filter((s) => s.length >= 2),
                            ),
                          );
                          void updateAppearance({ streamerCustomTerms: parsed });
                        }}
                        className="w-full resize-y rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 py-1.5 font-mono text-xs text-zenshi-fg placeholder:text-zenshi-muted focus:border-zenshi-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40"
                      />
                    </div>
                  </div>
                ) : null}
                <SwitchRow
                  label={t("settings.smoothCaret")}
                  checked={settings.appearance.smoothCaret ?? true}
                  onChange={(next) => {
                    void updateAppearance({ smoothCaret: next });
                  }}
                />
                <SwitchRow
                  label={t("settings.streamInkFade")}
                  checked={settings.appearance.streamChoreography ?? true}
                  onChange={(next) => {
                    void updateAppearance({ streamChoreography: next });
                  }}
                />
                <SwitchRow
                  label={t("settings.reducedMotion")}
                  checked={settings.appearance.reducedMotion}
                  onChange={(next) => {
                    void updateAppearance({ reducedMotion: next });
                  }}
                />
              </div>

              {/* Dual-Mode Theme Sections (`浅色主题` visible when theme !== "dark", `深色主题` visible when theme !== "light") */}
              {(() => {
                const isZhTh = locale.startsWith("zh");
                const isSystemDark =
                  typeof document !== "undefined" &&
                  document.documentElement.classList.contains("dark");
                const activeExportMode: "light" | "dark" =
                  settings.appearance.theme === "dark"
                    ? "dark"
                    : settings.appearance.theme === "light"
                      ? "light"
                      : isSystemDark
                        ? "dark"
                        : "light";

                const sampleCodeLines = [
                  "export async function routeTurn(prompt: string, budget = 4096) {",
                  "  const model = await pool.pick(\"smart\");",
                  "  return model.stream({ prompt, maxTokens: budget });",
                  "}",
                ];

                const handleWallpaperUpload = (
                  target: "homeWallpaper" | "chatWallpaper",
                  file: File | undefined,
                ) => {
                  if (!file || file.size > 4 * 1024 * 1024) return;
                  const reader = new FileReader();
                  reader.onload = () => {
                    if (typeof reader.result === "string") {
                      void updateAppearance({ [target]: reader.result });
                    }
                  };
                  reader.readAsDataURL(file);
                };

                const renderModeSection = (mode: "light" | "dark") => {
                  const isLight = mode === "light";
                  const presets = isLight ? LIGHT_THEME_PRESETS : DARK_THEME_PRESETS;
                  const preset = resolveActiveThemePreset(mode, settings.appearance);
                  const customSeeds = isLight
                    ? settings.appearance.customLightSeeds
                    : settings.appearance.customDarkSeeds;
                  const effBg = normalizeHexColor(customSeeds?.background) ?? preset.background;
                  const effFg = normalizeHexColor(customSeeds?.foreground) ?? preset.foreground;
                  const effPri = normalizeHexColor(customSeeds?.primary) ?? preset.primary;
                  const contrastRatio = computeWcagContrastRatio(effBg, effFg);
                  const lowContrast = contrastRatio < 4.0;
                  const hasCustomSeed = Boolean(
                    customSeeds?.background || customSeeds?.foreground || customSeeds?.primary,
                  );
                  const previewOpen = isLight ? themeSyntaxPreviewOpen : darkSyntaxPreviewOpen;
                  const togglePreview = () => {
                    if (isLight) {
                      setThemeSyntaxPreviewOpen((v) => !v);
                    } else {
                      setDarkSyntaxPreviewOpen((v) => !v);
                    }
                  };

                  const commitSeed = (
                    field: "background" | "foreground" | "primary",
                    rawHex: string,
                  ) => {
                    const clean = normalizeHexColor(rawHex);
                    if (!clean) return;
                    const nextSeeds = { ...(customSeeds ?? {}), [field]: clean };
                    if (isLight) {
                      void updateAppearance({ customLightSeeds: nextSeeds });
                    } else {
                      void updateAppearance({ customDarkSeeds: nextSeeds });
                    }
                  };

                  return (
                    <div
                      key={mode}
                      data-testid={isLight ? "theme-light-section" : "theme-dark-section"}
                      className="space-y-2.5"
                    >
                      <h3 className="text-[13px] font-medium text-zenshi-fg">
                        {isLight
                          ? isZhTh
                            ? "浅色主题"
                            : "Light Theme"
                          : isZhTh
                            ? "深色主题"
                            : "Dark Theme"}
                      </h3>

                      <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                        {/* Preset Row */}
                        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                          <span className="text-[13px] font-medium text-zenshi-fg">
                            {isZhTh ? "预设" : "Preset"}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {hasCustomSeed ? (
                              <button
                                type="button"
                                title={isZhTh ? "恢复预设默认颜色" : "Reset preset colors"}
                                aria-label={isZhTh ? "恢复预设默认颜色" : "Reset preset colors"}
                                onClick={() => {
                                  if (isLight) {
                                    void updateAppearance({ customLightSeeds: {} });
                                  } else {
                                    void updateAppearance({ customDarkSeeds: {} });
                                  }
                                }}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zenshi-border bg-zenshi-bg text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                              >
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            ) : null}
                            <StudioSelect<string>
                              testId={
                                isLight ? "theme-light-preset-select" : "theme-dark-preset-select"
                              }
                              ariaLabel={
                                isLight
                                  ? isZhTh
                                    ? "浅色主题预设"
                                    : "Light theme preset"
                                  : isZhTh
                                    ? "深色主题预设"
                                    : "Dark theme preset"
                              }
                              value={preset.id}
                              options={presets.map((p) => ({ value: p.id, label: p.label }))}
                              onChange={(chosen) => {
                                if (isLight) {
                                  void updateAppearance({
                                    lightThemePreset: chosen,
                                    customLightSeeds: {},
                                    surfacePalette:
                                      chosen === "Sakura Daylight" ? "sakura" : "default",
                                  });
                                } else {
                                  void updateAppearance({
                                    darkThemePreset: chosen,
                                    customDarkSeeds: {},
                                    surfacePalette: "default",
                                  });
                                }
                              }}
                              className="w-44"
                            />
                          </div>
                        </div>

                        {/* Background Row */}
                        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                          <span className="text-[13px] font-medium text-zenshi-fg">
                            {isZhTh ? "背景" : "Background"}
                          </span>
                          <SeedColorInput
                            ariaLabel={`${mode} background`}
                            value={effBg}
                            onCommit={(hex) => commitSeed("background", hex)}
                          />
                        </div>

                        {/* Foreground Row (shows warning icon ONLY when contrast < 4.0) */}
                        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                          <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-zenshi-fg">
                            <span>{isZhTh ? "前景" : "Foreground"}</span>
                            {lowContrast ? (
                              <span
                                data-testid="theme-low-contrast-warning"
                                title={
                                  isZhTh
                                    ? `对比度较低 (${contrastRatio}:1)。文本可能难以阅读。`
                                    : `Low contrast (${contrastRatio}:1). Text may be hard to read.`
                                }
                                className="inline-flex items-center text-zenshi-warning"
                              >
                                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                              </span>
                            ) : null}
                          </span>
                          <SeedColorInput
                            ariaLabel={`${mode} foreground`}
                            value={effFg}
                            onCommit={(hex) => commitSeed("foreground", hex)}
                          />
                        </div>

                        {/* Accent Row */}
                        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                          <span className="text-[13px] font-medium text-zenshi-fg">
                            {isZhTh ? "强调色" : "Accent"}
                          </span>
                          <SeedColorInput
                            ariaLabel={`${mode} accent`}
                            value={effPri}
                            onCommit={(hex) => commitSeed("primary", hex)}
                          />
                        </div>

                        {/* Code Preview Collapsible Row */}
                        <div>
                          <button
                            type="button"
                            data-testid={
                              isLight
                                ? "theme-code-preview-toggle"
                                : "theme-dark-code-preview-toggle"
                            }
                            aria-expanded={previewOpen}
                            onClick={togglePreview}
                            className="flex w-full items-center justify-between px-4 py-3 text-left text-[13px] font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                          >
                            <span>{isZhTh ? "代码预览" : "Code Preview"}</span>
                            <ChevronRight
                              className={`h-4 w-4 text-zenshi-muted transition-transform duration-150 motion-reduce:transition-none ${
                                previewOpen ? "rotate-90" : ""
                              }`}
                              aria-hidden="true"
                            />
                          </button>

                          {previewOpen ? (
                            <div className="border-t border-zenshi-border px-4 py-3">
                              <div
                                data-testid="theme-syntax-preview-box"
                                className="space-y-1 rounded-md bg-zenshi-bg p-3 font-mono text-xs leading-relaxed"
                              >
                                {sampleCodeLines.map((ln, idx) => (
                                  <div key={idx} className="whitespace-pre-wrap">
                                    {tokenizeCodeLine(ln).map((tok, ti) => (
                                      <span
                                        key={ti}
                                        style={tok.colorVar ? { color: tok.colorVar } : undefined}
                                      >
                                        {tok.text}
                                      </span>
                                    ))}
                                  </div>
                                ))}
                                <div className="mt-1.5 border-t border-zenshi-border pt-1.5">
                                  <div style={{ color: "var(--zenshi-syntax-deleted)" }}>
                                    - const policy = &quot;request-review&quot;;
                                  </div>
                                  <div style={{ color: "var(--zenshi-syntax-inserted)" }}>
                                    + const policy = &quot;proceed-in-sandbox&quot;;
                                  </div>
                                </div>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                };

                return (
                  <div data-testid="studio-theme-engine-section" className="space-y-6">
                    {settings.appearance.theme !== "dark" ? renderModeSection("light") : null}
                    {settings.appearance.theme !== "light" ? renderModeSection("dark") : null}

                    {/* Wallpapers & Theme JSON Import/Export */}
                    <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                        <span className="text-[13px] font-medium text-zenshi-fg">
                          {isZhTh ? "背景壁纸" : "Wallpapers"}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none">
                            <FolderOpen className="h-3 w-3" aria-hidden="true" />
                            <span>{isZhTh ? "首页" : "Home"}</span>
                            <input
                              type="file"
                              accept=".svg,.png,.webp,.jpg,.jpeg"
                              className="hidden"
                              onChange={(e) =>
                                handleWallpaperUpload("homeWallpaper", e.target.files?.[0])
                              }
                            />
                          </label>
                          <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none">
                            <FolderOpen className="h-3 w-3" aria-hidden="true" />
                            <span>{isZhTh ? "对话" : "Chat"}</span>
                            <input
                              type="file"
                              accept=".svg,.png,.webp,.jpg,.jpeg"
                              className="hidden"
                              onChange={(e) =>
                                handleWallpaperUpload("chatWallpaper", e.target.files?.[0])
                              }
                            />
                          </label>
                          {settings.appearance.homeWallpaper || settings.appearance.chatWallpaper ? (
                            <button
                              type="button"
                              onClick={() => {
                                void updateAppearance({ homeWallpaper: "", chatWallpaper: "" });
                              }}
                              className="inline-flex h-7 items-center rounded-md px-2 text-xs text-zenshi-muted hover:text-zenshi-danger"
                            >
                              {isZhTh ? "清除" : "Clear"}
                            </button>
                          ) : null}
                        </div>
                      </div>

                      <div className="px-4 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <span className="text-[13px] font-medium text-zenshi-fg">
                            {isZhTh ? "主题文件" : "Theme JSON"}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setThemeImportOpen((v) => !v)}
                              className="inline-flex h-7 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                            >
                              {isZhTh ? "导入" : "Import"}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const json = serializeThemeBundleJson(
                                  activeExportMode,
                                  settings.appearance,
                                );
                                if (typeof navigator !== "undefined" && navigator.clipboard) {
                                  void navigator.clipboard.writeText(json);
                                }
                                setSaveFeedback(
                                  isZhTh ? "已复制主题配置" : "Copied theme JSON",
                                );
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                            >
                              <Download className="h-3 w-3" aria-hidden="true" />
                              <span>{isZhTh ? "导出" : "Export"}</span>
                            </button>
                          </div>
                        </div>

                        {themeImportOpen ? (
                          <div className="mt-3 space-y-2 border-t border-zenshi-border pt-3">
                            <textarea
                              rows={4}
                              value={themeImportDraft}
                              onChange={(e) => setThemeImportDraft(e.target.value)}
                              placeholder='{ "label": "My Theme", "mode": "dark", "seeds": { "background": "...", "foreground": "...", "primary": "..." } }'
                              aria-label="Theme JSON"
                              className="w-full rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 py-2 font-mono text-xs text-zenshi-fg"
                            />
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`text-[11px] ${
                                  themeImportNotice?.ok
                                    ? "text-zenshi-success"
                                    : "text-zenshi-danger"
                                }`}
                              >
                                {themeImportNotice?.text ?? ""}
                              </span>
                              <button
                                type="button"
                                disabled={!themeImportDraft.trim()}
                                onClick={() => {
                                  try {
                                    const parsed = parseThemeBundleJson(themeImportDraft);
                                    void updateAppearance({
                                      theme: parsed.mode,
                                      ...(parsed.mode === "light"
                                        ? { customLightSeeds: parsed.seeds }
                                        : { customDarkSeeds: parsed.seeds }),
                                      ...(parsed.homeWallpaper
                                        ? { homeWallpaper: parsed.homeWallpaper }
                                        : {}),
                                      ...(parsed.chatWallpaper
                                        ? { chatWallpaper: parsed.chatWallpaper }
                                        : {}),
                                    });
                                    setThemeImportNotice({
                                      ok: true,
                                      text: isZhTh
                                        ? `已应用 “${parsed.label}”`
                                        : `Applied "${parsed.label}"`,
                                    });
                                    setThemeImportOpen(false);
                                  } catch (err) {
                                    setThemeImportNotice({
                                      ok: false,
                                      text:
                                        err instanceof Error ? err.message : "Invalid theme JSON",
                                    });
                                  }
                                }}
                                className="inline-flex h-7 items-center rounded-md bg-zenshi-primary px-2.5 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                              >
                                {isZhTh ? "应用" : "Apply"}
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          ) : null}

          {/* 3. VOICE (`语音`) */}
          {currentTab === "voice" ? (
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                  {t("settings.tab.voice")}
                </h2>
              </div>

              <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <span className="text-[13px] font-medium text-zenshi-fg">
                    {t("settings.speechRecognition")}
                  </span>
                  <SegmentedPill<"auto" | "local">
                    ariaLabel={t("settings.speechRecognition")}
                    value={settings.appearance.voiceEngine ?? "auto"}
                    options={[
                      { id: "auto", label: t("settings.voiceAuto") },
                      { id: "local", label: t("settings.voiceLocal") },
                    ]}
                    onChange={(next) => {
                      void updateAppearance({ voiceEngine: next });
                    }}
                  />
                </div>
              </div>
            </div>
          ) : null}

          {/* 4. KEYBOARD SHORTCUTS (`键盘快捷键`) */}
          {currentTab === "shortcuts" ? (
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                  {t("settings.tab.shortcuts")}
                </h2>
              </div>
              <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                {[
                  { label: t("settings.shortcutPalette"), keys: formatShortcutDisplay("Mod+K") },
                  { label: t("settings.shortcutQuickOpen"), keys: formatShortcutDisplay("Mod+P") },
                  { label: t("settings.shortcutSidebar"), keys: formatShortcutDisplay("Mod+B") },
                  { label: t("settings.shortcutAux"), keys: formatShortcutDisplay("Mod+J") },
                  { label: t("sidebar.newConversation"), keys: formatShortcutDisplay("Mod+N") },
                  { label: t("sidebar.settings"), keys: formatShortcutDisplay("Mod+,") },
                  { label: t("settings.shortcutCyclePolicy"), keys: formatShortcutDisplay("Shift+Tab") },
                  { label: t("settings.shortcutCycleEffort"), keys: formatShortcutDisplay("Alt+T") },
                  {
                    label: t("settings.shortcutEditorFindSave"),
                    keys: `${formatShortcutDisplay("Mod+F")} / ${formatShortcutDisplay("Mod+S")}`,
                  },
                  {
                    label: t("settings.general.sendKeyTitle"),
                    keys:
                      sendKey === "ctrl-enter"
                        ? formatShortcutDisplay("Mod+Enter")
                        : formatShortcut("Enter"),
                  },
                  { label: t("composer.voiceInput"), keys: "Mic / Esc" },
                ].map((row) => (
                  <div key={row.label} className="flex items-center justify-between px-4 py-3 text-[13px]">
                    <span className="text-zenshi-fg">{row.label}</span>
                    <kbd className="zenshi-kbd">{row.keys}</kbd>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* 5. NOTIFICATIONS (`通知`) */}
          {currentTab === "notifications" ? (
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                  {t("settings.tab.notifications")}
                </h2>
              </div>
              <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                <SwitchRow
                  label={t("settings.desktopNotifications")}
                  checked={settings.appearance.desktopNotifications}
                  onChange={(next) => {
                    void updateAppearance({ desktopNotifications: next });
                  }}
                />
                <SwitchRow
                  label={
                    locale.startsWith("zh")
                      ? "任务完成与待审批轻提示音"
                      : "Completion & Approval Sound Cues"
                  }
                  description={
                    locale.startsWith("zh")
                      ? "当长任务执行完毕或等待人工审批时播放克制的微音效。"
                      : "Play a subtle harmonic cue when a turn settles or awaits approval."
                  }
                  checked={settings.appearance.soundCues ?? true}
                  onChange={(next) => {
                    void updateAppearance({ soundCues: next });
                  }}
                />
              </div>
            </div>
          ) : null}

          {/* 6. MODELS (`模型`) — Provider-Centric Studio (Providers + Default & Auxiliary + Smart Routing) */}
          {currentTab === "models-routing" ? (
            <div className="space-y-6">
              {(() => {
                const providerGroups = buildProviderGroups(
                  settings.routing.endpoints,
                  settings.routing.providerOrder,
                );
                const sortedEndpoints = [...settings.routing.endpoints].sort(
                  (a, b) => a.priority - b.priority,
                );

                const moveRow = (group: ProviderGroupView | null, from: number, to: number) => {
                  const next = reorderRoutingRows(
                    latestSettingsRef.current.routing,
                    group?.key ?? null,
                    group ? group.endpoints.map((ep) => ep.id) : providerGroups.map((g) => g.key),
                    from,
                    to,
                  );
                  if (next) void commitRouting(next);
                };

                const applyProviderKeyEntries = (
                  grp: ProviderGroupView,
                  nextEntries: readonly ProviderKeyEntry[],
                ) => {
                  const keysForModel = providerKeyEdits(grp.keyEntries, nextEntries);
                  const nextEndpoints = latestSettingsRef.current.routing.endpoints.map((ep) => {
                    const epKey = `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}`;
                    if (epKey !== grp.key) return ep;
                    const apiKeyEntries = keysForModel(ep);
                    const hasEnabled = apiKeyEntries.some((k) => k.enabled !== false);
                    const primaryMask = apiKeyEntries.find((k) => k.isPrimary)?.keyMasked || apiKeyEntries[0]?.keyMasked;
                    return {
                      ...ep,
                      apiKeyEntries,
                      ...(primaryMask ? { apiKeyMasked: primaryMask } : {}),
                      hasApiKey: hasEnabled,
                      health: hasEnabled || grp.isLocal ? ("healthy" as const) : ("disabled" as const),
                    };
                  });
                  void commitRouting({
                    ...latestSettingsRef.current.routing,
                    endpoints: nextEndpoints,
                  });
                };

                const addKeyToProviderGroup = (
                  grp: ProviderGroupView,
                  rawKey: string,
                  rawNote?: string,
                ): boolean => {
                  const cleanKey = rawKey.trim();
                  if (!cleanKey) return false;
                  const newMask = maskApiKey(cleanKey);
                  if (grp.keyEntries.some((e) => e.key === cleanKey)) {
                    setProviderKeyDrafts((prev) => ({ ...prev, [grp.key]: "" }));
                    setProviderKeyNoteDraft((prev) => ({ ...prev, [grp.key]: "" }));
                    setProviderNewKeyOpen((prev) => ({ ...prev, [grp.key]: false }));
                    return false;
                  }
                  const cleanNote = rawNote?.trim();
                  const nextEntries: ProviderKeyEntry[] = [
                    ...grp.keyEntries,
                    {
                      id: `k-${Math.random().toString(36).slice(2, 10)}`,
                      key: cleanKey,
                      keyMasked: newMask,
                      ...(cleanNote ? { note: cleanNote } : {}),
                      enabled: true,
                      isPrimary: grp.keyEntries.length === 0,
                    },
                  ];
                  setProviderKeyDrafts((prev) => ({ ...prev, [grp.key]: "" }));
                  setProviderKeyNoteDraft((prev) => ({ ...prev, [grp.key]: "" }));
                  setProviderNewKeyOpen((prev) => ({ ...prev, [grp.key]: false }));
                  applyProviderKeyEntries(grp, nextEntries);
                  return true;
                };

                const copyProviderKeys = async (
                  grp: ProviderGroupView,
                  token: string,
                  opts: { readonly keyId?: string; readonly all?: boolean; readonly format?: "json" },
                ) => {
                  if (!client) return;
                  try {
                    const res = await client.invoke("router.copyKeys", {
                      dialect: grp.dialect,
                      baseUrl: grp.baseUrl,
                      ...opts,
                    });
                    if (res.ok) {
                      setCopiedKeyToken(token);
                      if (copyFeedbackTimerRef.current) clearTimeout(copyFeedbackTimerRef.current);
                      copyFeedbackTimerRef.current = setTimeout(() => {
                        setCopiedKeyToken((cur) => (cur === token ? null : cur));
                      }, 1500);
                    }
                  } catch {
                    // Ignore clipboard failure cleanly
                  }
                };

                const toggleProviderExpanded = (groupKey: string) => {
                  setExpandedProviderKeys((prev) => {
                    const next = new Set(prev);
                    if (next.has(groupKey)) next.delete(groupKey);
                    else next.add(groupKey);
                    return next;
                  });
                };

                const probeAndSyncProviderGroup = async (
                  grp: ProviderGroupView,
                  overrideKey?: string,
                ) => {
                  const cleanKey = (overrideKey ?? providerKeyDrafts[grp.key] ?? "").trim();
                  const effectiveUrl = (
                    providerBaseUrlDrafts[grp.key] ?? grp.baseUrl
                  ).trim();
                  if (!effectiveUrl) return;

                  if (cleanKey || effectiveUrl !== grp.baseUrl) {
                    const newMask = cleanKey ? maskApiKey(cleanKey) : "";
                    const nextEntries: readonly ProviderKeyEntry[] = cleanKey
                      ? grp.keyEntries.some((e) => e.key === cleanKey)
                        ? grp.keyEntries
                        : [
                            ...grp.keyEntries,
                            {
                              id: `k-${Math.random().toString(36).slice(2, 10)}`,
                              key: cleanKey,
                              keyMasked: newMask,
                              ...(providerKeyNoteDraft[grp.key]?.trim()
                                ? { note: providerKeyNoteDraft[grp.key]!.trim() }
                                : {}),
                              enabled: true,
                              isPrimary: grp.keyEntries.length === 0,
                            },
                          ]
                      : [...grp.keyEntries];
                    const keysForModel = providerKeyEdits(grp.keyEntries, nextEntries);
                    const nextEndpoints = latestSettingsRef.current.routing.endpoints.map((ep) => {
                      const epKey = `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}`;
                      if (epKey !== grp.key) return ep;
                      return {
                        ...ep,
                        baseUrl: effectiveUrl,
                        ...(nextEntries.length > 0
                          ? {
                              apiKeyEntries: keysForModel(ep),
                              hasApiKey: nextEntries.some((e) => e.enabled !== false),
                              health: "healthy" as const,
                            }
                          : {}),
                      };
                    });
                    if (cleanKey) {
                      setProviderKeyDrafts((prev) => ({ ...prev, [grp.key]: "" }));
                      setProviderKeyNoteDraft((prev) => ({ ...prev, [grp.key]: "" }));
                      setProviderNewKeyOpen((prev) => ({ ...prev, [grp.key]: false }));
                    }
                    await commitRouting({
                      ...latestSettingsRef.current.routing,
                      endpoints: nextEndpoints,
                    });
                  }

                  if (!client) return;
                  setProbingProviderKey(grp.key);
                  setProviderDiscovery(null);
                  setProviderDiscoveredFilter("");
                  try {
                    const eligible = grp.endpoints.find((ep) => grp.keyEntries.some((entry) =>
                      entry.enabled !== false && !isRoutingPaused(entry.pausedUntil) && keyAllowsModel(entry, resolveWireModel(ep))));
                    const firstEp = eligible ?? grp.endpoints[0]!;
                    const apiKeyToTest = cleanKey || (firstEp.apiKey?.includes("••••") ? undefined : firstEp.apiKey);
                    const res = await client.invoke("router.testEndpoint", {
                      dialect: grp.dialect,
                      baseUrl: effectiveUrl,
                      model: eligible || cleanKey || !grp.keyEntries.length ? firstEp.model : "",
                      ...(grp.defaults.authMode ? { authMode: grp.defaults.authMode } : {}),
                      ...(grp.defaults.headers ? { headers: grp.defaults.headers } : {}),
                      billing: firstEp.billing,
                      ...(grp.defaults.proxyUrl ? { proxyUrl: grp.defaults.proxyUrl } : {}),
                      ...(apiKeyToTest ? { apiKey: apiKeyToTest } : {}),
                    });
                    if (res.ok && res.discoveredModelLimits) {
                      const routing = latestSettingsRef.current.routing;
                      let changed = false;
                      const endpoints = routing.endpoints.map((ep) => {
                        if (ep.dialect !== grp.dialect || normalizeProviderUrl(ep.baseUrl) !== normalizeProviderUrl(effectiveUrl)) return ep;
                        const levels = res.discoveredModelLimits?.[resolveWireModel(ep)]?.reasoningEfforts;
                        if (!levels || levels.join() === ep.reasoningEfforts?.join()) return ep;
                        changed = true;
                        return { ...ep, reasoningEfforts: levels };
                      });
                      if (changed) await commitRouting({ ...routing, endpoints });
                    }
                    const remoteModels = res.discoveredModels ?? [];
                    const existingModelSet = new Set(grp.endpoints.map((e) => e.model));
                    const unimported = remoteModels.filter((m) => !existingModelSet.has(m));
                    setProviderDiscoveredSelected(unimported.slice(0, 12));
                    setProviderDiscovery({
                      groupKey: `${grp.dialect}::${normalizeProviderUrl(effectiveUrl)}`,
                      ok: res.ok,
                      text: res.message,
                      models: remoteModels,
                      ...(res.discoveredModelLimits
                        ? { limits: res.discoveredModelLimits }
                        : {}),
                    });
                  } catch (err) {
                    setProviderDiscovery({
                      groupKey: grp.key,
                      ok: false,
                      text: err instanceof Error ? err.message : "Probe failed",
                      models: [],
                    });
                  } finally {
                    setProbingProviderKey(null);
                  }
                };

                const importSelectedIntoProvider = (grp: ProviderGroupView) => {
                  if (providerDiscoveredSelected.length === 0) return;
                  const existingSet = new Set(
                    grp.endpoints.map((e) => e.model.trim().toLowerCase()),
                  );
                  const donor = grp.endpoints[0]!;
                  const limits = providerDiscovery?.limits;
                  const created: ModelEndpointConfig[] = [];
                  for (const modelId of providerDiscoveredSelected) {
                    if (existingSet.has(modelId.trim().toLowerCase())) continue;
                    existingSet.add(modelId.trim().toLowerCase());
                    const lim = limits?.[modelId];
                    created.push({
                      id: `ep-${Math.random().toString(36).slice(2, 9)}`,
                      label: modelId,
                      ...(grp.isBuiltin ? {} : { providerLabel: grp.title }),
                      dialect: grp.dialect,
                      baseUrl: grp.baseUrl,
                      model: modelId,
                      ...grp.defaults,
                      ...(grp.keyEntries.length > 0 ? { apiKeyEntries: grp.keyEntries } : {}),
                      ...(grp.apiKeyMasked ? { apiKeyMasked: grp.apiKeyMasked } : {}),
                      hasApiKey: grp.hasApiKey,
                      tier: donor.tier,
                      billing: donor.billing,
                      priority: settings.routing.endpoints.length + created.length + 1,
                      weight: donor.weight,
                      ...newModelAvailability(grp.endpoints),
                      health: grp.hasApiKey ? "healthy" : "disabled",
                      quotaUsedPct: 0,
                      ...(lim?.reasoningEfforts ? { reasoningEfforts: lim.reasoningEfforts } : {}),
                      ...(lim?.contextWindow !== undefined
                        ? { contextWindow: lim.contextWindow }
                        : {}),
                      ...(lim?.maxOutputTokens !== undefined
                        ? { maxOutputTokens: lim.maxOutputTokens }
                        : {}),
                    });
                  }
                  if (created.length === 0) return;
                  const nextEndpoints = [...latestSettingsRef.current.routing.endpoints, ...created];
                  setProviderDiscovery(null);
                  setProviderDiscoveredSelected([]);
                  void commitRouting(withRoutingEndpoints(latestSettingsRef.current.routing, nextEndpoints));
                };

                const addManualModelToProvider = (grp: ProviderGroupView) => {
                  const modelId = (providerAddModelDrafts[grp.key] ?? "").trim();
                  if (!modelId) return;
                  if (
                    grp.endpoints.some(
                      (e) => e.model.trim().toLowerCase() === modelId.toLowerCase(),
                    )
                  ) {
                    setProviderAddModelDrafts((p) => ({ ...p, [grp.key]: "" }));
                    return;
                  }
                  const donor = grp.endpoints[0]!;
                  const created: ModelEndpointConfig = {
                    id: `ep-${Math.random().toString(36).slice(2, 9)}`,
                    label: modelId,
                    ...(grp.isBuiltin ? {} : { providerLabel: grp.title }),
                    dialect: grp.dialect,
                    baseUrl: grp.baseUrl,
                    model: modelId,
                    ...grp.defaults,
                    ...(grp.keyEntries.length > 0 ? { apiKeyEntries: grp.keyEntries } : {}),
                    ...(grp.apiKeyMasked ? { apiKeyMasked: grp.apiKeyMasked } : {}),
                    hasApiKey: grp.hasApiKey,
                    tier: donor.tier,
                    billing: donor.billing,
                    priority: settings.routing.endpoints.length + 1,
                    weight: donor.weight,
                    ...newModelAvailability(grp.endpoints),
                    health: grp.hasApiKey ? "healthy" : "disabled",
                    quotaUsedPct: 0,
                  };
                  const nextEndpoints = [...latestSettingsRef.current.routing.endpoints, created];
                  setProviderAddModelDrafts((p) => ({ ...p, [grp.key]: "" }));
                  void commitRouting(withRoutingEndpoints(latestSettingsRef.current.routing, nextEndpoints));
                };

                const moveEndpointPriority = (
                  rows: readonly ModelEndpointConfig[], from: number, to: number,
                ) => {
                  const next = reorderEndpointPriority(latestSettingsRef.current.routing, rows, from, to);
                  if (next) void commitRouting(next);
                };
                const selectedGroup = settings.routing.groups.find((g) => g.id === settings.routing.activeGroupId);

                return (
                  <>
                    {/* Header + Sub-Navigation (`服务商` / `默认与辅助模型` / `路由与网关`) */}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                          {t("settings.tab.models")}
                        </h2>
                        <SegmentedPill<"providers" | "subscriptions" | "defaults" | "routing">
                          ariaLabel={t("settings.tab.models")}
                          value={modelsSubTab}
                          options={[
                            {
                              id: "providers",
                              label: t("settings.models.subtabProviders"),
                            },
                            {
                              id: "subscriptions",
                              label: locale.startsWith("zh") ? "订阅与账号池" : "Subscriptions",
                            },
                            {
                              id: "defaults",
                              label: t("settings.models.subtabDefaults"),
                            },
                            {
                              id: "routing",
                              label: t("settings.models.subtabRouting"),
                            },
                          ]}
                          onChange={setModelsSubTab}
                        />
                      </div>

                      {modelsSubTab === "providers" ? (
                        <div className="flex items-center gap-2">
                          {client ? (
                            <button
                              type="button"
                              onClick={() => {
                                void client
                                  .invoke("router.importLocalProviders", {})
                                  .then((res) => {
                                    setSaveFeedback(res.message);
                                    if (res.importedCount > 0) {
                                      onSettingsChange?.({
                                        ...latestSettingsRef.current,
                                        routing: res.routing,
                                      });
                                    }
                                  })
                                  .catch(() => {});
                              }}
                              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-2.5 text-xs font-medium text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                            >
                              <Download className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{locale.startsWith("zh") ? "导入本机配置" : "Import Local"}</span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => setNewEndpointOpen((v) => !v)}
                            data-testid="settings-add-model-btn"
                            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg transition-opacity duration-150 hover:opacity-90 motion-reduce:transition-none"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t("settings.models.addProvider")}</span>
                          </button>
                        </div>
                      ) : null}
                    </div>

                    {/* SUBTAB 1: PROVIDERS & MODELS (`服务商`) */}
                    {modelsSubTab === "providers" ? (
                      <div className="space-y-5">
                        {/* Add Provider / Custom Endpoint Sheet */}
                        {newEndpointOpen ? (
                          <form
                            onSubmit={handleCreateEndpoint}
                            className="rounded-xl border border-zenshi-border-strong bg-zenshi-bg"
                          >
                            <div className="space-y-3 px-4 py-4">
                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <label className="block text-xs text-zenshi-fg-secondary">
                                  <span className="mb-1 block font-medium">
                                    {t("settings.field.label")}
                                  </span>
                                  <input
                                    type="text"
                                    value={draftEndpoint.label}
                                    onChange={(e) =>
                                      setDraftEndpoint((p) => ({
                                        ...p,
                                        label: e.target.value,
                                      }))
                                    }
                                    placeholder="OpenAI / Custom Relay"
                                    aria-label={t("settings.field.label")}
                                    className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 text-xs text-zenshi-fg"
                                  />
                                </label>
                                <div className="block text-xs text-zenshi-fg-secondary">
                                  <span className="mb-1 block font-medium">
                                    {t("settings.field.dialect")}
                                  </span>
                                  <StudioSelect<ProtocolDialect>
                                    ariaLabel={t("settings.field.dialect")}
                                    value={draftEndpoint.dialect}
                                    options={DIALECT_OPTIONS.map((d) => ({ value: d, label: d }))}
                                    onChange={(next) =>
                                      setDraftEndpoint((p) => ({
                                        ...p,
                                        dialect: next,
                                      }))
                                    }
                                    align="left"
                                    mono={true}
                                    className="w-full"
                                  />
                                  {draftEndpoint.dialect === "anthropic-messages" ? (
                                    <div className="mt-1.5 flex items-center gap-1.5">
                                      <span className="text-[11px] text-zenshi-muted">
                                        {locale.startsWith("zh") ? "鉴权头" : "Auth header"}
                                      </span>
                                      <select
                                        value={draftEndpoint.authMode ?? "auto"}
                                        onChange={(e) =>
                                          setDraftEndpoint((p) => ({
                                            ...p,
                                            authMode: e.target.value as
                                              | "auto"
                                              | "api-key"
                                              | "bearer"
                                              | "oauth",
                                          }))
                                        }
                                        aria-label={locale.startsWith("zh") ? "Anthropic 鉴权头" : "Anthropic auth header"}
                                        className="h-6 rounded border border-zenshi-border bg-zenshi-card px-1.5 font-mono text-[11px] text-zenshi-fg"
                                      >
                                        <option value="auto">{locale.startsWith("zh") ? "自动" : "auto"}</option>
                                        <option value="api-key">x-api-key</option>
                                        <option value="bearer">Bearer</option>
                                        <option value="oauth">OAuth</option>
                                      </select>
                                    </div>
                                  ) : null}
                                </div>
                                <label className="block text-xs text-zenshi-fg-secondary">
                                  <span className="mb-1 block font-medium">
                                    {t("settings.field.baseUrl")}
                                  </span>
                                  <input
                                    type="text"
                                    required
                                    value={draftEndpoint.baseUrl}
                                    onPaste={(e) => {
                                      const pasted = e.clipboardData?.getData("text/plain") ?? "";
                                      const curl = parseCurlProviderSnippet(pasted);
                                      if (curl) {
                                        e.preventDefault();
                                        const lowerHeaders = Object.entries(curl.headers ?? {});
                                        const hasBearer = lowerHeaders.some(
                                          ([k, v]) =>
                                            k.toLowerCase() === "authorization" &&
                                            /^bearer\s+/i.test(v),
                                        );
                                        setDraftEndpoint((p) => ({
                                          ...p,
                                          baseUrl: curl.baseUrl,
                                          dialect: curl.dialect,
                                          ...(curl.apiKey ? { apiKey: curl.apiKey } : {}),
                                          ...(curl.model ? { model: curl.model } : {}),
                                          ...(curl.headers && Object.keys(curl.headers).length > 0
                                            ? { headers: curl.headers }
                                            : {}),
                                          ...(curl.dialect === "anthropic-messages" && hasBearer
                                            ? { authMode: "bearer" }
                                            : {}),
                                        }));
                                        setSaveFeedback(
                                          locale.startsWith("zh")
                                            ? "已从 cURL 自动识别地址、协议、请求头与密钥"
                                            : "Parsed Base URL, dialect, headers & key from cURL",
                                        );
                                      }
                                    }}
                                    onChange={(e) =>
                                      setDraftEndpoint((p) => ({
                                        ...p,
                                        baseUrl: e.target.value,
                                      }))
                                    }
                                    placeholder={
                                      draftEndpoint.dialect === "anthropic-messages"
                                        ? "https://api.anthropic.com"
                                        : draftEndpoint.dialect === "gemini"
                                          ? "https://generativelanguage.googleapis.com"
                                          : "https://api.openai.com/v1"
                                    }
                                    aria-label={t("settings.field.baseUrl")}
                                    className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                                  />
                                </label>
                                <label className="block text-xs text-zenshi-fg-secondary">
                                  <span className="mb-1 block font-medium">
                                    {t("settings.field.model")}
                                  </span>
                                  <input
                                    type="text"
                                    required
                                    value={draftEndpoint.model}
                                    onChange={(e) =>
                                      setDraftEndpoint((p) => ({
                                        ...p,
                                        model: e.target.value,
                                      }))
                                    }
                                    placeholder="gpt-5.4 / claude-opus-5-6"
                                    aria-label={t("settings.field.model")}
                                    className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                                  />
                                </label>
                              </div>

                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                <label className="block text-xs text-zenshi-fg-secondary sm:col-span-2">
                                  <span className="mb-1 block font-medium">
                                    {t("settings.field.apiKey")}
                                  </span>
                                  <input
                                    type="password"
                                    data-privacy="sensitive"
                                    value={draftEndpoint.apiKey}
                                    onChange={(e) =>
                                      setDraftEndpoint((p) => ({
                                        ...p,
                                        apiKey: e.target.value,
                                      }))
                                    }
                                    placeholder="sk-..."
                                    aria-label={t("settings.field.apiKey")}
                                    className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                                  />
                                </label>
                                <label className="block text-xs text-zenshi-fg-secondary">
                                  <span className="mb-1 block font-medium">
                                    {t("settings.models.contextWindowLabel")}
                                  </span>
                                  <input
                                    type="text"
                                    value={draftEndpoint.contextWindow}
                                    onChange={(e) =>
                                      setDraftEndpoint((p) => ({
                                        ...p,
                                        contextWindow: e.target.value,
                                      }))
                                    }
                                    placeholder="Auto (e.g. 200K / 1M)"
                                    aria-label={t("settings.models.contextWindowLabel")}
                                    className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                                  />
                                </label>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                <button
                                  type="button"
                                  disabled={probingDraft || !draftEndpoint.baseUrl.trim()}
                                  onClick={() => {
                                    void handleProbeDraftEndpoint();
                                  }}
                                  data-testid="settings-probe-draft-btn"
                                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-3 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-45"
                                >
                                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>
                                    {probingDraft
                                      ? t("settings.testing")
                                      : t("settings.models.fetchModels")}
                                  </span>
                                </button>

                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setNewEndpointOpen(false);
                                      setDraftProbeNotice(null);
                                    }}
                                    className="inline-flex h-8 items-center rounded-md border border-zenshi-border-strong px-3 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
                                  >
                                    {t("settings.cancel")}
                                  </button>
                                  <button
                                    type="submit"
                                    className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3.5 text-xs font-medium text-zenshi-primary-fg hover:opacity-90"
                                  >
                                    {t("settings.save")}
                                  </button>
                                </div>
                              </div>

                              {draftProbeNotice ? (
                                <div className="space-y-2.5 border-t border-zenshi-border pt-3 text-xs">
                                  <div
                                    className={
                                      draftProbeNotice.ok
                                        ? "text-zenshi-success"
                                        : "text-zenshi-danger"
                                    }
                                  >
                                    {draftProbeNotice.text}
                                  </div>
                                  {draftProbeNotice.discoveredModels &&
                                  draftProbeNotice.discoveredModels.length > 0 ? (
                                    <div className="space-y-2">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <input
                                          type="text"
                                          value={discoveredFilter}
                                          onChange={(e) => setDiscoveredFilter(e.target.value)}
                                          placeholder={t(
                                            "settings.filterDiscoveredPlaceholder",
                                            {
                                              count: draftProbeNotice.discoveredModels.length,
                                            },
                                          )}
                                          aria-label={t("settings.filterDiscoveredAria")}
                                          className="h-8 min-w-48 flex-1 rounded-md border border-zenshi-border bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                                        />
                                        <div className="flex items-center gap-1.5">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              const q = discoveredFilter.trim().toLowerCase();
                                              const visible = (
                                                draftProbeNotice.discoveredModels ?? []
                                              ).filter(
                                                (m) => !q || m.toLowerCase().includes(q),
                                              );
                                              setSelectedDiscoveredModels(visible);
                                            }}
                                            className="inline-flex h-8 items-center rounded-md border border-zenshi-border bg-zenshi-card px-2.5 text-xs text-zenshi-fg-secondary hover:text-zenshi-fg"
                                          >
                                            {t("settings.selectAll")}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setSelectedDiscoveredModels([])}
                                            className="inline-flex h-8 items-center rounded-md border border-zenshi-border bg-zenshi-card px-2.5 text-xs text-zenshi-fg-secondary hover:text-zenshi-fg"
                                          >
                                            {t("settings.clear")}
                                          </button>
                                          {selectedDiscoveredModels.length > 0 ? (
                                            <button
                                              type="button"
                                              data-testid="settings-batch-import-models-btn"
                                              onClick={handleBatchImportDiscovered}
                                              className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg"
                                            >
                                              {t("settings.importSelectedCount", {
                                                count: selectedDiscoveredModels.length,
                                              })}
                                            </button>
                                          ) : null}
                                        </div>
                                      </div>

                                      <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto py-0.5">
                                        {draftProbeNotice.discoveredModels
                                          .filter(
                                            (mId) =>
                                              !discoveredFilter.trim() ||
                                              mId
                                                .toLowerCase()
                                                .includes(
                                                  discoveredFilter.trim().toLowerCase(),
                                                ),
                                          )
                                          .map((mId) => {
                                            const checked =
                                              selectedDiscoveredModels.includes(mId);
                                            const ctxWin =
                                              draftProbeNotice.discoveredModelLimits?.[mId]
                                                ?.contextWindow ??
                                              inferDesktopModelContextWindow(
                                                mId,
                                                draftEndpoint.baseUrl,
                                              );
                                            return (
                                              <button
                                                key={mId}
                                                type="button"
                                                aria-pressed={checked}
                                                onClick={() => {
                                                  setSelectedDiscoveredModels((prev) =>
                                                    prev.includes(mId)
                                                      ? prev.filter((x) => x !== mId)
                                                      : [...prev, mId],
                                                  );
                                                  setDraftEndpoint((p) => ({
                                                    ...p,
                                                    model: mId,
                                                    label:
                                                      !p.label.trim() ||
                                                      PROVIDER_PRESETS.some(
                                                        (pr) => pr.label === p.label,
                                                      )
                                                        ? mId
                                                        : p.label,
                                                  }));
                                                }}
                                                className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 font-mono text-xs transition-colors duration-150 motion-reduce:transition-none ${
                                                  checked
                                                    ? "border-zenshi-border-strong bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                                                    : "border-zenshi-border bg-zenshi-card text-zenshi-fg hover:border-zenshi-border-strong"
                                                }`}
                                              >
                                                {checked ? (
                                                  <Check
                                                    className="h-3 w-3 shrink-0"
                                                    aria-hidden="true"
                                                  />
                                                ) : (
                                                  <ModelBrandIcon
                                                    model={mId}
                                                    baseUrl={draftEndpoint.baseUrl}
                                                    className="h-3.5 w-3.5"
                                                  />
                                                )}
                                                <span>{mId}</span>
                                                <span className="text-[11px] tabular-nums opacity-75">
                                                  {formatContextBadge(ctxWin)}
                                                </span>
                                              </button>
                                            );
                                          })}
                                      </div>
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          </form>
                        ) : null}

                        {/* Connected Provider Cards (Default Collapsed Single-Row List, Expand Inline with Multi-Key Pool & Deduplicated Models) */}
                        {providerGroups.length > 0 ? (
                          <div className="space-y-2.5">
                            {providerGroups.map((grp, grpIdx) => {
                              const firstEp = grp.endpoints[0]!;
                              const isExpanded = expandedProviderKeys.has(grp.key);
                              const isProbing = probingProviderKey === grp.key;
                              const keyVisible = Boolean(providerKeyVisible[grp.key]);
                              const keyDraft = providerKeyDrafts[grp.key] ?? "";
                              const keyNoteDraft = providerKeyNoteDraft[grp.key] ?? "";
                              const newKeyFormOpen =
                                Boolean(providerNewKeyOpen[grp.key]) ||
                                (!grp.isLocal && grp.keyEntries.length === 0);
                              const urlDraft =
                                providerBaseUrlDrafts[grp.key] ?? grp.baseUrl;
                              const nameDraft =
                                providerNameDrafts[grp.key] ?? grp.title;
                              const addModelDraft = providerAddModelDrafts[grp.key] ?? "";
                              const activeDiscovery =
                                providerDiscovery?.groupKey === grp.key
                                  ? providerDiscovery
                                  : null;
                              const changePause = (until: number, ids?: readonly string[]) => {
                                void commitRouting(setRoutingPause(latestSettingsRef.current.routing, grp.key, until, ids), true);
                              };

                              return (
                                <RoutingOrderRow
                                  key={grp.key}
                                  data-testid="provider-card"
                                  data-expanded={isExpanded ? "true" : "false"}
                                  className="@container/provider rounded-xl border border-zenshi-border bg-zenshi-card"
                                >
                                  {/* Single-Row Header (Always Visible — Clean Default Collapsed Layout) */}
                                  <RoutingOrderHandle
                                    enabled={providerGroups.length > 1}
                                    kind="provider"
                                    name={grp.title}
                                    index={grpIdx}
                                    onMove={(to) => moveRow(null, grpIdx, to)}
                                  >
                                    <ProviderHeading
                                      name={grp.title}
                                      expanded={isExpanded}
                                      enabled={grp.anyEnabled}
                                      hasApiKey={grp.hasApiKey}
                                      entries={grp.keyEntries}
                                      pausedUntil={grp.pausedUntil}
                                      onToggle={() => toggleProviderExpanded(grp.key)}
                                      onPause={changePause}
                                    >
                                      <ModelBrandIcon
                                        model={grp.presetId ?? firstEp.model}
                                        label={grp.title}
                                        baseUrl={grp.baseUrl}
                                        className="h-4 w-4 shrink-0"
                                      />
                                      <span className="min-w-0 truncate text-[13px] font-medium text-zenshi-fg" title={grp.title}>
                                        {grp.title}
                                      </span>
                                      <span className="shrink-0 rounded-full bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 text-[11px] font-medium text-zenshi-muted">
                                        {grp.isBuiltin
                                          ? t("settings.models.builtinBadge")
                                          : t("settings.models.customBadge")}
                                      </span>
                                    </ProviderHeading>

                                    <div className="flex shrink-0 items-center gap-1.5">
                                      <div className="flex items-center gap-0.5">
                                        <button
                                          type="button"
                                          data-testid="provider-move-up-btn"
                                          disabled={grpIdx === 0}
                                          aria-label={`${t("settings.models.moveUp")} ${grp.title}`}
                                          title={t("settings.models.moveUp")}
                                          onClick={() => moveRow(null, grpIdx, grpIdx - 1)}
                                          className="inline-flex h-7 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                                        >
                                          <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                                        </button>
                                        <button
                                          type="button"
                                          data-testid="provider-move-down-btn"
                                          disabled={grpIdx === providerGroups.length - 1}
                                          aria-label={`${t("settings.models.moveDown")} ${grp.title}`}
                                          title={t("settings.models.moveDown")}
                                          onClick={() => moveRow(null, grpIdx, grpIdx + 1)}
                                          className="inline-flex h-7 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                                        >
                                          <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                                        </button>
                                      </div>
                                      <button
                                        type="button"
                                        data-testid="provider-edit-btn"
                                        onClick={() => toggleProviderExpanded(grp.key)}
                                        className="inline-flex h-7 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs font-medium text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                      >
                                        {isExpanded
                                          ? t("settings.models.collapseBtn")
                                          : t("settings.models.editBtn")}
                                      </button>

                                      <button
                                        type="button"
                                        aria-label={`${t("common.delete")} ${grp.title}`}
                                        onClick={() => {
                                          const removeIds = new Set(
                                            latestSettingsRef.current.routing.endpoints
                                              .filter(
                                                (ep) =>
                                                  `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}` ===
                                                  grp.key,
                                              )
                                              .map((e) => e.id),
                                          );
                                          const nextEndpoints =
                                            latestSettingsRef.current.routing.endpoints.filter(
                                              (e) => !removeIds.has(e.id),
                                            );
                                          void commitRouting(withRoutingEndpoints(
                                            latestSettingsRef.current.routing, nextEndpoints,
                                          ));
                                        }}
                                        className="inline-flex h-7 items-center rounded-md px-2 text-xs font-medium text-zenshi-danger hover:bg-[var(--zenshi-danger-soft)]"
                                      >
                                        {t("common.delete")}
                                      </button>
                                    </div>
                                  </RoutingOrderHandle>

                                  {/* Expanded Provider Detail Panel */}
                                  {isExpanded ? (
                                    <div className="divide-y divide-zenshi-border border-t border-zenshi-border">
                                      {/* Name + Protocol + Base URL + Actions */}
                                      <div className="space-y-3 px-4 py-3.5">
                                        {!grp.isBuiltin ? (
                                          <div className="flex flex-wrap items-center gap-2.5">
                                            <span className="shrink-0 text-xs text-zenshi-muted">
                                              {t("settings.field.label")}
                                            </span>
                                            <input
                                              type="text"
                                              aria-label={t("settings.field.label")}
                                              value={nameDraft}
                                              onChange={(e) =>
                                                setProviderNameDrafts((p) => ({
                                                  ...p,
                                                  [grp.key]: e.target.value,
                                                }))
                                              }
                                              onBlur={() => {
                                                const cleanName = nameDraft.trim();
                                                if (!cleanName || cleanName === grp.title) return;
                                                const nextEndpoints =
                                                  latestSettingsRef.current.routing.endpoints.map(
                                                    (ep) => {
                                                      const k = `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}`;
                                                      return k === grp.key
                                                        ? { ...ep, providerLabel: cleanName }
                                                        : ep;
                                                    },
                                                  );
                                                void commitRouting({
                                                  ...latestSettingsRef.current.routing,
                                                  endpoints: nextEndpoints,
                                                });
                                              }}
                                              onKeyDown={(e) => {
                                                if (e.key === "Enter") {
                                                  (e.currentTarget as HTMLInputElement).blur();
                                                }
                                              }}
                                              className="h-8 min-w-44 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 text-xs font-medium text-zenshi-fg"
                                            />
                                            <button
                                              type="button"
                                              role="switch"
                                              aria-checked={grp.anyEnabled}
                                              aria-label={`${t("settings.enabled")} ${grp.title}`}
                                              onClick={() => {
                                                void commitRouting(setProviderEnabled(
                                                  latestSettingsRef.current.routing, grp.key, !grp.anyEnabled,
                                                ));
                                              }}
                                              className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full px-0.5 transition-colors duration-150 motion-reduce:transition-none ${
                                                grp.anyEnabled
                                                  ? "bg-zenshi-fg"
                                                  : "bg-[var(--zenshi-switch-off-bg)]"
                                              }`}
                                            >
                                              <span
                                                className={`inline-block h-4 w-4 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
                                                  grp.anyEnabled
                                                    ? "translate-x-4"
                                                    : "translate-x-0.5"
                                                }`}
                                              />
                                            </button>
                                          </div>
                                        ) : null}

                                        <div className="flex flex-wrap items-center gap-2">
                                          <StudioSelect<ProtocolDialect>
                                            ariaLabel={t("settings.field.dialect")}
                                            value={grp.dialect}
                                            options={DIALECT_OPTIONS.map((d) => ({
                                              value: d,
                                              label: d,
                                            }))}
                                            onChange={(nextDialect) => {
                                              const nextEndpoints =
                                                latestSettingsRef.current.routing.endpoints.map(
                                                  (ep) => {
                                                    const k = `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}`;
                                                    return k === grp.key
                                                      ? { ...ep, dialect: nextDialect }
                                                      : ep;
                                                  },
                                                );
                                              setExpandedProviderKeys((prev) => {
                                                const next = new Set(prev);
                                                next.delete(grp.key);
                                                next.add(
                                                  `${nextDialect}::${normalizeProviderUrl(grp.baseUrl)}`,
                                                );
                                                return next;
                                              });
                                              void commitRouting(withRoutingEndpoints(latestSettingsRef.current.routing, nextEndpoints));
                                            }}
                                            align="left"
                                            mono={true}
                                          />

                                          <input
                                            type="text"
                                            aria-label={t("settings.field.baseUrl")}
                                            value={urlDraft}
                                            onChange={(e) =>
                                              setProviderBaseUrlDrafts((p) => ({
                                                ...p,
                                                [grp.key]: e.target.value,
                                              }))
                                            }
                                            onBlur={() => {
                                              const cleanUrl = urlDraft.trim();
                                              if (!cleanUrl || cleanUrl === grp.baseUrl) return;
                                              const nextEndpoints =
                                                latestSettingsRef.current.routing.endpoints.map(
                                                  (ep) => {
                                                    const k = `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}`;
                                                    return k === grp.key
                                                      ? { ...ep, baseUrl: cleanUrl }
                                                      : ep;
                                                  },
                                                );
                                              setExpandedProviderKeys((prev) => {
                                                const next = new Set(prev);
                                                next.delete(grp.key);
                                                next.add(
                                                  `${grp.dialect}::${normalizeProviderUrl(cleanUrl)}`,
                                                );
                                                return next;
                                              });
                                              void commitRouting(withRoutingEndpoints(latestSettingsRef.current.routing, nextEndpoints));
                                            }}
                                            className="h-8 min-w-52 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg"
                                          />

                                          <button
                                            type="button"
                                            disabled={isProbing}
                                            onClick={() => {
                                              void probeAndSyncProviderGroup(grp);
                                            }}
                                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-50"
                                          >
                                            <RefreshCw
                                              className="h-3 w-3"
                                              aria-hidden="true"
                                            />
                                            <span>
                                              {isProbing
                                                ? t("settings.testing")
                                                : t("settings.models.fetchModels")}
                                            </span>
                                          </button>
                                        </div>

                                        {/* Inline Multi-Key Account Pool */}
                                        {!grp.isLocal ? (
                                          <div
                                            data-testid="provider-key-pool"
                                            className="space-y-1.5 pt-1"
                                          >
                                            <ProviderKeyRows
                                              entries={grp.keyEntries}
                                              pausedUntil={grp.pausedUntil}
                                              onPause={(ids, until) => changePause(until, ids)}
                                              modeToggle={grp.keyEntries.length > 1 ? (
                                                <div
                                                  data-testid="provider-key-mode-toggle"
                                                  className="inline-flex items-center rounded-md border border-zenshi-border bg-zenshi-bg p-0.5 text-[11px]"
                                                >
                                                  {(["round-robin", "sticky-primary"] as const).map(
                                                    (mode) => {
                                                      const active = grp.keySelectionMode === mode;
                                                      return (
                                                        <button
                                                          key={mode}
                                                          type="button"
                                                          aria-pressed={active}
                                                          onClick={() => {
                                                            const nextEndpoints =
                                                              latestSettingsRef.current.routing.endpoints.map(
                                                                (ep) => {
                                                                  const k = `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}`;
                                                                  return k === grp.key
                                                                    ? { ...ep, keySelectionMode: mode }
                                                                    : ep;
                                                                },
                                                              );
                                                            void commitRouting({
                                                              ...latestSettingsRef.current.routing,
                                                              endpoints: nextEndpoints,
                                                            });
                                                          }}
                                                          className={`inline-flex h-5 items-center rounded px-2 font-normal transition-colors ${
                                                            active
                                                              ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                                                              : "text-zenshi-muted hover:text-zenshi-fg"
                                                          }`}
                                                        >
                                                          {mode === "round-robin"
                                                            ? t("settings.models.keyModeRoundRobin")
                                                            : t("settings.models.keyModeStickyPrimary")}
                                                        </button>
                                                      );
                                                    },
                                                  )}
                                                </div>
                                              ) : null}
                                            >
                                            {(entry, pauseActions) => {
                                              const noteKey = `${grp.key}::${entry.id}`;
                                              const noteVal =
                                                providerKeyInlineNotes[noteKey] ??
                                                entry.note ??
                                                "";
                                              const copyTok = `${grp.key}::copy::${entry.id}`;
                                              const isEntryEnabled = entry.enabled !== false;
                                              return (
                                                <>
                                                  <input
                                                    type="text"
                                                    value={noteVal}
                                                    onChange={(e) =>
                                                      setProviderKeyInlineNotes((prev) => ({
                                                        ...prev,
                                                        [noteKey]: e.target.value,
                                                      }))
                                                    }
                                                    onBlur={() => {
                                                      const cleanNote = noteVal.trim();
                                                      if (cleanNote === (entry.note ?? "")) return;
                                                      const nextEntries = grp.keyEntries.map(
                                                        (item) => {
                                                          if (item.id !== entry.id) return item;
                                                          const { note: _old, ...restItem } = item;
                                                          return cleanNote
                                                            ? { ...restItem, note: cleanNote }
                                                            : restItem;
                                                        },
                                                      );
                                                      applyProviderKeyEntries(grp, nextEntries);
                                                    }}
                                                    onKeyDown={(e) => {
                                                      if (e.key === "Enter") {
                                                        (e.currentTarget as HTMLInputElement).blur();
                                                      }
                                                    }}
                                                    placeholder={t(
                                                      "settings.models.keyNotePlaceholder",
                                                    )}
                                                    aria-label={t(
                                                      "settings.models.keyNotePlaceholder",
                                                    )}
                                                    className="h-6 w-28 min-w-20 rounded bg-[var(--zenshi-fill-subtle)] px-2 text-[11px] text-zenshi-fg placeholder:text-zenshi-muted focus:bg-zenshi-card"
                                                  />
                                                  <button
                                                    type="button"
                                                    onClick={() => {
                                                      void copyProviderKeys(grp, copyTok, {
                                                        keyId: entry.id,
                                                      });
                                                    }}
                                                    aria-label={t("settings.models.copyKey")}
                                                    title={t("settings.models.copyKey")}
                                                    className="inline-flex h-6 w-6 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                                  >
                                                    {copiedKeyToken === copyTok ? (
                                                      <Check
                                                        className="h-3 w-3 text-zenshi-success"
                                                        aria-hidden="true"
                                                      />
                                                    ) : (
                                                      <Copy
                                                        className="h-3 w-3"
                                                        aria-hidden="true"
                                                      />
                                                    )}
                                                  </button>
                                                  <span className="flex-1" />
                                                  {pauseActions}
                                                  <button
                                                    type="button"
                                                    onClick={() => {
                                                      const nextEntries = grp.keyEntries.map(
                                                        (item) =>
                                                          item.id === entry.id
                                                            ? {
                                                                ...item,
                                                                enabled: !isEntryEnabled,
                                                              }
                                                            : item,
                                                      );
                                                      applyProviderKeyEntries(grp, nextEntries);
                                                    }}
                                                    className="inline-flex h-6 items-center rounded px-2 text-[11px] text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                                  >
                                                    {isEntryEnabled
                                                      ? t("settings.models.disableKey")
                                                      : t("settings.models.enableKey")}
                                                  </button>
                                                  <button
                                                    type="button"
                                                    onClick={() => {
                                                      const nextEntries = grp.keyEntries.filter(
                                                        (item) => item.id !== entry.id,
                                                      );
                                                      applyProviderKeyEntries(grp, nextEntries);
                                                    }}
                                                    className="inline-flex h-6 items-center rounded px-2 text-[11px] text-zenshi-muted hover:bg-[var(--zenshi-danger-soft)] hover:text-zenshi-danger"
                                                  >
                                                    {t("settings.models.removeKey")}
                                                  </button>
                                                  {entry.isPrimary ? (
                                                    <span className="inline-flex h-6 items-center gap-1 rounded-full bg-[var(--zenshi-fill-muted)] px-2.5 text-[11px] font-medium text-zenshi-fg">
                                                      <Star
                                                        className="h-2.5 w-2.5"
                                                        aria-hidden="true"
                                                      />
                                                      <span>
                                                        {t("settings.models.primaryKeyBadge")}
                                                      </span>
                                                    </span>
                                                  ) : (
                                                    <button
                                                      type="button"
                                                      onClick={() => {
                                                        const nextEntries = grp.keyEntries.map(
                                                          (item) => ({
                                                            ...item,
                                                            isPrimary: item.id === entry.id,
                                                            ...(item.id === entry.id
                                                              ? { enabled: true }
                                                              : {}),
                                                          }),
                                                        );
                                                        applyProviderKeyEntries(grp, nextEntries);
                                                      }}
                                                      className="inline-flex h-6 items-center rounded px-2 text-[11px] text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                                    >
                                                      {t("settings.models.setPrimaryKey")}
                                                    </button>
                                                  )}
                                                  <ProviderConnectionEditor
                                                    dialect={grp.dialect}
                                                    defaults={grp.defaults}
                                                    entry={entry}
                                                    models={grp.upstreamModels}
                                                    onPatch={(patch) => {
                                                      const routing = latestSettingsRef.current.routing;
                                                      const endpoints = routing.endpoints.map((ep) => {
                                                        const key = `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}`;
                                                        if (key !== grp.key) return ep;
                                                        const pool = ep.apiKeyEntries?.length ? ep.apiKeyEntries : grp.keyEntries;
                                                        const entries = "allowedModels" in patch && !pool.some((item) => item.id === entry.id)
                                                          ? [...pool, entry] : pool;
                                                        const apiKeyEntries = entries.map((item) =>
                                                          item.id === entry.id ? patchConnection(item, patch) : item,
                                                        );
                                                        return { ...ep, apiKeyEntries };
                                                      });
                                                      void commitRouting({ ...routing, endpoints });
                                                    }}
                                                  />
                                                </>
                                              );
                                            }}
                                            </ProviderKeyRows>

                                            {/* Inline Add Another Key Form */}
                                            {newKeyFormOpen ? (
                                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                                <input
                                                  data-routing-secret
                                                  type={keyVisible ? "text" : "password"}
                                                  aria-label={`${grp.title} ${t("settings.field.apiKey")}`}
                                                  value={keyDraft}
                                                  onChange={(e) =>
                                                    setProviderKeyDrafts((p) => ({
                                                      ...p,
                                                      [grp.key]: e.target.value,
                                                    }))
                                                  }
                                                  onKeyDown={(e) => {
                                                    if (e.key === "Enter" && keyDraft.trim()) {
                                                      e.preventDefault();
                                                      if (grp.keyEntries.length === 0) {
                                                        void probeAndSyncProviderGroup(
                                                          grp,
                                                          keyDraft,
                                                        );
                                                      } else {
                                                        addKeyToProviderGroup(
                                                          grp,
                                                          keyDraft,
                                                          keyNoteDraft,
                                                        );
                                                      }
                                                    }
                                                  }}
                                                  placeholder={`${t("settings.field.apiKey")} (sk-...)`}
                                                  className="h-8 min-w-44 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg"
                                                />
                                                {grp.keyEntries.length > 0 ? (
                                                  <input
                                                    type="text"
                                                    value={keyNoteDraft}
                                                    onChange={(e) =>
                                                      setProviderKeyNoteDraft((p) => ({
                                                        ...p,
                                                        [grp.key]: e.target.value,
                                                      }))
                                                    }
                                                    placeholder={t(
                                                      "settings.models.keyNotePlaceholder",
                                                    )}
                                                    aria-label={t(
                                                      "settings.models.keyNotePlaceholder",
                                                    )}
                                                    className="h-8 w-28 rounded-md border border-zenshi-border bg-zenshi-bg px-2 text-xs text-zenshi-fg"
                                                  />
                                                ) : null}
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setProviderKeyVisible((p) => ({
                                                      ...p,
                                                      [grp.key]: !keyVisible,
                                                    }))
                                                  }
                                                  aria-label={
                                                    keyVisible ? "Hide key" : "Show key"
                                                  }
                                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zenshi-border bg-zenshi-bg text-zenshi-muted hover:text-zenshi-fg"
                                                >
                                                  {keyVisible ? (
                                                    <EyeOff
                                                      className="h-3.5 w-3.5"
                                                      aria-hidden="true"
                                                    />
                                                  ) : (
                                                    <Eye
                                                      className="h-3.5 w-3.5"
                                                      aria-hidden="true"
                                                    />
                                                  )}
                                                </button>
                                                {grp.keyEntries.length === 0 ? (
                                                  <button
                                                    type="button"
                                                    disabled={!keyDraft.trim() || isProbing}
                                                    onClick={() => {
                                                      void probeAndSyncProviderGroup(
                                                        grp,
                                                        keyDraft,
                                                      );
                                                    }}
                                                    className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                                                  >
                                                    {t("settings.models.saveKeyAndFetch")}
                                                  </button>
                                                ) : (
                                                  <>
                                                    <button
                                                      type="button"
                                                      disabled={!keyDraft.trim()}
                                                      onClick={() =>
                                                        addKeyToProviderGroup(
                                                          grp,
                                                          keyDraft,
                                                          keyNoteDraft,
                                                        )
                                                      }
                                                      className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                                                    >
                                                      {t("settings.models.addModelBtn")}
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={() =>
                                                        setProviderNewKeyOpen((p) => ({
                                                          ...p,
                                                          [grp.key]: false,
                                                        }))
                                                      }
                                                      className="inline-flex h-8 items-center rounded-md px-2 text-xs text-zenshi-muted hover:text-zenshi-fg"
                                                    >
                                                      {t("settings.cancel")}
                                                    </button>
                                                  </>
                                                )}
                                              </div>
                                            ) : null}

                                            {grp.keyEntries.length > 0 ? (
                                              <div className="flex flex-wrap items-center gap-3 pt-1">
                                                {!providerNewKeyOpen[grp.key] ? (
                                                  <button
                                                    type="button"
                                                    data-testid="provider-add-key-btn"
                                                    onClick={() =>
                                                      setProviderNewKeyOpen((p) => ({
                                                        ...p,
                                                        [grp.key]: true,
                                                      }))
                                                    }
                                                    className="inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                                  >
                                                    <Plus
                                                      className="h-3.5 w-3.5"
                                                      aria-hidden="true"
                                                    />
                                                    <span>
                                                      {t("settings.models.addAnotherKey")}
                                                    </span>
                                                  </button>
                                                ) : null}
                                                <button
                                                  type="button"
                                                  data-testid="provider-copy-all-keys-btn"
                                                  onClick={() => {
                                                    void copyProviderKeys(
                                                      grp,
                                                      `${grp.key}::copy-all`,
                                                      { all: true },
                                                    );
                                                  }}
                                                  className="inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                                >
                                                  {copiedKeyToken === `${grp.key}::copy-all` ? (
                                                    <Check
                                                      className="h-3.5 w-3.5 text-zenshi-success"
                                                      aria-hidden="true"
                                                    />
                                                  ) : (
                                                    <Copy
                                                      className="h-3.5 w-3.5"
                                                      aria-hidden="true"
                                                    />
                                                  )}
                                                  <span>
                                                    {t("settings.models.copyAllKeys", {
                                                      count: grp.keyEntries.length,
                                                    })}
                                                  </span>
                                                </button>
                                                <button
                                                  type="button"
                                                  data-testid="provider-copy-settings-btn"
                                                  title={locale.startsWith("zh") ? "包含完整密钥及连接设置" : "Includes unmasked keys and connection settings"}
                                                  onClick={() => void copyProviderKeys(grp, `${grp.key}::json`, { all: true, format: "json" })}
                                                  className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                                                >
                                                  {copiedKeyToken === `${grp.key}::json` ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : null}
                                                  {locale.startsWith("zh") ? "复制密钥与设置 (JSON)" : "Copy keys with settings (JSON)"}
                                                </button>
                                              </div>
                                            ) : null}
                                          </div>
                                        ) : null}

                                        <div className="border-t border-zenshi-border pt-2">
                                          <ProviderConnectionEditor
                                            dialect={grp.dialect}
                                            defaults={grp.defaults}
                                            onPatch={(patch) => {
                                              const routing = latestSettingsRef.current.routing;
                                              const endpoints = routing.endpoints.map((ep) => {
                                                const key = `${ep.dialect}::${normalizeProviderUrl(ep.baseUrl)}`;
                                                return key === grp.key ? patchProvider(ep, grp.defaults, patch) : ep;
                                              });
                                              void commitRouting({ ...routing, endpoints });
                                            }}
                                          />
                                        </div>

                                        {/* Inline Discovered Models Picker for this Provider */}
                                        {activeDiscovery ? (
                                          <div className="space-y-2 pt-1 text-xs">
                                            <div
                                              className={
                                                activeDiscovery.ok
                                                  ? "text-zenshi-success"
                                                  : "text-zenshi-danger"
                                              }
                                            >
                                              {activeDiscovery.text}
                                            </div>
                                            {activeDiscovery.models.length > 0 ? (
                                              <div className="space-y-2">
                                                <div className="flex flex-wrap items-center justify-between gap-2">
                                                  <input
                                                    type="text"
                                                    value={providerDiscoveredFilter}
                                                    onChange={(e) =>
                                                      setProviderDiscoveredFilter(e.target.value)
                                                    }
                                                    placeholder={t(
                                                      "settings.filterDiscoveredPlaceholder",
                                                      { count: activeDiscovery.models.length },
                                                    )}
                                                    aria-label={t(
                                                      "settings.filterDiscoveredAria",
                                                    )}
                                                    className="h-7 min-w-40 flex-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg"
                                                  />
                                                  <div className="flex items-center gap-1.5">
                                                    <button
                                                      type="button"
                                                      onClick={() => {
                                                        const q = providerDiscoveredFilter
                                                          .trim()
                                                          .toLowerCase();
                                                        setProviderDiscoveredSelected(
                                                          activeDiscovery.models.filter(
                                                            (m) =>
                                                              !q || m.toLowerCase().includes(q),
                                                          ),
                                                        );
                                                      }}
                                                      className="inline-flex h-7 items-center rounded-md px-2 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                                    >
                                                      {t("settings.selectAll")}
                                                    </button>
                                                    {providerDiscoveredSelected.length > 0 ? (
                                                      <button
                                                        type="button"
                                                        onClick={() =>
                                                          importSelectedIntoProvider(grp)
                                                        }
                                                        className="inline-flex h-7 items-center rounded-md bg-zenshi-primary px-2.5 text-xs font-medium text-zenshi-primary-fg"
                                                      >
                                                        {t("settings.importSelectedCount", {
                                                          count:
                                                            providerDiscoveredSelected.length,
                                                        })}
                                                      </button>
                                                    ) : null}
                                                  </div>
                                                </div>
                                                <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                                                  {activeDiscovery.models
                                                    .filter(
                                                      (mId) =>
                                                        !providerDiscoveredFilter.trim() ||
                                                        mId
                                                          .toLowerCase()
                                                          .includes(
                                                            providerDiscoveredFilter
                                                              .trim()
                                                              .toLowerCase(),
                                                          ),
                                                    )
                                                    .map((mId) => {
                                                      const checked =
                                                        providerDiscoveredSelected.includes(mId);
                                                      return (
                                                        <button
                                                          key={mId}
                                                          type="button"
                                                          aria-pressed={checked}
                                                          onClick={() =>
                                                            setProviderDiscoveredSelected(
                                                              (prev) =>
                                                                prev.includes(mId)
                                                                  ? prev.filter((x) => x !== mId)
                                                                  : [...prev, mId],
                                                            )
                                                          }
                                                          className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 font-mono text-xs ${
                                                            checked
                                                              ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                                                              : "bg-[var(--zenshi-fill-subtle)] text-zenshi-fg-secondary hover:text-zenshi-fg"
                                                          }`}
                                                        >
                                                          {checked ? (
                                                            <Check
                                                              className="h-3 w-3 shrink-0"
                                                              aria-hidden="true"
                                                            />
                                                          ) : (
                                                            <ModelBrandIcon
                                                              model={mId}
                                                              baseUrl={grp.baseUrl}
                                                              className="h-3.5 w-3.5"
                                                            />
                                                          )}
                                                          <span>{mId}</span>
                                                        </button>
                                                      );
                                                    })}
                                                </div>
                                              </div>
                                            ) : null}
                                          </div>
                                        ) : null}

                                      </div>

                                      {/* Deduplicated Models List with Editable Context Window Badge */}
                                      <div className="divide-y divide-zenshi-border">
                                        {grp.endpoints.map((ep, epIdx) => {
                                          const ctxTokens =
                                            ep.contextWindow ??
                                            inferDesktopModelContextWindow(ep.model, ep.baseUrl);
                                          const caps = inferModelCapabilityFlags(ep.model);
                                          const isPinnedDefault =
                                            settings.routing.activeGroupId === `model/${ep.id}`;
                                          const isEditingCtx = editingCtxEpId === ep.id;

                                          const commitModelCtx = (nextCtx: number | undefined) => {
                                            const nextEndpoints =
                                              latestSettingsRef.current.routing.endpoints.map(
                                                (item) => {
                                                  if (item.id !== ep.id) return item;
                                                  const { contextWindow: _omit, ...restItem } =
                                                    item;
                                                  return nextCtx !== undefined
                                                    ? { ...restItem, contextWindow: nextCtx }
                                                    : restItem;
                                                },
                                              );
                                            setEditingCtxEpId(null);
                                            setCtxCustomDraft("");
                                            void commitRouting({
                                              ...latestSettingsRef.current.routing,
                                              endpoints: nextEndpoints,
                                            });
                                          };

                                          return (
                                            <RoutingOrderRow key={ep.id} className="px-4 py-2.5">
                                              <RoutingOrderHandle
                                                enabled={grp.endpoints.length > 1}
                                                kind="provider-model"
                                                name={ep.model}
                                                index={epIdx}
                                                onMove={(to) => moveRow(grp, epIdx, to)}
                                              >
                                                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                                                  <ModelBrandIcon
                                                    model={ep.model}
                                                    label={ep.label}
                                                    baseUrl={ep.baseUrl}
                                                    className="h-4 w-4"
                                                  />
                                                  <span
                                                    className={`truncate font-mono text-xs font-medium ${
                                                      ep.enabled
                                                        ? "text-zenshi-fg"
                                                        : "text-zenshi-muted line-through"
                                                    }`}
                                                  >
                                                    {ep.model}
                                                  </span>
                                                  {ep.apiKeyEntries?.length && !ep.apiKeyEntries.some((key) =>
                                                    key.enabled !== false && keyAllowsModel(key, resolveWireModel(ep))) ? (
                                                    <span className="text-[11px] text-zenshi-muted">
                                                      {locale.startsWith("zh") ? "无可用密钥" : "No eligible key"}
                                                    </span>
                                                  ) : null}

                                                  <button
                                                    type="button"
                                                    data-testid="model-ctx-edit-btn"
                                                    onClick={() => {
                                                      if (isEditingCtx) {
                                                        setEditingCtxEpId(null);
                                                      } else {
                                                        setEditingCtxEpId(ep.id);
                                                        setCtxCustomDraft(
                                                          formatContextBadge(ctxTokens),
                                                        );
                                                      }
                                                    }}
                                                    title={t("settings.models.editContextWindow")}
                                                    aria-label={`${t("settings.models.editContextWindow")} ${ep.model}`}
                                                    className="inline-flex items-center gap-1 rounded-full border border-transparent bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-zenshi-muted hover:border-zenshi-border-strong hover:text-zenshi-fg"
                                                  >
                                                    <span>{formatContextBadge(ctxTokens)}</span>
                                                    <Pencil
                                                      className="h-2.5 w-2.5 opacity-60"
                                                      aria-hidden="true"
                                                    />
                                                  </button>
                                                  <ModelConcurrencyInput
                                                    endpoint={ep}
                                                    defaults={grp.defaults}
                                                    onCommit={(limit) => {
                                                      const routing = latestSettingsRef.current.routing;
                                                      const endpoints = routing.endpoints.map((item) =>
                                                        item.id === ep.id
                                                          ? withConcurrency(item, grp.defaults.maxConcurrency, limit)
                                                          : item,
                                                      );
                                                      void commitRouting({ ...routing, endpoints });
                                                    }}
                                                  />
                                                  {caps.reasoning ? (
                                                    <span className="rounded-full bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 text-[11px] text-zenshi-fg-secondary">
                                                      {t("settings.models.capReasoning")}
                                                    </span>
                                                  ) : null}
                                                  {caps.vision ? (
                                                    <span className="rounded-full bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 text-[11px] text-zenshi-fg-secondary">
                                                      {t("settings.models.capVision")}
                                                    </span>
                                                  ) : null}
                                                  {caps.tools ? (
                                                    <span className="rounded-full bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 text-[11px] text-zenshi-fg-secondary">
                                                      {t("settings.models.capTools")}
                                                    </span>
                                                  ) : null}
                                                  {isPinnedDefault ? (
                                                    <span className="rounded-full bg-[var(--zenshi-fill-muted)] px-2 py-0.5 text-[11px] font-medium text-zenshi-fg">
                                                      {t("settings.models.defaultBadge")}
                                                    </span>
                                                  ) : null}
                                                </div>

                                                <div className="flex shrink-0 items-center gap-1.5">
                                                  {grp.endpoints.length > 1 ? (
                                                    <div className="flex items-center gap-0.5">
                                                      <button
                                                        type="button"
                                                        data-testid="provider-model-move-up-btn"
                                                        disabled={epIdx === 0}
                                                        aria-label={`${t("settings.models.moveUp")} ${ep.model}`}
                                                        title={t("settings.models.moveUp")}
                                                        onClick={() =>
                                                          moveRow(grp, epIdx, epIdx - 1)
                                                        }
                                                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                                                      >
                                                        <ArrowUp className="h-3 w-3" aria-hidden="true" />
                                                      </button>
                                                      <button
                                                        type="button"
                                                        data-testid="provider-model-move-down-btn"
                                                        disabled={epIdx === grp.endpoints.length - 1}
                                                        aria-label={`${t("settings.models.moveDown")} ${ep.model}`}
                                                        title={t("settings.models.moveDown")}
                                                        onClick={() =>
                                                          moveRow(grp, epIdx, epIdx + 1)
                                                        }
                                                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                                                      >
                                                        <ArrowDown className="h-3 w-3" aria-hidden="true" />
                                                      </button>
                                                    </div>
                                                  ) : null}
                                                  {!isPinnedDefault ? (
                                                    <button
                                                      type="button"
                                                      onClick={() => {
                                                        void commitRouting({
                                                          ...latestSettingsRef.current.routing,
                                                          activeGroupId: `model/${ep.id}`,
                                                        });
                                                      }}
                                                      className="inline-flex h-7 items-center rounded-md px-2 text-xs text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                                    >
                                                      {t("settings.models.setDefault")}
                                                    </button>
                                                  ) : null}
                                                  <button
                                                    type="button"
                                                    onClick={() => {
                                                      const nextEndpoints =
                                                        latestSettingsRef.current.routing.endpoints.map(
                                                          (item) =>
                                                            item.id === ep.id
                                                              ? toggleModelEnabled(item)
                                                              : item,
                                                        );
                                                      void commitRouting({
                                                        ...latestSettingsRef.current.routing,
                                                        endpoints: nextEndpoints,
                                                      });
                                                    }}
                                                    aria-label={t("settings.enabled")}
                                                    title={t("settings.enabled")}
                                                    className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-[var(--zenshi-hover)]"
                                                  >
                                                    <span
                                                      className={`h-2 w-2 rounded-full ${
                                                        ep.enabled
                                                          ? "bg-zenshi-success"
                                                          : "bg-zenshi-muted"
                                                      }`}
                                                      aria-hidden="true"
                                                    />
                                                  </button>
                                                  <button
                                                    type="button"
                                                    onClick={() => handleDeleteEndpoint(ep.id)}
                                                    aria-label={`${t("common.delete")} ${ep.model}`}
                                                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-danger-soft)] hover:text-zenshi-danger"
                                                  >
                                                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                                                  </button>
                                                </div>
                                              </RoutingOrderHandle>

                                              {/* Inline Context Window Editor */}
                                              {isEditingCtx ? (
                                                <div
                                                  data-testid="model-ctx-editor"
                                                  className="mt-2 flex flex-wrap items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2 py-1.5"
                                                >
                                                  {CONTEXT_WINDOW_PRESETS.map((preset) => (
                                                    <button
                                                      key={preset.label}
                                                      type="button"
                                                      onClick={() => commitModelCtx(preset.tokens)}
                                                      className={`inline-flex h-6 items-center rounded-md px-1.5 font-mono text-[11px] tabular-nums ${
                                                        ctxTokens === preset.tokens
                                                          ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                                                          : "bg-[var(--zenshi-fill-subtle)] text-zenshi-muted hover:text-zenshi-fg"
                                                      }`}
                                                    >
                                                      {preset.label}
                                                    </button>
                                                  ))}
                                                  <input
                                                    type="text"
                                                    value={ctxCustomDraft}
                                                    onChange={(e) =>
                                                      setCtxCustomDraft(e.target.value)
                                                    }
                                                    onKeyDown={(e) => {
                                                      if (e.key === "Enter") {
                                                        e.preventDefault();
                                                        const parsed =
                                                          parseContextWindowInput(ctxCustomDraft);
                                                        if (parsed !== undefined) {
                                                          commitModelCtx(parsed);
                                                        }
                                                      }
                                                    }}
                                                    placeholder="500K"
                                                    aria-label={t(
                                                      "settings.models.contextWindowLabel",
                                                    )}
                                                    className="h-6 w-20 rounded border border-zenshi-border-strong bg-zenshi-card px-1.5 font-mono text-[11px] text-zenshi-fg"
                                                  />
                                                  <button
                                                    type="button"
                                                    onClick={() => {
                                                      const parsed =
                                                        parseContextWindowInput(ctxCustomDraft);
                                                      if (parsed !== undefined) {
                                                        commitModelCtx(parsed);
                                                      }
                                                    }}
                                                    className="inline-flex h-6 items-center rounded bg-zenshi-primary px-2 text-[11px] font-medium text-zenshi-primary-fg"
                                                  >
                                                    {t("settings.models.applyContext")}
                                                  </button>
                                                  <button
                                                    type="button"
                                                    onClick={() => commitModelCtx(undefined)}
                                                    className="inline-flex h-6 items-center rounded px-1.5 text-[11px] text-zenshi-muted hover:text-zenshi-fg"
                                                  >
                                                    {t("settings.models.autoContext")}
                                                  </button>
                                                </div>
                                              ) : null}
                                            </RoutingOrderRow>
                                          );
                                        })}

                                        {/* Manual Add Model ID Input inside this Provider */}
                                        <form
                                          onSubmit={(e) => {
                                            e.preventDefault();
                                            addManualModelToProvider(grp);
                                          }}
                                          className="flex items-center gap-2 px-4 py-2.5"
                                        >
                                          <input
                                            type="text"
                                            value={addModelDraft}
                                            onChange={(e) =>
                                              setProviderAddModelDrafts((p) => ({
                                                ...p,
                                                [grp.key]: e.target.value,
                                              }))
                                            }
                                            placeholder={t(
                                              "settings.models.addModelIdPlaceholder",
                                            )}
                                            aria-label={t(
                                              "settings.models.addModelIdPlaceholder",
                                            )}
                                            className="h-8 min-w-0 flex-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
                                          />
                                          <button
                                            type="submit"
                                            disabled={!addModelDraft.trim()}
                                            className="inline-flex h-8 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg hover:bg-[var(--zenshi-hover)] disabled:opacity-45"
                                          >
                                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                            <span>{t("settings.models.addModelBtn")}</span>
                                          </button>
                                        </form>
                                      </div>
                                    </div>
                                  ) : null}
                                </RoutingOrderRow>
                              );
                            })}
                          </div>
                        ) : null}

                        {/* Quick-Connect First-Party Provider Catalog (grouped: First-Party / Cloud / Local) */}
                        <div className="space-y-4">
                          <h3 className="text-sm font-medium text-zenshi-fg">
                            {t("settings.models.presetCatalogTitle")}
                          </h3>
                          {(
                            [
                              {
                                key: "first-party",
                                title: locale.startsWith("zh") ? "官方模型厂商" : "First-Party Labs",
                              },
                              {
                                key: "cloud",
                                title: locale.startsWith("zh") ? "云平台与官方推理" : "Major Clouds & Inference",
                              },
                              {
                                key: "local",
                                title: locale.startsWith("zh") ? "本地运行与自定义" : "Local & Custom",
                              },
                            ] as const
                          ).map((section) => (
                            <div key={section.key} className="space-y-2">
                              <div className="text-[11px] font-medium text-zenshi-muted">
                                {section.title}
                              </div>
                              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                {PROVIDER_PRESETS.filter((pr) => pr.group === section.key).map((preset) => {
                                  const isCustomPreset = preset.id === "custom-relay";
                                  return (
                                    <button
                                      key={preset.id}
                                      type="button"
                                      onClick={() => {
                                        setDraftEndpoint({
                                          label: isCustomPreset ? "" : preset.label,
                                          dialect: preset.dialect,
                                          baseUrl: isCustomPreset ? "" : preset.baseUrl,
                                          model: preset.model,
                                          apiKey: "",
                                          authMode: "auto",
                                          contextWindow: "",
                                          tier: preset.tier,
                                          billing: preset.billing,
                                          weight: 30,
                                        });
                                        setDraftProbeNotice(null);
                                        setNewEndpointOpen(true);
                                      }}
                                      className="flex items-center justify-between gap-2 rounded-xl border border-zenshi-border bg-zenshi-bg px-3 py-2.5 text-left transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                                    >
                                      <span className="flex min-w-0 items-center gap-2.5">
                                        <ModelBrandIcon
                                          model={preset.id}
                                          label={preset.label}
                                          baseUrl={preset.baseUrl}
                                          className="h-4 w-4"
                                        />
                                        <span className="truncate text-xs font-medium text-zenshi-fg">
                                          {isCustomPreset
                                            ? t("settings.models.customProvider")
                                            : preset.label}
                                        </span>
                                      </span>
                                      <Plus
                                        className="h-3.5 w-3.5 shrink-0 text-zenshi-muted"
                                        aria-hidden="true"
                                      />
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {/* SUBTAB 1.5: OFFICIAL SUBSCRIPTIONS & ACCOUNT QUOTA POOL (`订阅与账号池`) */}
                    {modelsSubTab === "subscriptions" ? (
                      <div
                        data-testid="settings-subscriptions-panel"
                        className="space-y-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-zenshi-fg">
                              {locale.startsWith("zh")
                                ? "官方订阅额度池"
                                : "Subscription Quota Pool"}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={loadingSubscriptions}
                            onClick={() => void refreshSubscriptions()}
                            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${loadingSubscriptions ? "animate-spin" : ""}`}
                              aria-hidden="true"
                            />
                            <span>
                              {locale.startsWith("zh") ? "扫描本机账号" : "Rescan Accounts"}
                            </span>
                          </button>
                        </div>

                        {subNotice ? (
                          <div
                            className={`rounded-xl border px-3.5 py-2 text-xs ${
                              subNotice.ok
                                ? "border-zenshi-success/40 bg-[var(--zenshi-success-soft)] text-zenshi-success"
                                : "border-zenshi-warning/40 bg-[var(--zenshi-warning-soft)] text-zenshi-warning"
                            }`}
                          >
                            {subNotice.text}
                          </div>
                        ) : null}

                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          {(subscriptions.length > 0
                            ? subscriptions
                            : ([
                                {
                                  id: "ep-sub-claude",
                                  vendor: "claude",
                                  title: "Claude Pro / Max / Team",
                                  subtitle: "Anthropic official subscription quota",
                                  detected: false,
                                  connected: false,
                                  cliInstalled: false,
                                  loginCommand: "claude auth login",
                                  dialect: "anthropic-messages",
                                  baseUrl: "https://api.anthropic.com",
                                  defaultModel: "claude-sonnet-5-5",
                                },
                                {
                                  id: "ep-sub-chatgpt",
                                  vendor: "chatgpt",
                                  title: "ChatGPT Plus / Pro / Team",
                                  subtitle: "OpenAI official CLI & subscription quota",
                                  detected: false,
                                  connected: false,
                                  cliInstalled: false,
                                  loginCommand: "openai auth login",
                                  dialect: "openai-responses",
                                  baseUrl: "https://api.openai.com/v1",
                                  defaultModel: "gpt-6.3a",
                                },
                                {
                                  id: "ep-sub-copilot",
                                  vendor: "copilot",
                                  title: "GitHub Copilot Pro / Enterprise",
                                  subtitle: "GitHub CLI & Copilot multi-model pool",
                                  detected: false,
                                  connected: false,
                                  cliInstalled: false,
                                  loginCommand: "gh auth login",
                                  dialect: "openai-chat",
                                  baseUrl: "https://api.githubcopilot.com",
                                  defaultModel: "claude-sonnet-5-5",
                                },
                                {
                                  id: "ep-sub-gemini",
                                  vendor: "gemini",
                                  title: "Google Gemini CLI / Workspace",
                                  subtitle: "Google AI Pro / Ultra official OAuth quota",
                                  detected: false,
                                  connected: false,
                                  cliInstalled: false,
                                  loginCommand: "gemini",
                                  dialect: "gemini",
                                  baseUrl: "https://generativelanguage.googleapis.com",
                                  defaultModel: "gemini-4.0-pro",
                                },
                                {
                                  id: "ep-sub-glm-coding",
                                  vendor: "glm-coding",
                                  title: "GLM Coding Plan",
                                  subtitle: "Zhipu GLM Coding monthly developer plan pool",
                                  detected: false,
                                  connected: false,
                                  cliInstalled: false,
                                  loginCommand: "echo Paste GLM Coding Plan token",
                                  dialect: "openai-chat",
                                  baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
                                  defaultModel: "glm-5",
                                },
                                {
                                  id: "ep-sub-kimi-code",
                                  vendor: "kimi-code",
                                  title: "Kimi Code Plan",
                                  subtitle: "Moonshot Kimi Code developer subscription pool",
                                  detected: false,
                                  connected: false,
                                  cliInstalled: false,
                                  loginCommand: "echo Paste Kimi Code token",
                                  dialect: "anthropic-messages",
                                  baseUrl: "https://api.kimi.com/coding",
                                  defaultModel: "kimi-k2.5",
                                },
                              ] as const)
                          ).map((sub) => {
                            const isExpanded = expandedSubVendor === sub.vendor;
                            const tokenDraft = subTokenDrafts[sub.vendor] ?? "";
                            const modelDraft = subModelDrafts[sub.vendor] ?? sub.defaultModel;
                            const isZhSub = locale.startsWith("zh");

                            return (
                              <div
                                key={sub.id}
                                data-testid={`subscription-card-${sub.vendor}`}
                                className="flex flex-col justify-between gap-3 rounded-xl border border-zenshi-border bg-zenshi-card p-4"
                              >
                                <div className="space-y-2">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex min-w-0 items-center gap-2.5">
                                      <ModelBrandIcon
                                        model={sub.vendor === "copilot" ? "copilot" : sub.defaultModel}
                                        label={sub.title}
                                        baseUrl={sub.baseUrl}
                                        className="h-5 w-5 shrink-0"
                                      />
                                      <div className="min-w-0">
                                        <div className="truncate text-sm font-medium text-zenshi-fg">
                                          {sub.title}
                                        </div>
                                        <div className="truncate text-xs text-zenshi-muted">
                                          <div
                                            data-privacy="sensitive"
                                            className="truncate text-[11px] text-zenshi-muted"
                                          >
                                            {sub.accountHint ?? sub.subtitle}
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 text-[11px] font-medium text-zenshi-fg-secondary">
                                      <span
                                        className={`h-1.5 w-1.5 rounded-full ${
                                          sub.connected
                                            ? "bg-zenshi-success"
                                            : sub.detected
                                              ? "bg-zenshi-fg"
                                              : "bg-zenshi-muted"
                                        }`}
                                        aria-hidden="true"
                                      />
                                      <span>
                                        {sub.connected
                                          ? isZhSub
                                            ? "已接入"
                                            : "Connected"
                                          : sub.detected
                                            ? isZhSub
                                              ? "已检测"
                                              : "Detected"
                                            : isZhSub
                                              ? "未授权"
                                              : "Not Signed In"}
                                      </span>
                                    </span>
                                  </div>

                                  {sub.connected ? (
                                    <div className="space-y-1.5 border-t border-zenshi-border pt-2 text-[11px]">
                                      <div className="flex items-center justify-between">
                                        <span className="text-zenshi-muted">
                                          {isZhSub ? "5 小时窗口余量" : "5h Window"}
                                          {sub.accountCount && sub.accountCount > 1
                                            ? ` · ${sub.accountCount} ${isZhSub ? "账号" : "accts"}`
                                            : ""}
                                        </span>
                                        <span className="font-mono tabular-nums text-zenshi-fg">
                                          {sub.quotaWindow5hRemainingPct ?? 100}%
                                        </span>
                                      </div>
                                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--zenshi-fill-muted)]">
                                        <div
                                          className="h-full rounded-full bg-zenshi-success"
                                          style={{
                                            width: `${sub.quotaWindow5hRemainingPct ?? 100}%`,
                                          }}
                                        />
                                      </div>
                                      <div className="flex items-center justify-between pt-0.5 text-zenshi-muted">
                                        <span>
                                          {isZhSub ? "7 天周度余量" : "7d Weekly"}{" "}
                                          <span className="font-mono text-zenshi-fg-secondary">
                                            {sub.quotaWindowWeekRemainingPct ?? 100}%
                                          </span>
                                        </span>
                                        {sub.quotaResetAt ? (
                                          <span className="font-mono tabular-nums">
                                            {isZhSub ? "重置 " : "Resets "}
                                            {new Date(sub.quotaResetAt).toLocaleTimeString([], {
                                              hour: "2-digit",
                                              minute: "2-digit",
                                            })}
                                          </span>
                                        ) : null}
                                      </div>
                                    </div>
                                  ) : null}
                                </div>

                                <div className="space-y-2 border-t border-zenshi-border pt-2.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {sub.detected ? (
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          if (!client) return;
                                          const res = await client.invoke(
                                            "router.connectSubscription",
                                            {
                                              vendor: sub.vendor,
                                              action: "connect",
                                              model: modelDraft,
                                            },
                                          );
                                          setSubNotice({ ok: res.ok, text: res.message });
                                          if (res.ok) {
                                            onSettingsChange?.({
                                              ...latestSettingsRef.current,
                                              routing: res.routing,
                                            });
                                            setSubscriptions(res.subscriptions);
                                          }
                                        }}
                                        className="inline-flex h-7 items-center gap-1 rounded-md bg-zenshi-primary px-2.5 text-xs font-medium text-zenshi-primary-fg"
                                      >
                                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                        <span>
                                          {isZhSub ? "一键接入额度池" : "Import Quota"}
                                        </span>
                                      </button>
                                    ) : null}

                                    {sub.connected ? (
                                      <button
                                        type="button"
                                        data-testid={`warmup-sub-${sub.vendor}`}
                                        onClick={async () => {
                                          if (!client) return;
                                          const res = await client.invoke(
                                            "router.warmupSubscription",
                                            { vendor: sub.vendor },
                                          );
                                          setSubNotice({ ok: res.ok, text: res.message });
                                          if (res.ok) {
                                            onSettingsChange?.({
                                              ...latestSettingsRef.current,
                                              routing: res.routing,
                                            });
                                            if (res.subscriptions.length > 0) {
                                              setSubscriptions(res.subscriptions);
                                            }
                                          }
                                        }}
                                        className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                      >
                                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                                        <span>{isZhSub ? "预热 5h 窗口" : "Warm-up 5h"}</span>
                                      </button>
                                    ) : null}

                                    <button
                                      type="button"
                                      onClick={async () => {
                                        if (!client) return;
                                        const res = await client.invoke(
                                          "router.connectSubscription",
                                          {
                                            vendor: sub.vendor,
                                            action: "launch-login",
                                          },
                                        );
                                        setSubNotice({ ok: res.ok, text: res.message });
                                      }}
                                      className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                    >
                                      <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>
                                        {isZhSub ? "官方终端登录" : "CLI Login"}
                                      </span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedSubVendor((cur) =>
                                          cur === sub.vendor ? null : sub.vendor,
                                        )
                                      }
                                      className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                    >
                                      <KeyRound className="h-3 w-3" aria-hidden="true" />
                                      <span>{isZhSub ? "手动粘贴令牌" : "Token"}</span>
                                    </button>
                                  </div>

                                  {isExpanded ? (
                                    <div className="space-y-2 border-t border-zenshi-border pt-2">
                                      <input
                                        type="password"
                                        value={tokenDraft}
                                        onChange={(e) =>
                                          setSubTokenDrafts((p) => ({
                                            ...p,
                                            [sub.vendor]: e.target.value,
                                          }))
                                        }
                                        placeholder={
                                          isZhSub
                                            ? "粘贴官方 Setup / OAuth Bearer Token..."
                                            : "Paste official setup / OAuth token..."
                                        }
                                        aria-label={`${sub.title} token`}
                                        className="h-7 w-full rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2 font-mono text-xs text-zenshi-fg"
                                      />
                                      <div className="flex items-center gap-1.5">
                                        <input
                                          type="text"
                                          value={modelDraft}
                                          onChange={(e) =>
                                            setSubModelDrafts((p) => ({
                                              ...p,
                                              [sub.vendor]: e.target.value,
                                            }))
                                          }
                                          placeholder={sub.defaultModel}
                                          aria-label={`${sub.title} model`}
                                          className="h-7 min-w-0 flex-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2 font-mono text-xs text-zenshi-fg"
                                        />
                                        <button
                                          type="button"
                                          disabled={!tokenDraft.trim()}
                                          onClick={async () => {
                                            if (!client || !tokenDraft.trim()) return;
                                            const res = await client.invoke(
                                              "router.connectSubscription",
                                              {
                                                vendor: sub.vendor,
                                                action: "connect",
                                                token: tokenDraft.trim(),
                                                model: modelDraft.trim() || sub.defaultModel,
                                                addAsNewAccount: subAddMultiMap[sub.vendor] === true,
                                              },
                                            );
                                            setSubNotice({ ok: res.ok, text: res.message });
                                            if (res.ok) {
                                              setSubTokenDrafts((p) => ({
                                                ...p,
                                                [sub.vendor]: "",
                                              }));
                                              setExpandedSubVendor(null);
                                              onSettingsChange?.({
                                                ...latestSettingsRef.current,
                                                routing: res.routing,
                                              });
                                              void refreshSubscriptions();
                                            }
                                          }}
                                          className="inline-flex h-7 items-center rounded-md bg-zenshi-primary px-2.5 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                                        >
                                          {isZhSub ? "绑定" : "Bind"}
                                        </button>
                                      </div>
                                      <label className="flex items-center gap-1.5 text-[11px] text-zenshi-muted">
                                        <input
                                          type="checkbox"
                                          checked={subAddMultiMap[sub.vendor] === true}
                                          onChange={(e) =>
                                            setSubAddMultiMap((p) => ({
                                              ...p,
                                              [sub.vendor]: e.target.checked,
                                            }))
                                          }
                                        />
                                        <span>
                                          {isZhSub
                                            ? "作为并列新账号追加到额度池（多账号轮转/配速）"
                                            : "Add as parallel account in pool (multi-account rotation)"}
                                        </span>
                                      </label>
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    {/* SUBTAB 2: DEFAULT, AUXILIARY & FAILOVER CHAIN (`默认与辅助模型`) */}
                    {modelsSubTab === "defaults" ? (
                      <div className="space-y-6">
                        <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                          {/* Default Chat Model */}
                          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4">
                            <div className="min-w-0 flex-1">
                              <div className="text-sm font-medium text-zenshi-fg">
                                {t("settings.models.mainModelTitle")}
                              </div>
                              <div className="mt-0.5 text-xs text-zenshi-muted">
                                {t("settings.models.mainModelDesc")}
                              </div>
                            </div>
                            <StudioSelect<string>
                              ariaLabel={t("settings.models.mainModelTitle")}
                              value={settings.routing.activeGroupId}
                              options={[
                                ...eligibleGroups(settings.routing.groups, sortedEndpoints, "main").map((grp) => ({
                                  value: grp.id,
                                  label: grp.label,
                                })),
                                ...sortedEndpoints.map((ep) => ({
                                  value: `model/${ep.id}`,
                                  label:
                                    ep.label !== ep.model
                                      ? `${ep.label} · ${ep.model}`
                                      : ep.model,
                                })),
                              ]}
                              onChange={(next) => {
                                void commitRouting({
                                  ...settings.routing,
                                  activeGroupId: next,
                                });
                              }}
                              className="w-56"
                            />
                          </div>

                          {/* Fast Auxiliary / Tool Model */}
                          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4">
                            <div className="min-w-0 flex-1">
                              <div className="text-sm font-medium text-zenshi-fg">
                                {t("settings.models.auxModelTitle")}
                              </div>
                              <div className="mt-0.5 text-xs text-zenshi-muted">
                                {t("settings.models.auxModelDesc")}
                              </div>
                            </div>
                            <StudioSelect<string>
                              ariaLabel={t("settings.models.auxModelTitle")}
                              value={settings.routing.auxiliaryEndpointId ?? ""}
                              options={[
                                { value: "", label: t("settings.models.inheritMain") },
                                ...sortedEndpoints.map((ep) => ({
                                  value: ep.id,
                                  label: ep.model,
                                })),
                              ]}
                              onChange={(val) => {
                                const nextRouting: RoutingPoolConfig = {
                                  ...settings.routing,
                                  ...(val ? { auxiliaryEndpointId: val } : {}),
                                };
                                if (!val) {
                                  delete (
                                    nextRouting as { auxiliaryEndpointId?: string }
                                  ).auxiliaryEndpointId;
                                }
                                void commitRouting(nextRouting);
                              }}
                              className="w-56"
                            />
                          </div>

                          {(["subagent", "worker"] as const).map((role) => {
                            const zh = locale.startsWith("zh");
                            const label = role === "subagent"
                              ? (zh ? "子代理模型" : "Subagent model")
                              : (zh ? "蜂群模型" : "Swarm model");
                            const value = delegationDefault(settings.routing, role);
                            return (
                              <div key={role} className="flex flex-wrap items-center justify-between gap-4 px-4 py-4">
                                <span className="text-sm font-medium text-zenshi-fg">{label}</span>
                                <StudioSelect<string>
                                  ariaLabel={label}
                                  value={value}
                                  options={[
                                    { value: "inherit", label: t("settings.models.inheritMain") },
                                    ...delegationOptions(settings.routing.groups, sortedEndpoints, role === "worker" ? "swarm" : role, zh, value),
                                  ]}
                                  onChange={(val) => void commitRouting({
                                    ...settings.routing,
                                    [role === "subagent" ? "defaultSubagentModel" : "defaultSwarmModel"]: val,
                                  })}
                                  className="w-56"
                                />
                              </div>
                            );
                          })}
                        </div>

                        {/* Reorderable Failover Priority Chain */}
                        <div className="space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <h3 className="text-sm font-medium text-zenshi-fg">
                                {t("settings.models.fallbackTitle")}
                              </h3>
                              <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                                {t(selectedGroup?.enableFailover === false ? "settings.models.failoverOff" : "settings.models.fallbackDesc")}
                              </p>
                            </div>
                            {selectedGroup ? (
                              <GroupFailoverSwitch
                                group={selectedGroup}
                                onChange={(enableFailover) => {
                                  const routing = latestSettingsRef.current.routing;
                                  void commitRouting({
                                    ...routing,
                                    groups: routing.groups.map((g) => g.id === selectedGroup.id ? { ...g, enableFailover } : g),
                                  });
                                }}
                              />
                            ) : null}
                          </div>

                          {sortedEndpoints.length === 0 ? (
                            <div className="rounded-xl border border-zenshi-border bg-zenshi-bg px-5 py-6 text-center text-xs text-zenshi-muted">
                              {t("composer.noModelsConfigured")}
                            </div>
                          ) : (
                            <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                              {sortedEndpoints.map((ep, idx) => (
                                <RoutingOrderRow key={ep.id}>
                                  <RoutingOrderHandle
                                    kind="failover"
                                    name={ep.model || ep.label}
                                    index={idx}
                                    enabled={sortedEndpoints.length > 1}
                                    onMove={(to) => moveEndpointPriority(sortedEndpoints, idx, to)}
                                  >
                                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--zenshi-fill-subtle)] font-mono text-xs tabular-nums text-zenshi-muted">
                                        {idx + 1}
                                      </span>
                                      <ModelBrandIcon
                                        model={ep.model}
                                        label={ep.label}
                                        baseUrl={ep.baseUrl}
                                        className="h-4 w-4"
                                      />
                                      <div className="min-w-0">
                                        <div className="truncate font-mono text-xs font-medium text-zenshi-fg">
                                          {ep.model}
                                        </div>
                                        <div className="truncate font-mono text-[11px] text-zenshi-muted">
                                          {ep.baseUrl}
                                        </div>
                                      </div>
                                    </div>

                                    <div className="flex shrink-0 items-center gap-1">
                                      <button
                                        type="button"
                                        disabled={idx === 0}
                                        aria-label={t("settings.models.moveUp")}
                                        title={t("settings.models.moveUp")}
                                        onClick={() => moveEndpointPriority(sortedEndpoints, idx, idx - 1)}
                                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35"
                                      >
                                        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={idx === sortedEndpoints.length - 1}
                                        aria-label={t("settings.models.moveDown")}
                                        title={t("settings.models.moveDown")}
                                        onClick={() => moveEndpointPriority(sortedEndpoints, idx, idx + 1)}
                                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35"
                                      >
                                        <ArrowDown
                                          className="h-3.5 w-3.5"
                                          aria-hidden="true"
                                        />
                                      </button>
                                    </div>
                                  </RoutingOrderHandle>
                                </RoutingOrderRow>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Global Parallel Subagent / Swarm / Tool Concurrency Cap */}
                        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3.5">
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-medium text-zenshi-fg">
                              {t("settings.models.globalMaxWorkers")}
                            </div>
                            <p className="mt-0.5 max-w-[60ch] text-xs text-zenshi-muted">
                              {t("settings.models.globalMaxWorkersDesc")}
                            </p>
                          </div>
                          <input
                            type="number"
                            min={0}
                            data-testid="global-max-workers-input"
                            defaultValue={settings.routing.maxParallelWorkers ?? ""}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") e.currentTarget.blur();
                            }}
                            onBlur={(e) => {
                              const raw = e.target.value.trim();
                              const val = Number(raw);
                              const nextRouting = { ...latestSettingsRef.current.routing };
                              if (raw !== "" && Number.isFinite(val) && val === 0) {
                                void commitRouting({
                                  ...nextRouting,
                                  maxParallelWorkers: 0,
                                });
                              } else if (raw !== "" && Number.isFinite(val) && val >= 1) {
                                const nextCap = Math.floor(val);
                                e.target.value = String(nextCap);
                                void commitRouting({
                                  ...nextRouting,
                                  maxParallelWorkers: nextCap,
                                });
                              } else {
                                e.target.value = "";
                                const cleaned = { ...nextRouting };
                                delete (cleaned as { maxParallelWorkers?: number }).maxParallelWorkers;
                                void commitRouting(cleaned);
                              }
                            }}
                            placeholder={t("settings.models.globalMaxWorkersPlaceholder")}
                            className="h-8 w-44 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 text-right font-mono text-xs tabular-nums text-zenshi-fg outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                          />
                        </div>

                        {/* Automatic Retry & Infinite Reconnect Policy */}
                        {(() => {
                          const isZh = locale.startsWith("zh");
                          const policy = settings.routing.retryPolicy ?? {
                            mode: "limited" as const,
                            maxRetries: 3,
                            baseDelayMs: 800,
                            maxDelayMs: 30_000,
                            retryableCategories: [
                              "rate-limit" as const,
                              "server-error" as const,
                              "timeout" as const,
                              "network" as const,
                              "empty-response" as const,
                            ],
                          };
                          const activeMode = policy.mode;
                          const currentMaxRetries = policy.maxRetries ?? 3;
                          const defaultRetryCats: readonly NonNullable<
                            NonNullable<RoutingPoolConfig["retryPolicy"]>["retryableCategories"]
                          >[number][] = [
                            "rate-limit",
                            "server-error",
                            "timeout",
                            "network",
                            "empty-response",
                          ];
                          const activeCats = new Set(
                            policy.retryableCategories ?? defaultRetryCats,
                          );
                          const updateRetryPolicy = (
                            patch: Partial<NonNullable<RoutingPoolConfig["retryPolicy"]>>,
                          ) => {
                            const nextRouting = { ...latestSettingsRef.current.routing };
                            const nextPolicy = {
                              mode: activeMode,
                              maxRetries: currentMaxRetries,
                              baseDelayMs: policy.baseDelayMs ?? 800,
                              maxDelayMs: policy.maxDelayMs ?? 30_000,
                              retryableCategories: Array.from(activeCats),
                              ...(policy.matchKeywords && policy.matchKeywords.length > 0
                                ? { matchKeywords: policy.matchKeywords }
                                : {}),
                              ...patch,
                            };
                            void commitRouting({
                              ...nextRouting,
                              retryPolicy: nextPolicy,
                            });
                          };
                          const categories = [
                            { id: "rate-limit" as const, zh: "限流 429", en: "Rate limit 429" },
                            { id: "server-error" as const, zh: "服务端 5xx", en: "Server 5xx" },
                            { id: "timeout" as const, zh: "请求超时", en: "Timeout" },
                            { id: "network" as const, zh: "网络波动", en: "Network" },
                            { id: "empty-response" as const, zh: "空响应/断流", en: "Empty stream" },
                            { id: "quota" as const, zh: "配额耗尽", en: "Quota" },
                          ];
                          return (
                            <div className="space-y-3.5 px-4 py-4">
                              <div className="flex flex-wrap items-center justify-between gap-4">
                                <div className="min-w-0 flex-1">
                                  <div className="text-sm font-medium text-zenshi-fg">
                                    {isZh ? "请求失败自动重试" : "Automatic Request Retry"}
                                  </div>
                                  <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                                    {isZh
                                      ? "遇到 429 限流、5xx 或网络抖动时自动指数退避重连；无限重试模式支持随时一键中止。"
                                      : "Retry transient 429, 5xx, or network errors with exponential backoff. Infinite mode stays cancelable at any time."}
                                  </p>
                                </div>
                                <div
                                  role="radiogroup"
                                  aria-label={isZh ? "重试模式" : "Retry mode"}
                                  className="inline-flex items-center rounded-md bg-[var(--zenshi-fill-subtle)] p-0.5"
                                >
                                  {(
                                    [
                                      { id: "off" as const, zh: "关闭", en: "Off" },
                                      { id: "limited" as const, zh: "有限次", en: "Limited" },
                                      { id: "infinite" as const, zh: "无限 ∞", en: "Infinite ∞" },
                                    ] as const
                                  ).map((opt) => {
                                    const selected = activeMode === opt.id;
                                    return (
                                      <button
                                        key={opt.id}
                                        type="button"
                                        role="radio"
                                        aria-checked={selected}
                                        data-testid={`retry-mode-${opt.id}`}
                                        onClick={() => updateRetryPolicy({ mode: opt.id })}
                                        className={`inline-flex h-7 items-center rounded-md px-2.5 text-xs transition-colors duration-150 motion-reduce:transition-none ${
                                          selected
                                            ? "bg-zenshi-card font-medium text-zenshi-fg shadow-xs"
                                            : "text-zenshi-muted hover:text-zenshi-fg"
                                        }`}
                                      >
                                        {isZh ? opt.zh : opt.en}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              {activeMode === "limited" ? (
                                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                                  <span className="text-xs text-zenshi-fg-secondary">
                                    {isZh ? "最大重试次数" : "Max retry attempts"}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    {[2, 3, 5, 10].map((preset) => (
                                      <button
                                        key={preset}
                                        type="button"
                                        onClick={() => updateRetryPolicy({ maxRetries: preset })}
                                        className={`inline-flex h-7 min-w-[28px] items-center justify-center rounded-md px-2 font-mono text-xs tabular-nums transition-colors duration-150 motion-reduce:transition-none ${
                                          currentMaxRetries === preset
                                            ? "bg-zenshi-fg font-medium text-zenshi-bg"
                                            : "bg-[var(--zenshi-fill-subtle)] text-zenshi-fg-secondary hover:text-zenshi-fg"
                                        }`}
                                      >
                                        {preset}
                                      </button>
                                    ))}
                                    <input
                                      type="number"
                                      min={1}
                                      max={99}
                                      data-testid="retry-max-attempts-input"
                                      value={currentMaxRetries}
                                      onChange={(e) => {
                                        const v = Number(e.target.value);
                                        if (Number.isFinite(v) && v >= 1) {
                                          updateRetryPolicy({
                                            maxRetries: Math.min(99, Math.floor(v)),
                                          });
                                        }
                                      }}
                                      aria-label={isZh ? "自定义最大重试次数" : "Custom max retries"}
                                      className="h-7 w-16 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2 text-right font-mono text-xs tabular-nums text-zenshi-fg focus:border-zenshi-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40"
                                    />
                                  </div>
                                </div>
                              ) : null}

                              {activeMode !== "off" ? (
                                <details className="pt-1">
                                  <summary className="cursor-pointer select-none text-xs text-zenshi-muted transition-colors duration-150 hover:text-zenshi-fg motion-reduce:transition-none">
                                    {isZh ? "高级条件与退避间隔" : "Advanced error filters & backoff"}
                                  </summary>
                                  <div className="mt-3 space-y-3">
                                    <div className="flex flex-wrap gap-1.5">
                                      {categories.map((cat) => {
                                        const enabled = activeCats.has(cat.id);
                                        return (
                                          <button
                                            key={cat.id}
                                            type="button"
                                            aria-pressed={enabled}
                                            onClick={() => {
                                              const next = new Set(activeCats);
                                              if (enabled && next.size > 1) next.delete(cat.id);
                                              else next.add(cat.id);
                                              updateRetryPolicy({
                                                retryableCategories: Array.from(next),
                                              });
                                            }}
                                            className={`inline-flex h-7 items-center rounded-md px-2.5 text-xs transition-colors duration-150 motion-reduce:transition-none ${
                                              enabled
                                                ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                                                : "bg-[var(--zenshi-fill-subtle)] text-zenshi-muted hover:text-zenshi-fg"
                                            }`}
                                          >
                                            {isZh ? cat.zh : cat.en}
                                          </button>
                                        );
                                      })}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-4 text-xs text-zenshi-fg-secondary">
                                      <label className="inline-flex items-center gap-2">
                                        <span>{isZh ? "初始退避 (ms)" : "Base delay (ms)"}</span>
                                        <input
                                          type="number"
                                          min={100}
                                          max={10000}
                                          step={100}
                                          defaultValue={policy.baseDelayMs ?? 800}
                                          onBlur={(e) => {
                                            const v = Number(e.target.value);
                                            if (Number.isFinite(v) && v >= 100) {
                                              updateRetryPolicy({
                                                baseDelayMs: Math.min(10000, Math.floor(v)),
                                              });
                                            }
                                          }}
                                          className="h-7 w-20 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2 text-right font-mono text-xs tabular-nums text-zenshi-fg focus:border-zenshi-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40"
                                        />
                                      </label>
                                      <label className="inline-flex items-center gap-2">
                                        <span>{isZh ? "最大退避 (ms)" : "Max backoff (ms)"}</span>
                                        <input
                                          type="number"
                                          min={1000}
                                          max={60000}
                                          step={1000}
                                          defaultValue={policy.maxDelayMs ?? 30000}
                                          onBlur={(e) => {
                                            const v = Number(e.target.value);
                                            if (Number.isFinite(v) && v >= 1000) {
                                              updateRetryPolicy({
                                                maxDelayMs: Math.min(60000, Math.floor(v)),
                                              });
                                            }
                                          }}
                                          className="h-7 w-24 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2 text-right font-mono text-xs tabular-nums text-zenshi-fg focus:border-zenshi-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40"
                                        />
                                      </label>
                                    </div>

                                    {/* Custom Error Keyword Matchers (#42) */}
                                    <div className="space-y-1.5 border-t border-zenshi-border pt-2.5">
                                      <div className="text-[11px] font-medium text-zenshi-fg-secondary">
                                        {isZh
                                          ? "自定义错误关键词匹配（命中即自动重试）"
                                          : "Custom error keywords (auto-retry on match)"}
                                      </div>
                                      {(policy.matchKeywords ?? []).length > 0 ? (
                                        <div className="flex flex-wrap gap-1.5">
                                          {(policy.matchKeywords ?? []).map((kw) => (
                                            <span
                                              key={kw}
                                              data-testid="retry-keyword-chip"
                                              className="inline-flex items-center gap-1 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 font-mono text-[11px] text-zenshi-fg"
                                            >
                                              <span>{kw}</span>
                                              <button
                                                type="button"
                                                aria-label={isZh ? `移除 ${kw}` : `Remove ${kw}`}
                                                onClick={() => {
                                                  const next = (policy.matchKeywords ?? []).filter(
                                                    (x) => x !== kw,
                                                  );
                                                  updateRetryPolicy({ matchKeywords: next });
                                                }}
                                                className="inline-flex h-4 w-4 items-center justify-center rounded text-zenshi-muted hover:text-zenshi-danger"
                                              >
                                                <X className="h-3 w-3" aria-hidden="true" />
                                              </button>
                                            </span>
                                          ))}
                                        </div>
                                      ) : null}
                                      <div className="flex items-center gap-1.5">
                                        <input
                                          type="text"
                                          data-testid="retry-keyword-input"
                                          value={retryKeywordDraft}
                                          onChange={(e) => setRetryKeywordDraft(e.target.value)}
                                          onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                              e.preventDefault();
                                              const kw = retryKeywordDraft.trim();
                                              if (!kw) return;
                                              const prev = policy.matchKeywords ?? [];
                                              if (!prev.includes(kw)) {
                                                updateRetryPolicy({ matchKeywords: [...prev, kw] });
                                              }
                                              setRetryKeywordDraft("");
                                            }
                                          }}
                                          placeholder={
                                            isZh
                                              ? "例如：[RESPONSES_ERROR] 或 HTTP 502"
                                              : "e.g. [RESPONSES_ERROR] or HTTP 502"
                                          }
                                          className="h-7 min-w-44 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2 font-mono text-[11px] text-zenshi-fg"
                                        />
                                        <button
                                          type="button"
                                          data-testid="retry-keyword-add-btn"
                                          disabled={!retryKeywordDraft.trim()}
                                          onClick={() => {
                                            const kw = retryKeywordDraft.trim();
                                            if (!kw) return;
                                            const prev = policy.matchKeywords ?? [];
                                            if (!prev.includes(kw)) {
                                              updateRetryPolicy({ matchKeywords: [...prev, kw] });
                                            }
                                            setRetryKeywordDraft("");
                                          }}
                                          className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2 text-[11px] font-medium text-zenshi-fg hover:bg-[var(--zenshi-hover)] disabled:opacity-45"
                                        >
                                          <Plus className="h-3 w-3" aria-hidden="true" />
                                          <span>{isZh ? "添加" : "Add"}</span>
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                </details>
                              ) : null}
                            </div>
                          );
                        })()}
                      </div>
                    ) : null}

                    {/* SUBTAB 3: SMART ROUTING TOPOLOGY & LOCAL PROXY (`路由与网关`) */}
                    {modelsSubTab === "routing" ? (
                      <div className="space-y-5">
                        <div className="space-y-3">
                          {(() => {
                            const isZh = locale.startsWith("zh");
                            const primaryOptions = PRIMARY_STRATEGY_IDS.map((id) =>
                              STRATEGY_OPTIONS.find((s) => s.id === id),
                            ).filter((s): s is (typeof STRATEGY_OPTIONS)[number] => Boolean(s));
                            const extraOptions = STRATEGY_OPTIONS.filter(
                              (s) => !PRIMARY_STRATEGY_IDS.includes(s.id),
                            );
                            const isExtraActive = extraOptions.some(
                              (s) => s.id === activeGroup.strategy,
                            );
                            const selectStrategy = (nextStrategy: RoutingStrategy) => {
                              const nextGroups = settings.routing.groups.map((g) =>
                                g.id === activeGroup.id
                                  ? { ...g, strategy: nextStrategy }
                                  : g,
                              );
                              void commitRouting({
                                ...settings.routing,
                                groups: nextGroups,
                              });
                            };
                            return (
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {primaryOptions.map((st) => {
                                    const active = activeGroup.strategy === st.id;
                                    return (
                                      <button
                                        key={st.id}
                                        type="button"
                                        aria-pressed={active}
                                        onClick={() => selectStrategy(st.id)}
                                        className={`inline-flex h-7 items-center rounded-md border px-2.5 text-xs transition-colors duration-150 motion-reduce:transition-none ${
                                          active
                                            ? "border-zenshi-border-strong bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                                            : "border-transparent bg-[var(--zenshi-fill-subtle)] text-zenshi-fg-secondary hover:text-zenshi-fg"
                                        }`}
                                      >
                                        {isZh ? st.zh : st.en}
                                      </button>
                                    );
                                  })}
                                  <StudioSelect<string>
                                    testId="routing-more-strategies-select"
                                    ariaLabel={isZh ? "更多路由策略" : "More routing strategies"}
                                    value={isExtraActive ? activeGroup.strategy : "__more__"}
                                    options={[
                                      {
                                        value: "__more__",
                                        label: isZh ? "更多策略" : "More strategies",
                                      },
                                      ...extraOptions.map((st) => ({
                                        value: st.id,
                                        label: isZh ? st.zh : st.en,
                                      })),
                                    ]}
                                    onChange={(val) => {
                                      if (val === "__more__") return;
                                      selectStrategy(val as RoutingStrategy);
                                    }}
                                    align="left"
                                    className="w-32"
                                  />
                                </div>
                              </div>
                            );
                          })()}
                          <RouteGraphCanvas
                            {...(client ? { client } : {})}
                            mascotStyle={settings.appearance.mascotStyle ?? "obsidian"}
                            pluginMascots={pluginMascots}
                            routing={settings.routing}
                            activeGroup={routeGraphGroup(settings.routing)}
                            endpoints={settings.routing.endpoints}
                            sessions={sessions}
                            activeSessionId={activeSessionId}
                            initialTraces={mergedTraces}
                            reducedMotion={settings.appearance.reducedMotion}
                            maskSecrets={settings.routing.secretMaskingEnabled}
                            onSelectEndpoint={setSelectedEndpointId}
                            isFloatingHudOpen={floatingRouteHudOpen}
                            {...(onToggleFloatingRouteHud
                              ? { onToggleFloatingHud: onToggleFloatingRouteHud }
                              : {})}
                          />
                        </div>

                        {/* Self-Orchestrated Endpoint Pipeline & Failover Order (`节点编排与容灾顺序`) */}
                        {(() => {
                          const isZh = locale.startsWith("zh");
                          const memberSet = new Set(activeGroup.endpointIds);
                          const pipelineEndpoints = (
                            memberSet.size > 0
                              ? sortedEndpoints.filter((ep) => memberSet.has(ep.id))
                              : sortedEndpoints
                          );
                          return (
                            <div
                              data-testid="routing-pipeline-card"
                              className="space-y-3 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-4"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="text-sm font-medium text-zenshi-fg">
                                    {isZh ? "节点编排与容灾顺序" : "Endpoint Pipeline & Failover Order"}
                                  </div>
                                  <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                                    {activeGroup.enableFailover === false ? t("settings.models.failoverOff") : isZh
                                      ? "调整节点优先级、流量权重和启用状态。"
                                      : "Adjust endpoint priority, traffic weights and availability."}
                                  </p>
                                </div>
                                <span className="inline-flex h-6 shrink-0 items-center rounded-md bg-[var(--zenshi-fill-subtle)] px-2 font-mono text-[11px] text-zenshi-muted">
                                  {activeGroup.label} · {pipelineEndpoints.length}
                                </span>
                              </div>

                              {pipelineEndpoints.length === 0 ? (
                                <div className="rounded-md border border-dashed border-zenshi-border px-4 py-5 text-center text-xs text-zenshi-muted">
                                  {t("composer.noModelsConfigured")}
                                </div>
                              ) : (
                                <div className="divide-y divide-zenshi-border rounded-md border border-zenshi-border bg-zenshi-bg">
                                  {pipelineEndpoints.map((ep, idx) => {
                                    const healthColor =
                                      !ep.enabled || ep.health === "disabled"
                                        ? "bg-zenshi-muted"
                                        : ep.health === "cooldown"
                                          ? "bg-zenshi-warning"
                                          : ep.health === "degraded"
                                            ? "bg-zenshi-danger"
                                            : "bg-zenshi-success";
                                    return (
                                      <RoutingOrderRow key={ep.id} className="px-3 py-2.5">
                                        <RoutingOrderHandle
                                          kind="pipeline"
                                          name={ep.model || ep.label}
                                          index={idx}
                                          enabled={pipelineEndpoints.length > 1}
                                          onMove={(to) => moveEndpointPriority(pipelineEndpoints, idx, to)}
                                        >
                                          <div className="flex min-w-0 flex-1 items-center gap-2">
                                            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--zenshi-fill-subtle)] font-mono text-[11px] tabular-nums text-zenshi-muted">
                                              {idx + 1}
                                            </span>
                                            <span
                                              className={`h-2 w-2 shrink-0 rounded-full ${healthColor}`}
                                              aria-hidden="true"
                                            />
                                            <ModelBrandIcon
                                              model={ep.model}
                                              label={ep.label}
                                              baseUrl={ep.baseUrl}
                                              className="h-4 w-4 shrink-0"
                                            />
                                            <div className="min-w-0">
                                              <div className="truncate text-xs font-medium text-zenshi-fg">
                                                {ep.label || ep.model}
                                              </div>
                                              <div className="truncate font-mono text-[11px] text-zenshi-muted">
                                                {ep.model} · {ep.dialect}
                                              </div>
                                            </div>
                                          </div>

                                          <div className="flex shrink-0 items-center gap-2">
                                            <label className="inline-flex items-center gap-1 text-[11px] text-zenshi-muted">
                                              <span className="font-mono">W</span>
                                              <input
                                                type="number"
                                                min={1}
                                                max={1000}
                                                aria-label={`${ep.label || ep.model} weight`}
                                                defaultValue={ep.weight}
                                                key={`${ep.id}-w-${ep.weight}`}
                                                onBlur={(e) => {
                                                  const parsed = Number(e.target.value);
                                                  if (!Number.isFinite(parsed) || parsed < 1) return;
                                                  const nextWeight = Math.min(1000, Math.round(parsed));
                                                  if (nextWeight === ep.weight) return;
                                                  const nextEndpoints =
                                                    latestSettingsRef.current.routing.endpoints.map(
                                                      (item) =>
                                                        item.id === ep.id
                                                          ? { ...item, weight: nextWeight }
                                                          : item,
                                                    );
                                                  void commitRouting({
                                                    ...latestSettingsRef.current.routing,
                                                    endpoints: nextEndpoints,
                                                  });
                                                }}
                                                className="h-6 w-14 rounded-md border border-zenshi-border bg-zenshi-card px-1.5 text-right font-mono text-[11px] tabular-nums text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                                              />
                                            </label>

                                            <div className="flex items-center gap-0.5">
                                              <button
                                                type="button"
                                                disabled={idx === 0}
                                                aria-label={t("settings.models.moveUp")}
                                                title={t("settings.models.moveUp")}
                                                onClick={() => moveEndpointPriority(pipelineEndpoints, idx, idx - 1)}
                                                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35"
                                              >
                                                <ArrowUp className="h-3 w-3" aria-hidden="true" />
                                              </button>
                                              <button
                                                type="button"
                                                disabled={idx === pipelineEndpoints.length - 1}
                                                aria-label={t("settings.models.moveDown")}
                                                title={t("settings.models.moveDown")}
                                                onClick={() => moveEndpointPriority(pipelineEndpoints, idx, idx + 1)}
                                                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35"
                                              >
                                                <ArrowDown className="h-3 w-3" aria-hidden="true" />
                                              </button>
                                            </div>

                                            <button
                                              type="button"
                                              role="switch"
                                              aria-checked={ep.enabled}
                                              aria-label={`${isZh ? "启用节点" : "Enable endpoint"} ${ep.label || ep.model}`}
                                              onClick={() => {
                                                const nextEnabled = !ep.enabled;
                                                const nextEndpoints =
                                                  latestSettingsRef.current.routing.endpoints.map(
                                                    (item) =>
                                                      item.id === ep.id
                                                        ? {
                                                            ...toggleModelEnabled(item),
                                                            health: nextEnabled
                                                              ? ("healthy" as const)
                                                              : ("disabled" as const),
                                                          }
                                                        : item,
                                                  );
                                                void commitRouting({
                                                  ...latestSettingsRef.current.routing,
                                                  endpoints: nextEndpoints,
                                                });
                                              }}
                                              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full px-0.5 transition-colors duration-150 motion-reduce:transition-none ${
                                                ep.enabled
                                                  ? "bg-zenshi-fg"
                                                  : "bg-[var(--zenshi-switch-off-bg)]"
                                              }`}
                                            >
                                              <span
                                                className={`inline-block h-4 w-4 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
                                                  ep.enabled ? "translate-x-4" : "translate-x-0"
                                                }`}
                                              />
                                            </button>
                                          </div>
                                        </RoutingOrderHandle>
                                      </RoutingOrderRow>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })()}

                        {/* Declarative Condition Routing Rules (`条件分流规则`) */}
                        <div
                          data-testid="routing-condition-rules-card"
                          className="space-y-3 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-4"
                        >
                          <div className="text-sm font-medium text-zenshi-fg">
                            {locale.startsWith("zh") ? "条件分流规则" : "Intent Routing Rules"}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <StudioSelect<RoutingRuleConditionKind>
                              ariaLabel="Routing condition"
                              value={newRuleCondition}
                              options={[
                                {
                                  value: "code-refactor",
                                  label: locale.startsWith("zh")
                                    ? "代码重构"
                                    : "Code Refactor",
                                },
                                {
                                  value: "vision",
                                  label: locale.startsWith("zh") ? "视觉多模态" : "Vision Input",
                                },
                                {
                                  value: "long-context",
                                  label: locale.startsWith("zh") ? "超长上下文" : "Long Context",
                                },
                                {
                                  value: "high-reasoning",
                                  label: locale.startsWith("zh") ? "深度推理" : "Deep Reasoning",
                                },
                                {
                                  value: "fast-aux",
                                  label: locale.startsWith("zh") ? "轻量问答" : "Fast Q&A",
                                },
                              ]}
                              onChange={setNewRuleCondition}
                              align="left"
                            />

                            <span className="text-xs text-zenshi-muted">→</span>

                            <StudioSelect<string>
                              ariaLabel="Target endpoint"
                              value={
                                newRuleEndpointId ||
                                settings.routing.endpoints[0]?.id ||
                                ""
                              }
                              options={settings.routing.endpoints.map((ep) => ({
                                value: ep.id,
                                label: `${ep.label} (${ep.model})`,
                              }))}
                              onChange={setNewRuleEndpointId}
                              align="left"
                              className="min-w-[180px] flex-1"
                            />

                            <button
                              type="button"
                              disabled={settings.routing.endpoints.length === 0}
                              onClick={() => {
                                const targetId =
                                  newRuleEndpointId || settings.routing.endpoints[0]?.id;
                                if (!targetId) return;
                                const nextRule: RoutingConditionRule = {
                                  id: `rule-${Date.now().toString(36)}`,
                                  label: newRuleCondition,
                                  condition: newRuleCondition,
                                  targetEndpointId: targetId,
                                  enabled: true,
                                };
                                const existingRules = settings.routing.rules ?? [];
                                void commitRouting({
                                  ...settings.routing,
                                  rules: [
                                    ...existingRules.filter(
                                      (r) => r.condition !== newRuleCondition,
                                    ),
                                    nextRule,
                                  ],
                                });
                              }}
                              className="inline-flex h-8 items-center gap-1 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{locale.startsWith("zh") ? "添加" : "Add"}</span>
                            </button>
                          </div>

                          {(settings.routing.rules ?? []).length > 0 ? (
                            <div className="divide-y divide-zenshi-border border-t border-zenshi-border pt-2">
                              {(settings.routing.rules ?? []).map((rule) => {
                                const ep = settings.routing.endpoints.find(
                                  (e) => e.id === rule.targetEndpointId,
                                );
                                return (
                                  <div
                                    key={rule.id}
                                    className="flex items-center justify-between gap-2 py-2 text-xs"
                                  >
                                    <div className="flex min-w-0 items-center gap-2 font-mono">
                                      <span className="rounded-md bg-[var(--zenshi-fill-muted)] px-1.5 py-0.5 text-[11px] font-medium text-zenshi-fg">
                                        {rule.condition}
                                      </span>
                                      <span className="text-zenshi-muted">→</span>
                                      <span className="truncate text-zenshi-fg">
                                        {ep ? `${ep.label} (${ep.model})` : rule.targetEndpointId}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        void commitRouting({
                                          ...settings.routing,
                                          rules: (settings.routing.rules ?? []).filter(
                                            (r) => r.id !== rule.id,
                                          ),
                                        });
                                      }}
                                      aria-label={`Delete rule ${rule.condition}`}
                                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:text-zenshi-danger"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>

                        <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                          <SwitchRow
                            label={
                              locale.startsWith("zh")
                                ? "提示词缓存亲和"
                                : "Prompt-Cache Affinity"
                            }
                            checked={settings.routing.cacheAffinityEnabled !== false}
                            onChange={(next) => {
                              void commitRouting({
                                ...settings.routing,
                                cacheAffinityEnabled: next,
                              });
                            }}
                          />
                          <SwitchRow
                            label={t("settings.secretMasking")}
                            checked={settings.routing.secretMaskingEnabled}
                            onChange={(next) => {
                              void commitRouting({
                                ...settings.routing,
                                secretMaskingEnabled: next,
                              });
                            }}
                          />
                        </div>

                        <RoutingGroupsCard
                          routing={settings.routing}
                          endpoints={settings.routing.endpoints}
                          onCommitRouting={commitRouting}
                          {...(client
                            ? {
                                onClearCooldown: async (endpointId: string) => {
                                  const nextRouting = await client.invoke("router.clearCooldown", {
                                    endpointId,
                                  });
                                  onSettingsChange?.({
                                    ...latestSettingsRef.current,
                                    routing: nextRouting,
                                  });
                                },
                              }
                            : {})}
                        />
                      </div>
                    ) : null}
                  </>
                );
              })()}
            </div>
          ) : null}

          {/* 6.2 SKILLS (`技能`) */}
          {currentTab === "skills" ? (
            <SkillsSettingsTab
              {...(client ? { client } : {})}
              {...(activeWorkspaceCwd ? { activeCwd: activeWorkspaceCwd } : {})}
              {...(onTrySkillInChat
                ? {
                    onTryInChat: (prompt: string) => {
                      onTrySkillInChat(prompt);
                      onClose?.();
                    },
                  }
                : {})}
              onNotify={(msg) => setSaveFeedback(msg)}
            />
          ) : null}

          {/* 6.25 MCP SERVERS (`MCP 服务器`) */}
          {currentTab === "mcp-servers" ? (
            <McpSettingsTab
              {...(client ? { client } : {})}
              {...(activeWorkspaceCwd ? { activeCwd: activeWorkspaceCwd } : {})}
              initialServers={plugins.filter((p) => p.category === "mcp")}
              onOpenPermissionsMcp={() => {
                setPermSubview("mcp");
                setTab("execution-permissions");
              }}
              onNotify={(msg) => setSaveFeedback(msg)}
            />
          ) : null}

          {/* 6.5 MEMORY & RULES (`记忆与规则`) */}
          {currentTab === "memory-rules" ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                    {t("settings.tab.memoryRules")}
                  </h2>
                  {memoryWorkspace ? (
                    <MemoryWorkspaceSwitcher
                      projects={projects}
                      value={memoryWorkspace.id}
                      ariaLabel={
                        locale.startsWith("zh")
                          ? "切换记忆所属项目"
                          : "Select memory project"
                      }
                      onChange={setMemoryWorkspaceId}
                    />
                  ) : null}
                </div>
                <SegmentedPill<MemoryRuleTargetId>
                  ariaLabel={t("settings.memoryFileAria")}
                  value={activeMemoryId}
                  options={[
                    { id: "user-memory", label: "USER.md" },
                    {
                      id: "global-agents",
                      label: locale.startsWith("zh") ? "全局 AGENTS.md" : "Global AGENTS.md",
                    },
                    { id: "workspace-memory", label: "MEMORY.md" },
                    {
                      id: "workspace-agents",
                      label: locale.startsWith("zh") ? "项目 AGENTS.md" : "Project AGENTS.md",
                      disabled: !hasProjectAgents,
                      ...(!hasProjectAgents
                        ? {
                            title: locale.startsWith("zh")
                              ? "打开项目后可用"
                              : "Available when a project is open",
                          }
                        : {}),
                    },
                  ]}
                  onChange={setActiveMemoryId}
                />
              </div>

              {/* Automatic Persistent Memory & Character Budget Governance Card */}
              {(() => {
                const autoMemoryEnabled = settings.appearance.autoMemory ?? true;
                const isZhMem = locale.startsWith("zh");
                const userContent = memoryBuffer(memoryState, memoryWorkspaceCwd, "user-memory").text;
                const wsContent = memoryBuffer(memoryState, memoryWorkspaceCwd, "workspace-memory").text;
                const userChars = userContent.trim().length;
                const wsChars = wsContent.trim().length;
                const userPct = Math.min(100, Math.round((userChars / 1375) * 100));
                const wsPct = Math.min(100, Math.round((wsChars / 2200) * 100));

                return (
                  <div
                    data-testid="auto-memory-governance-card"
                    className="space-y-3 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3.5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[13px] font-medium text-zenshi-fg">
                        {isZhMem ? "自动持久记忆" : "Automatic Persistent Memory"}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        data-testid="auto-memory-switch"
                        aria-checked={autoMemoryEnabled}
                        aria-label={isZhMem ? "自动持久记忆" : "Automatic Persistent Memory"}
                        onClick={() => {
                          void updateAppearance({ autoMemory: !autoMemoryEnabled });
                        }}
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150 motion-reduce:transition-none ${
                          autoMemoryEnabled ? "bg-zenshi-fg" : "bg-[var(--zenshi-fill-muted)]"
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
                            autoMemoryEnabled ? "translate-x-4" : "translate-x-1"
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-3 border-t border-zenshi-border pt-3">
                      <div>
                        <div className="text-[13px] font-medium text-zenshi-fg">
                          {isZhMem
                            ? "九段式无失忆自动上下文压缩"
                            : "Zero-Amnesia Auto Context Compaction"}
                        </div>
                        <div className="mt-0.5 text-xs text-zenshi-muted">
                          {isZhMem
                            ? "自动微压缩陈旧大输出，并在窗口临近阈值时生成九段式交接摘要与七维工作态恢复。"
                            : "Micro-compacts stale tool outputs and preserves 9-section summary + 7-pillar working state."}
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        data-testid="auto-compact-switch"
                        aria-checked={settings.appearance.autoCompact ?? true}
                        aria-label={
                          isZhMem
                            ? "九段式无失忆自动上下文压缩"
                            : "Zero-Amnesia Auto Context Compaction"
                        }
                        onClick={() => {
                          void updateAppearance({
                            autoCompact: !(settings.appearance.autoCompact ?? true),
                          });
                        }}
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150 motion-reduce:transition-none ${
                          (settings.appearance.autoCompact ?? true)
                            ? "bg-zenshi-fg"
                            : "bg-[var(--zenshi-fill-muted)]"
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
                            (settings.appearance.autoCompact ?? true)
                              ? "translate-x-4"
                              : "translate-x-1"
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-4 border-t border-zenshi-border pt-3">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zenshi-fg">
                          {t("settings.appearance.shareAgents")}
                        </div>
                        <div className="mt-0.5 text-[11px] text-zenshi-muted">
                          {t("settings.appearance.shareAgentsDesc")}
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        data-testid="share-agents-switch"
                        aria-checked={settings.appearance.shareAgentsAcrossSessions === true}
                        aria-label={t("settings.appearance.shareAgents")}
                        onClick={() => {
                          void updateAppearance({
                            shareAgentsAcrossSessions: !(
                              settings.appearance.shareAgentsAcrossSessions === true
                            ),
                          });
                        }}
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150 motion-reduce:transition-none ${
                          settings.appearance.shareAgentsAcrossSessions === true
                            ? "bg-zenshi-fg"
                            : "bg-[var(--zenshi-fill-muted)]"
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
                            settings.appearance.shareAgentsAcrossSessions === true
                              ? "translate-x-4"
                              : "translate-x-1"
                          }`}
                        />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-4 border-t border-zenshi-border pt-3 sm:grid-cols-2">
                      <div>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-mono font-medium text-zenshi-fg">USER.md</span>
                          <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                            {userChars} / 1,375 ({userPct}%)
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--zenshi-fill-muted)]">
                          <div
                            className={`h-full rounded-full transition-all duration-200 motion-reduce:transition-none ${
                              userPct < 90 ? "bg-zenshi-primary" : "bg-zenshi-warning"
                            }`}
                            style={{ width: `${userPct}%` }}
                          />
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-mono font-medium text-zenshi-fg">MEMORY.md</span>
                          <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                            {wsChars} / 2,200 ({wsPct}%)
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--zenshi-fill-muted)]">
                          <div
                            className={`h-full rounded-full transition-all duration-200 motion-reduce:transition-none ${
                              wsPct < 90 ? "bg-zenshi-success" : "bg-zenshi-warning"
                            }`}
                            style={{ width: `${wsPct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {(() => {
                const { file: activeFile, text: draftVal, saving, canSave } =
                  memoryBuffer(memoryState, memoryWorkspaceCwd, activeMemoryId);
                const missingProjectScope = activeMemoryId === "workspace-agents" && !memoryWorkspace;
                const estTokens = Math.ceil(draftVal.length / 3.8);
                const saveCurrentMemory = async () => {
                  const saved = await memoryEditor.save(memoryWorkspaceCwd, activeMemoryId);
                  if (saved === true) setSaveFeedback(t("settings.saved"));
                  if (saved === false) {
                    setSaveFeedback(locale.startsWith("zh") ? "文件未保存" : "Couldn’t save file");
                  }
                };

                return (
                  <div className="space-y-3 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span data-privacy="sensitive" className="truncate font-mono text-xs text-zenshi-muted">
                        {missingProjectScope
                          ? locale.startsWith("zh")
                            ? "未打开项目"
                            : "No project open"
                          : (activeFile?.path ?? activeMemoryId)}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                          ~{estTokens} tok
                        </span>
                        <button
                          type="button"
                          disabled={memoryState.loading || saving}
                          onClick={() => {
                            void memoryEditor.load(memoryWorkspaceCwd, activeMemoryId);
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                        >
                          <RefreshCw className="h-3 w-3" aria-hidden="true" />
                          <span>{t("settings.reload")}</span>
                        </button>
                        <button
                          type="button"
                          data-testid="memory-save-btn"
                          disabled={!canSave}
                          onClick={() => {
                            void saveCurrentMemory();
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-zenshi-primary px-2.5 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                        >
                          <Save className="h-3 w-3" aria-hidden="true" />
                          <span>{t("settings.save")}</span>
                        </button>
                      </div>
                    </div>

                    <textarea
                      rows={15}
                      disabled={!activeFile}
                      data-testid="memory-editor-textarea"
                      aria-label={activeFile?.label ?? activeMemoryId}
                      value={draftVal}
                      onChange={(e) => {
                        memoryEditor.edit(memoryWorkspaceCwd, activeMemoryId, e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                          e.preventDefault();
                          void saveCurrentMemory();
                        }
                      }}
                      placeholder={
                        activeMemoryId === "user-memory"
                          ? t("settings.userMemoryPlaceholder")
                          : activeMemoryId === "workspace-memory"
                            ? t("settings.workspaceMemoryPlaceholder")
                            : t("settings.workspaceAgentsPlaceholder")
                      }
                      className="w-full rounded-md border border-zenshi-border-strong bg-zenshi-bg px-3 py-2.5 font-mono text-xs leading-relaxed text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
                    />
                  </div>
                );
              })()}
            </div>
          ) : null}

          {/* 7. USAGE (`用量`) */}
          {currentTab === "usage" ? (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                  {t("settings.tab.usage")}
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <SegmentedPill<"month" | "7d" | "30d" | "90d" | "all">
                    ariaLabel={t("settings.usageRangeAria")}
                    value={usageRange}
                    options={[
                      {
                        id: "month",
                        label: locale.startsWith("zh") ? "本月" : "This Month",
                      },
                      { id: "7d", label: t("settings.range7d") },
                      { id: "30d", label: t("settings.range30d") },
                      {
                        id: "90d",
                        label: locale.startsWith("zh") ? "近 90 天" : "90d",
                      },
                      { id: "all", label: t("settings.rangeAll") },
                    ]}
                    onChange={setUsageRange}
                  />
                  {confirmResetLedger ? (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmResetLedger(false);
                        if (client) {
                          void client
                            .invoke("usage.resetLedger", {})
                            .then((snap) => {
                              setUsageLedger(snap);
                              setSaveFeedback(t("settings.ledgerResetDone"));
                            })
                            .catch(() => {});
                        }
                      }}
                      onBlur={() => setConfirmResetLedger(false)}
                      className="inline-flex h-7 items-center rounded-md bg-[var(--zenshi-danger-soft)] px-2.5 text-xs font-medium text-zenshi-danger"
                    >
                      {t("common.confirm")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmResetLedger(true)}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span>{t("settings.reset")}</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card sm:grid-cols-5 sm:divide-x sm:divide-y-0">
                {[
                  {
                    label: t("settings.requests"),
                    value: usageStats.requestCount.toLocaleString(),
                  },
                  {
                    label: t("settings.totalTokens"),
                    value: usageStats.totalTokens.toLocaleString(),
                  },
                  {
                    label: t("settings.models.kvCache"),
                    value: `${usageStats.cachePct}%`,
                  },
                  {
                    label: locale.startsWith("zh") ? "缓存节省" : "Cache Saved",
                    value: `$${usageStats.savedUsd.toFixed(4)}`,
                  },
                  {
                    label: t("settings.estSpend"),
                    value: `$${usageStats.totalCostUsd.toFixed(4)}`,
                  },
                ].map((card) => (
                  <div key={card.label} className="px-3.5 py-2.5">
                    <div className="text-[11px] text-zenshi-muted">{card.label}</div>
                    <div className="mt-1 font-mono text-sm font-medium tabular-nums text-zenshi-fg">
                      {card.value}
                    </div>
                  </div>
                ))}
              </div>

              {/* Connected Subscription Quota Windows inside Usage Dashboard */}
              {(() => {
                const subEps = settings.routing.endpoints.filter(
                  (ep) => ep.enabled && ep.billing === "subscription",
                );
                if (subEps.length === 0) return null;
                const isZhQ = locale.startsWith("zh");
                return (
                  <div
                    data-testid="usage-subscription-quotas"
                    className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
                  >
                    {subEps.map((ep) => {
                      const rem5h = Math.max(0, 100 - (ep.quotaUsedPct ?? 0));
                      const remWeek = Math.max(
                        0,
                        100 - (ep.quotaWeekUsedPct ?? Math.round((ep.quotaUsedPct ?? 0) * 0.35)),
                      );
                      return (
                        <div
                          key={ep.id}
                          className="space-y-2 rounded-xl border border-zenshi-border bg-zenshi-card px-3.5 py-2.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-2 font-medium text-zenshi-fg">
                              <ModelBrandIcon
                                model={ep.id.includes("copilot") ? "copilot" : ep.model}
                                label={ep.label}
                                baseUrl={ep.baseUrl}
                                className="h-4 w-4 shrink-0"
                              />
                              <span className="truncate">{ep.label}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted">
                              {isZhQ ? `5h 余量 ${rem5h}%` : `5h ${rem5h}%`} ·{" "}
                              {isZhQ ? `7d 余量 ${remWeek}%` : `7d ${remWeek}%`}
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--zenshi-fill-muted)]">
                            <div
                              className="h-full rounded-full bg-zenshi-success"
                              style={{ width: `${rem5h}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {/* Switchable Yearly (53x7) & Monthly Calendar Activity Heatmap + Classic Book Equivalence */}
              {(() => {
                const isZhUsage = locale.startsWith("zh");
                const formatCompactTokens = (n: number): string => {
                  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
                  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
                  return String(n);
                };
                const formatMetricBadge = (d: {
                  tokens: number;
                  requests: number;
                  costUsd: number;
                }): string => {
                  if (heatmapMetric === "requests") {
                    return d.requests > 0 ? `${d.requests}${isZhUsage ? "次" : " req"}` : "—";
                  }
                  if (heatmapMetric === "cost") {
                    return d.costUsd > 0 ? `$${d.costUsd.toFixed(2)}` : "—";
                  }
                  return d.tokens > 0 ? formatCompactTokens(d.tokens) : "—";
                };

                const monthShortNames = isZhUsage
                  ? ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"]
                  : ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
                const weekdayShort = isZhUsage
                  ? ["日", "一", "二", "三", "四", "五", "六"]
                  : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

                const showFloatingHeatTip = (
                  el: HTMLButtonElement | null,
                  cell: {
                    readonly key: string;
                    readonly tokens: number;
                    readonly requests: number;
                    readonly costUsd: number;
                  },
                ) => {
                  const wrap = heatmapGridWrapRef.current;
                  if (!el || !wrap) return;
                  const wrapRect = wrap.getBoundingClientRect();
                  const cellRect = el.getBoundingClientRect();
                  const rawCenter = cellRect.left - wrapRect.left + cellRect.width * 0.5;
                  const clampedLeft = Math.min(
                    Math.max(rawCenter, 92),
                    Math.max(92, wrapRect.width - 92),
                  );
                  setHoveredHeatmapTip({
                    key: cell.key,
                    tokens: cell.tokens,
                    requests: cell.requests,
                    costUsd: cell.costUsd,
                    leftPx: clampedLeft,
                    topPx: Math.max(0, cellRect.top - wrapRect.top - 6),
                  });
                };

                return (
                  <div
                    data-testid="usage-activity-heatmap-card"
                    className="space-y-3 rounded-2xl border border-zenshi-border bg-zenshi-card p-2.5"
                  >
                    {/* Header: View Mode (Grid / Month) + Metric Switcher */}
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <SegmentedPill<"year" | "month">
                          ariaLabel={isZhUsage ? "热力图时间维度" : "Heatmap view mode"}
                          value={heatmapViewMode}
                          options={[
                            {
                              id: "year",
                              label: isZhUsage ? "热力图" : "Activity Grid",
                            },
                            {
                              id: "month",
                              label: isZhUsage ? "月度日历" : "Monthly Calendar",
                            },
                          ]}
                          onChange={setHeatmapViewMode}
                        />

                        {heatmapViewMode === "month" ? (
                          <div className="inline-flex items-center gap-1 rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 text-xs">
                            <button
                              type="button"
                              aria-label={isZhUsage ? "上个月" : "Previous month"}
                              onClick={() => setHeatmapMonthOffset((v) => v - 1)}
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                            >
                              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <span className="min-w-[88px] text-center font-mono font-medium tabular-nums text-zenshi-fg">
                              {isZhUsage
                                ? `${usageHeatmapModel.targetYear}年${usageHeatmapModel.targetMonth + 1}月`
                                : `${monthShortNames[usageHeatmapModel.targetMonth]} ${usageHeatmapModel.targetYear}`}
                            </span>
                            <button
                              type="button"
                              disabled={heatmapMonthOffset >= 0}
                              aria-label={isZhUsage ? "下个月" : "Next month"}
                              onClick={() =>
                                setHeatmapMonthOffset((v) => Math.min(0, v + 1))
                              }
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35"
                            >
                              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            {heatmapMonthOffset !== 0 ? (
                              <button
                                type="button"
                                onClick={() => setHeatmapMonthOffset(0)}
                                className="rounded-md px-1.5 py-0.5 text-[11px] text-zenshi-primary hover:bg-[var(--zenshi-hover)]"
                              >
                                {isZhUsage ? "本月" : "Today"}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      <SegmentedPill<"tokens" | "requests" | "cost">
                        ariaLabel={isZhUsage ? "热力图统计指标" : "Heatmap metric"}
                        value={heatmapMetric}
                        options={[
                          { id: "tokens", label: "Tokens" },
                          { id: "requests", label: t("settings.requestsShort") },
                          { id: "cost", label: "$" },
                        ]}
                        onChange={setHeatmapMetric}
                      />
                    </div>

                    {/* KPI Pill Strip + Classic Literature Equivalence */}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 rounded-md bg-[var(--zenshi-fill-subtle)] px-2.5 py-1 text-zenshi-fg-secondary">
                        <span className="text-zenshi-muted">
                          {isZhUsage ? "活跃天数" : "Active Days"}
                        </span>
                        <span className="font-mono font-medium tabular-nums text-zenshi-fg">
                          {usageHeatmapModel.activeDays}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-md bg-[var(--zenshi-fill-subtle)] px-2.5 py-1 text-zenshi-fg-secondary">
                        <span className="text-zenshi-muted">
                          {isZhUsage ? "连续活跃" : "Streak"}
                        </span>
                        <span className="font-mono font-medium tabular-nums text-zenshi-fg">
                          {usageHeatmapModel.streak}
                          {isZhUsage ? " 天" : "d"}
                        </span>
                      </span>
                      {usageHeatmapModel.bookRatio > 0 ? (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[var(--zenshi-fill-subtle)] px-2.5 py-1 text-zenshi-fg-secondary">
                          <BookOpen className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                          <span>
                            {isZhUsage
                              ? `累计吞吐 ≈ ${usageHeatmapModel.bookRatio.toFixed(1)} 本${usageHeatmapModel.chosenBook.zh}`
                              : `≈ ${usageHeatmapModel.bookRatio.toFixed(1)}× ${usageHeatmapModel.chosenBook.en}`}
                          </span>
                        </span>
                      ) : null}
                    </div>

                    {/* Body: 26-week Contribution Grid OR Monthly Precision Calendar */}
                    {heatmapViewMode === "year" ? (
                      <div
                        ref={heatmapGridWrapRef}
                        data-testid="usage-heatmap-yearly-grid"
                        onMouseLeave={() => setHoveredHeatmapTip(null)}
                        className="relative w-full max-w-[520px] pt-1"
                      >
                        {hoveredHeatmapTip ? (
                          <div
                            role="tooltip"
                            aria-hidden="true"
                            style={{
                              left: `${hoveredHeatmapTip.leftPx}px`,
                              top: `${hoveredHeatmapTip.topPx}px`,
                              transform: "translate(-50%, -100%)",
                            }}
                            className="zenshi-heatmap-tooltip pointer-events-none absolute z-10 inline-flex items-center gap-1.5 px-2.5 py-0.5 opacity-100"
                          >
                            <span>{hoveredHeatmapTip.key}</span>
                            <span className="opacity-50">·</span>
                            <span>{hoveredHeatmapTip.tokens.toLocaleString()} tok</span>
                            <span className="opacity-50">·</span>
                            <span>
                              {hoveredHeatmapTip.requests} {t("settings.requestsShort")}
                            </span>
                            <span className="opacity-50">·</span>
                            <span>${hoveredHeatmapTip.costUsd.toFixed(4)}</span>
                          </div>
                        ) : null}

                        <div
                          style={{
                            gridTemplateColumns: `repeat(${usageHeatmapModel.weeks.length}, minmax(0, 1fr))`,
                          }}
                          className="grid w-full gap-1"
                        >
                          {usageHeatmapModel.weeks.map((wk) => (
                            <div
                              key={`wk-${wk.weekIndex}`}
                              className="flex flex-col gap-1"
                            >
                              {wk.days.map((cell) => (
                                <button
                                  key={cell.key}
                                  type="button"
                                  disabled={cell.inFuture}
                                  data-level={cell.level}
                                  onMouseEnter={(e) => {
                                    setSelectedHeatmapDay(cell.key);
                                    showFloatingHeatTip(e.currentTarget, cell);
                                  }}
                                  onFocus={(e) => {
                                    setSelectedHeatmapDay(cell.key);
                                    showFloatingHeatTip(e.currentTarget, cell);
                                  }}
                                  onBlur={() => setHoveredHeatmapTip(null)}
                                  onClick={(e) => {
                                    setSelectedHeatmapDay(cell.key);
                                    showFloatingHeatTip(e.currentTarget, cell);
                                  }}
                                  aria-label={`${cell.key}: ${cell.tokens.toLocaleString()} tokens, ${cell.requests} requests`}
                                  className={`zenshi-heatmap-cell aspect-square w-full ${
                                    cell.inFuture ? "pointer-events-none opacity-20" : ""
                                  } ${
                                    cell.isToday
                                      ? "ring-1 ring-zenshi-fg/55"
                                      : ""
                                  }`}
                                />
                              ))}
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div data-testid="usage-heatmap-monthly-grid" className="space-y-1.5">
                        <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-medium text-zenshi-muted">
                          {weekdayShort.map((wd) => (
                            <div key={wd} className="py-0.5">
                              {wd}
                            </div>
                          ))}
                        </div>

                        <div className="grid grid-cols-7 gap-1.5">
                          {usageHeatmapModel.monthCells.map((cell) =>
                            cell.kind === "blank" ? (
                              <div
                                key={cell.id}
                                className="min-h-[52px] rounded-md"
                              />
                            ) : (
                              <button
                                key={cell.key}
                                type="button"
                                disabled={cell.inFuture}
                                onMouseEnter={() => setSelectedHeatmapDay(cell.key)}
                                onFocus={() => setSelectedHeatmapDay(cell.key)}
                                onClick={() => setSelectedHeatmapDay(cell.key)}
                                title={`${cell.key} · ${cell.tokens.toLocaleString()} tok · ${cell.requests} req · $${cell.costUsd.toFixed(4)}`}
                                className={`flex min-h-[52px] flex-col justify-between rounded-md px-2 py-1.5 text-left transition-colors duration-150 motion-reduce:transition-none ${
                                  selectedHeatmapDay === cell.key
                                    ? "bg-[var(--zenshi-fill-muted)] ring-1 ring-zenshi-border-strong"
                                    : cell.level >= 4
                                      ? "bg-[color-mix(in_srgb,var(--zenshi-heatmap-h1)_22%,var(--zenshi-card))]"
                                      : cell.level >= 2
                                        ? "bg-[color-mix(in_srgb,var(--zenshi-heatmap-accent)_14%,var(--zenshi-card))]"
                                        : cell.level === 1
                                          ? "bg-[color-mix(in_srgb,var(--zenshi-heatmap-accent)_7%,var(--zenshi-card))]"
                                          : "bg-[var(--zenshi-fill-subtle)] hover:bg-[var(--zenshi-hover)]"
                                } ${cell.inFuture ? "pointer-events-none opacity-35" : ""}`}
                              >
                                <div className="flex w-full items-center justify-between">
                                  <span
                                    className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 font-mono text-[11px] tabular-nums ${
                                      cell.isToday
                                        ? "bg-zenshi-primary font-semibold text-zenshi-primary-fg"
                                        : "text-zenshi-fg-secondary"
                                    }`}
                                  >
                                    {cell.dayOfMonth}
                                  </span>
                                  <span
                                    data-level={cell.level}
                                    aria-hidden="true"
                                    className="zenshi-heatmap-cell h-3 w-3 shrink-0"
                                  />
                                </div>
                                <div className="truncate font-mono text-[11px] tabular-nums text-zenshi-fg">
                                  {formatMetricBadge(cell)}
                                </div>
                              </button>
                            ),
                          )}
                        </div>
                      </div>
                    )}

                    {/* Subtle inline note matching clean card footer (no static pill or Less/More clutter) */}
                    {heatmapViewMode === "month" && selectedHeatmapDay ? (
                      <div className="flex items-center justify-end border-t border-zenshi-border pt-2 text-[11px] font-mono tabular-nums text-zenshi-muted">
                        <span>{selectedHeatmapDay}</span>
                        <span className="mx-1.5 opacity-50">·</span>
                        <span>
                          {(usageHeatmapModel.byDay.get(selectedHeatmapDay)?.tokens ?? 0).toLocaleString()} tok
                        </span>
                        <span className="mx-1.5 opacity-50">·</span>
                        <span>
                          {usageHeatmapModel.byDay.get(selectedHeatmapDay)?.requests ?? 0}{" "}
                          {t("settings.requestsShort")}
                        </span>
                        <span className="mx-1.5 opacity-50">·</span>
                        <span>
                          ${(usageHeatmapModel.byDay.get(selectedHeatmapDay)?.costUsd ?? 0).toFixed(4)}
                        </span>
                      </div>
                    ) : null}
                  </div>
                );
              })()}

              {usageByModelRows.length > 0 ? (
                <div className="overflow-x-auto rounded-xl border border-zenshi-border bg-zenshi-card">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-zenshi-border text-[11px] text-zenshi-muted">
                        <th className="px-4 py-2.5 font-medium">{t("settings.field.model")}</th>
                        <th className="px-3 py-2.5 font-medium">{t("settings.requestsShort")}</th>
                        <th className="px-3 py-2.5 font-medium">In / Out</th>
                        <th className="px-3 py-2.5 font-medium">{t("settings.models.kvCache")}</th>
                        <th className="px-4 py-2.5 text-right font-medium">
                          {t("settings.spend")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zenshi-border">
                      {usageByModelRows.map((row) => (
                        <tr key={row.model} className="font-mono tabular-nums">
                          <td className="px-4 py-2.5 font-medium text-zenshi-fg">{row.model}</td>
                          <td className="px-3 py-2.5 text-zenshi-fg-secondary">{row.requests}</td>
                          <td className="px-3 py-2.5 text-zenshi-fg-secondary">
                            {row.inputTokens.toLocaleString()} / {row.outputTokens.toLocaleString()}
                          </td>
                          <td className="px-3 py-2.5 text-zenshi-fg-secondary">{row.cachePct}%</td>
                          <td className="px-4 py-2.5 text-right text-zenshi-fg">
                            ${row.costUsd.toFixed(4)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 8. PERMISSIONS (`权限` — Multi-Level Drill-Down Architecture) */}
          {currentTab === "execution-permissions" ? (
            <div className="space-y-6">
              {permSubview !== "main" ? (
                (() => {
                  const subviewMeta =
                    permSubview === "file"
                      ? {
                          title: t("settings.perm.fileRules"),
                          desc: t("settings.perm.fileRulesDesc"),
                          allowPlaceholder: "D:/projects/shared",
                          denyPlaceholder: ".env.production",
                          allowList: effectiveExecution.pathAllowlist ?? [],
                          denyList: effectiveExecution.pathDenylist ?? [],
                          onUpdateAllow: (next: readonly string[]) =>
                            void updateExecution({ pathAllowlist: next }),
                          onUpdateDeny: (next: readonly string[]) =>
                            void updateExecution({ pathDenylist: next }),
                        }
                      : permSubview === "command"
                        ? {
                            title: t("settings.perm.commandRules"),
                            desc: t("settings.perm.commandRulesDesc"),
                            allowPlaceholder: "git status",
                            denyPlaceholder: "rm -rf /",
                            allowList: effectiveExecution.commandAllowlist,
                            denyList: effectiveExecution.commandDenylist,
                            onUpdateAllow: (next: readonly string[]) =>
                              void updateExecution({ commandAllowlist: next }),
                            onUpdateDeny: (next: readonly string[]) =>
                              void updateExecution({ commandDenylist: next }),
                          }
                        : permSubview === "mcp"
                          ? {
                              title: t("settings.perm.mcpRules"),
                              desc: t("settings.perm.mcpRulesDesc"),
                              allowPlaceholder: "mcp__filesystem",
                              denyPlaceholder: "mcp__prod_db",
                              allowList: effectiveExecution.mcpAllowlist ?? [],
                              denyList: effectiveExecution.mcpDenylist ?? [],
                              onUpdateAllow: (next: readonly string[]) =>
                                void updateExecution({ mcpAllowlist: next }),
                              onUpdateDeny: (next: readonly string[]) =>
                                void updateExecution({ mcpDenylist: next }),
                            }
                          : {
                              title: t("settings.perm.siteRules"),
                              desc: t("settings.perm.siteRulesDesc"),
                              allowPlaceholder: "github.com",
                              denyPlaceholder: "internal.corp",
                              allowList: effectiveExecution.urlAllowlist ?? [],
                              denyList: effectiveExecution.urlDenylist ?? [],
                              onUpdateAllow: (next: readonly string[]) =>
                                void updateExecution({ urlAllowlist: next }),
                              onUpdateDeny: (next: readonly string[]) =>
                                void updateExecution({ urlDenylist: next }),
                            };

                  return (
                    <div className="space-y-5">
                      <div>
                        <button
                          type="button"
                          onClick={() => {
                            setPermSubview("main");
                            setNewAllowCmd("");
                            setNewDenyCmd("");
                          }}
                          className="mb-2 inline-flex h-8 items-center gap-1.5 rounded-md px-2 -ml-2 text-xs font-medium text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                        >
                          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t("settings.perm.back")}</span>
                        </button>
                        <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                          {subviewMeta.title}
                        </h2>
                        <p className="mt-1 max-w-[65ch] text-xs text-zenshi-muted">
                          {subviewMeta.desc}
                        </p>
                      </div>

                      <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                        {/* Allow Rules */}
                        <div className="space-y-3 px-4 py-4">
                          <div className="flex items-center justify-between">
                            <span className="text-sm font-medium text-zenshi-fg">
                              {t("settings.perm.allowedRules")}
                            </span>
                            <span className="font-mono text-xs tabular-nums text-zenshi-muted">
                              {subviewMeta.allowList.length}
                            </span>
                          </div>
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              const rule = newAllowCmd.trim();
                              if (!rule || subviewMeta.allowList.includes(rule)) return;
                              setNewAllowCmd("");
                              subviewMeta.onUpdateAllow([...subviewMeta.allowList, rule]);
                            }}
                            className="flex gap-2"
                          >
                            <input
                              type="text"
                              value={newAllowCmd}
                              onChange={(e) => setNewAllowCmd(e.target.value)}
                              placeholder={subviewMeta.allowPlaceholder}
                              aria-label={t("settings.perm.allowedRules")}
                              className="h-8 min-w-0 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg"
                            />
                            <button
                              type="submit"
                              aria-label={`Add ${t("settings.perm.allowedRules")}`}
                              className="inline-flex h-8 items-center gap-1 rounded-md bg-[var(--zenshi-fill-subtle)] px-3 text-xs font-medium text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{t("settings.models.addModelBtn")}</span>
                            </button>
                          </form>
                          {subviewMeta.allowList.length === 0 ? (
                            <div className="text-xs text-zenshi-muted">
                              {t("settings.perm.noRules")}
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {subviewMeta.allowList.map((rule) => (
                                <button
                                  key={rule}
                                  type="button"
                                  onClick={() =>
                                    subviewMeta.onUpdateAllow(
                                      subviewMeta.allowList.filter((r) => r !== rule),
                                    )
                                  }
                                  aria-label={`Remove ${rule}`}
                                  className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--zenshi-fill-subtle)] px-2.5 font-mono text-xs text-zenshi-fg-secondary hover:text-zenshi-danger"
                                >
                                  <span>{rule}</span>
                                  <X className="h-3 w-3" aria-hidden="true" />
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Deny Rules */}
                        <div className="space-y-3 px-4 py-4">
                          <div className="flex items-center justify-between">
                            <span className="text-sm font-medium text-zenshi-fg">
                              {t("settings.perm.deniedRules")}
                            </span>
                            <span className="font-mono text-xs tabular-nums text-zenshi-muted">
                              {subviewMeta.denyList.length}
                            </span>
                          </div>
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              const rule = newDenyCmd.trim();
                              if (!rule || subviewMeta.denyList.includes(rule)) return;
                              setNewDenyCmd("");
                              subviewMeta.onUpdateDeny([...subviewMeta.denyList, rule]);
                            }}
                            className="flex gap-2"
                          >
                            <input
                              type="text"
                              value={newDenyCmd}
                              onChange={(e) => setNewDenyCmd(e.target.value)}
                              placeholder={subviewMeta.denyPlaceholder}
                              aria-label={t("settings.perm.deniedRules")}
                              className="h-8 min-w-0 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg"
                            />
                            <button
                              type="submit"
                              aria-label={`Add ${t("settings.perm.deniedRules")}`}
                              className="inline-flex h-8 items-center gap-1 rounded-md bg-[var(--zenshi-fill-subtle)] px-3 text-xs font-medium text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{t("settings.models.addModelBtn")}</span>
                            </button>
                          </form>
                          {subviewMeta.denyList.length === 0 ? (
                            <div className="text-xs text-zenshi-muted">
                              {t("settings.perm.noRules")}
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {subviewMeta.denyList.map((rule) => (
                                <button
                                  key={rule}
                                  type="button"
                                  onClick={() =>
                                    subviewMeta.onUpdateDeny(
                                      subviewMeta.denyList.filter((r) => r !== rule),
                                    )
                                  }
                                  aria-label={`Remove ${rule}`}
                                  className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--zenshi-danger-soft)] px-2.5 font-mono text-xs text-zenshi-danger"
                                >
                                  <span>{rule}</span>
                                  <X className="h-3 w-3" aria-hidden="true" />
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })()
              ) : (
                <>
                  {/* Main Permissions Overview */}
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                        {scopedProjectId
                          ? `${t("settings.perm.workspaceSection")} · ${
                              projects.find((p) => p.id === scopedProjectId)?.name ?? scopedProjectId
                            }`
                          : t("settings.tab.permissions")}
                      </h2>
                      <p className="mt-1 max-w-[65ch] text-xs text-zenshi-muted">
                        {t("settings.perm.subtitle")}
                      </p>
                    </div>
                    {projects.length > 0 ? (
                      <StudioSelect<string>
                        ariaLabel={t("settings.scope")}
                        value={scope}
                        options={[
                          { value: "global", label: t("settings.scopeGlobal") },
                          ...projects.map((p) => ({ value: p.id, label: p.name })),
                        ]}
                        onChange={setScope}
                      />
                    ) : null}
                  </div>

                  {/* Workspace Scope Inheritance Toggle (when viewing a specific workspace) */}
                  {scopedProjectId ? (
                    <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                      <button
                        type="button"
                        onClick={() => {
                          void resetProjectPermissionsOverride();
                        }}
                        className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left hover:bg-[var(--zenshi-hover)]"
                      >
                        <div>
                          <div className="text-sm font-medium text-zenshi-fg">
                            {t("settings.perm.inheritGlobal")}
                          </div>
                          <div className="mt-0.5 text-xs text-zenshi-muted">
                            {t("settings.perm.inheritGlobalDesc")}
                          </div>
                        </div>
                        {!activeProjectOverride?.execution ? (
                          <Check className="h-4 w-4 shrink-0 text-zenshi-primary" aria-hidden="true" />
                        ) : null}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (!activeProjectOverride?.execution) {
                            void updateExecution({
                              policy: settings.execution.policy,
                              nonWorkspaceFileAccess: settings.execution.nonWorkspaceFileAccess,
                              internetPolicy: settings.execution.internetPolicy,
                            });
                          }
                        }}
                        className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left hover:bg-[var(--zenshi-hover)]"
                      >
                        <div>
                          <div className="text-sm font-medium text-zenshi-fg">
                            {t("settings.perm.customPreset")}
                          </div>
                          <div className="mt-0.5 text-xs text-zenshi-muted">
                            {t("settings.perm.customPresetDesc")}
                          </div>
                        </div>
                        {activeProjectOverride?.execution ? (
                          <Check className="h-4 w-4 shrink-0 text-zenshi-primary" aria-hidden="true" />
                        ) : null}
                      </button>
                    </div>
                  ) : null}

                  {/* Section 1: Permission Presets (`请求审查` / `自动` / `极速`) & Sandbox Boundary */}
                  <div className="space-y-2.5">
                    <h3 className="text-sm font-medium text-zenshi-fg">
                      {scopedProjectId
                        ? t("settings.perm.presetLabel")
                        : t("settings.perm.globalSection")}
                    </h3>
                    <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                      {(
                        [
                          {
                            id: "plan" as ExecutionPolicyMode,
                            title: locale.startsWith("zh") ? "规划只读 (Plan)" : "Plan Mode (Read-Only)",
                            desc: locale.startsWith("zh")
                              ? "物理禁止文件修改与写命令，仅允许代码调研与方案起草。"
                              : "Physically locks file writes and mutating shell commands until plan approval.",
                          },
                          {
                            id: "request-review" as ExecutionPolicyMode,
                            title: t("composer.permReview"),
                            desc: t("composer.permReviewDesc"),
                          },
                          {
                            id: "accept-edits" as ExecutionPolicyMode,
                            title: locale.startsWith("zh") ? "自动接受编辑" : "Accept Edits",
                            desc: locale.startsWith("zh")
                              ? "自动允许工作区内文件编辑，执行终端命令前仍询问。"
                              : "Auto-allow workspace file edits while still asking before shell commands.",
                          },
                          {
                            id: "proceed-in-sandbox" as ExecutionPolicyMode,
                            title: t("composer.permAuto"),
                            desc: t("composer.permAutoDesc"),
                          },
                          {
                            id: "always-proceed" as ExecutionPolicyMode,
                            title: t("composer.permTurbo"),
                            desc: t("composer.permTurboDesc"),
                          },
                        ] as const
                      ).map((opt) => {
                        const selected = effectiveExecution.policy === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              void updateExecution(resolveExecutionPresetPatch(opt.id));
                            }}
                            className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                          >
                            <div>
                              <div className="text-sm font-medium text-zenshi-fg">{opt.title}</div>
                              <div className="mt-0.5 text-xs text-zenshi-muted">{opt.desc}</div>
                            </div>
                            {selected ? (
                              <Check
                                className="h-4 w-4 shrink-0 text-zenshi-primary"
                                aria-hidden="true"
                              />
                            ) : null}
                          </button>
                        );
                      })}

                      {/* Outside-of-Workspace File Access Policy */}
                      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-zenshi-fg">
                            {t("settings.policy.nonWorkspace")}
                          </div>
                        </div>
                        <SegmentedPill<FileAccessPolicy>
                          ariaLabel={t("settings.policy.nonWorkspace")}
                          value={effectiveExecution.nonWorkspaceFileAccess}
                          options={[
                            { id: "ask", label: t("settings.perm.alwaysAsk") },
                            { id: "allow", label: t("settings.policy.allow") },
                            { id: "deny", label: t("settings.policy.deny") },
                          ]}
                          onChange={(next) => {
                            void updateExecution({ nonWorkspaceFileAccess: next });
                          }}
                        />
                      </div>

                      {/* OS Terminal Sandbox Switch */}
                      <SwitchRow
                        label={t("settings.perm.sandboxLabel")}
                        description={t("settings.perm.sandboxDesc")}
                        checked={effectiveExecution.policy !== "always-proceed"}
                        onChange={(sandboxOn) => {
                          void updateExecution(
                            resolveExecutionPresetPatch(
                              sandboxOn ? "proceed-in-sandbox" : "always-proceed",
                            ),
                          );
                        }}
                      />
                    </div>
                  </div>

                  {/* Section 2: Tool Permissions Drill-Down (`文件访问规则`, `终端命令`, `MCP 工具`) */}
                  <div className="space-y-2.5">
                    <div>
                      <h3 className="text-sm font-medium text-zenshi-fg">
                        {t("settings.perm.toolsSection")}
                      </h3>
                      <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                        {t("settings.perm.toolsDesc")}
                      </p>
                    </div>
                    <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                      {[
                        {
                          id: "file" as const,
                          label: t("settings.perm.fileRules"),
                          desc: t("settings.perm.fileRulesDesc"),
                          count:
                            (effectiveExecution.pathAllowlist?.length ?? 0) +
                            (effectiveExecution.pathDenylist?.length ?? 0),
                        },
                        {
                          id: "command" as const,
                          label: t("settings.perm.commandRules"),
                          desc: t("settings.perm.commandRulesDesc"),
                          count:
                            effectiveExecution.commandAllowlist.length +
                            effectiveExecution.commandDenylist.length,
                        },
                        {
                          id: "mcp" as const,
                          label: t("settings.perm.mcpRules"),
                          desc: t("settings.perm.mcpRulesDesc"),
                          count:
                            (effectiveExecution.mcpAllowlist?.length ?? 0) +
                            (effectiveExecution.mcpDenylist?.length ?? 0),
                        },
                      ].map((row) => (
                        <div
                          key={row.id}
                          className="flex items-center justify-between gap-4 px-4 py-3.5"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium text-zenshi-fg">
                                {row.label}
                              </span>
                              {row.count > 0 ? (
                                <span className="rounded-full bg-[var(--zenshi-fill-muted)] px-2 py-0.5 font-mono text-xs tabular-nums text-zenshi-muted">
                                  {row.count}
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-0.5 text-xs text-zenshi-muted">{row.desc}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setPermSubview(row.id)}
                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                          >
                            <span>{t("settings.perm.open")}</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Section 3: Network Permissions (`外网连接策略` + `网络访问规则`) */}
                  <div className="space-y-2.5">
                    <h3 className="text-sm font-medium text-zenshi-fg">
                      {t("settings.perm.networkSection")}
                    </h3>
                    <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                        <span className="text-sm font-medium text-zenshi-fg">
                          {t("settings.policy.internet")}
                        </span>
                        <SegmentedPill<InternetPolicy>
                          ariaLabel={t("settings.policy.internet")}
                          value={effectiveExecution.internetPolicy}
                          options={[
                            { id: "allow", label: t("settings.policy.allow") },
                            { id: "ask", label: t("settings.perm.alwaysAsk") },
                            { id: "deny", label: t("settings.policy.deny") },
                          ]}
                          onChange={(next) => {
                            void updateExecution({ internetPolicy: next });
                          }}
                        />
                      </div>

                      <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-zenshi-fg">
                              {t("settings.perm.siteRules")}
                            </span>
                            {(effectiveExecution.urlAllowlist?.length ?? 0) +
                              (effectiveExecution.urlDenylist?.length ?? 0) >
                            0 ? (
                              <span className="rounded-full bg-[var(--zenshi-fill-muted)] px-2 py-0.5 font-mono text-xs tabular-nums text-zenshi-muted">
                                {(effectiveExecution.urlAllowlist?.length ?? 0) +
                                  (effectiveExecution.urlDenylist?.length ?? 0)}
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 text-xs text-zenshi-muted">
                            {t("settings.perm.siteRulesDesc")}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setPermSubview("sites")}
                          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                        >
                          <span>{t("settings.perm.open")}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          ) : null}

          {/* 9. BROWSER (`浏览器`) */}
          {currentTab === "browser" ? (
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                  {t("settings.tab.browser")}
                </h2>
              </div>
              <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                <SwitchRow
                  label={t("browser.wireframes")}
                  checked={settings.appearance.browserDefaultWireframes ?? true}
                  onChange={(next) => {
                    void updateAppearance({ browserDefaultWireframes: next });
                  }}
                />
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <span className="text-[13px] font-medium text-zenshi-fg">
                    {t("settings.defaultViewport")}
                  </span>
                  <SegmentedPill<BrowserViewportPreset>
                    ariaLabel={t("settings.defaultViewport")}
                    value={settings.appearance.browserDefaultViewport ?? "desktop"}
                    options={[
                      { id: "desktop", label: "Desktop" },
                      { id: "tablet", label: "Tablet" },
                      { id: "mobile", label: "Mobile" },
                    ]}
                    onChange={(next) => {
                      void updateAppearance({ browserDefaultViewport: next });
                    }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 text-[13px]">
                  <div>
                    <div className="font-medium text-zenshi-fg">
                      {t("settings.sessionPartition")}
                    </div>
                    <div className="font-mono text-xs text-zenshi-muted">
                      persist:zenshi-browser
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="browser-clear-session-btn"
                    onClick={() => {
                      if (!client) return;
                      void client
                        .invoke("browser.clearSession", {})
                        .then(() => {
                          setBrowserSessionNotice(t("settings.clearedBrowserData"));
                        })
                        .catch(() => {});
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                  >
                    <Trash2 className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                    <span>{t("settings.clearSessionData")}</span>
                  </button>
                </div>
              </div>
              {browserSessionNotice ? (
                <div className="text-xs text-zenshi-success">{browserSessionNotice}</div>
              ) : null}

              {/* Built-in AI Web & Code Search Engine (`web_search`, `code_search`, `web_fetch`) */}
              <div data-testid="settings-web-search-section" className="space-y-2.5">
                <h3 className="text-[13px] font-medium text-zenshi-fg">
                  {locale.startsWith("zh") ? "内置联网与代码搜索" : "Built-in Web & Code Search"}
                </h3>
                <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                    <span className="text-[13px] font-medium text-zenshi-fg">
                      {locale.startsWith("zh") ? "首选搜索引擎" : "Preferred Search Engine"}
                    </span>
                    <StudioSelect<WebSearchBackendMode>
                      testId="settings-web-search-backend"
                      ariaLabel={
                        locale.startsWith("zh") ? "首选搜索引擎" : "Preferred Search Engine"
                      }
                      value={settings.webSearch?.preferredBackend ?? "auto"}
                      options={[
                        {
                          value: "auto",
                          label: locale.startsWith("zh")
                            ? "自动容灾环 (Exa · Parallel · DDG)"
                            : "Auto Ring (Exa · Parallel · DDG)",
                        },
                        { value: "exa", label: "Exa Neural" },
                        { value: "parallel", label: "Parallel Search" },
                        { value: "tavily", label: "Tavily" },
                        { value: "firecrawl", label: "Firecrawl" },
                        { value: "perplexity", label: "Perplexity" },
                        { value: "brave", label: "Brave Search" },
                        { value: "searxng", label: "SearXNG" },
                        { value: "ddg", label: "DuckDuckGo Lite" },
                      ]}
                      onChange={(next) => {
                        void updateWebSearch({ preferredBackend: next });
                      }}
                      className="w-60"
                    />
                  </div>

                  <div>
                    <button
                      type="button"
                      data-testid="settings-web-search-keys-toggle"
                      aria-expanded={webSearchKeysOpen}
                      onClick={() => setWebSearchKeysOpen((v) => !v)}
                      className="flex w-full items-center justify-between px-4 py-3 text-left text-[13px] font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                    >
                      <span>
                        {locale.startsWith("zh") ? "可选增强凭据" : "Optional Provider Keys"}
                      </span>
                      <ChevronRight
                        className={`h-4 w-4 text-zenshi-muted transition-transform duration-150 motion-reduce:transition-none ${
                          webSearchKeysOpen ? "rotate-90" : ""
                        }`}
                        aria-hidden="true"
                      />
                    </button>

                    {webSearchKeysOpen ? (
                      <div className="space-y-2.5 border-t border-zenshi-border px-4 py-3.5">
                        {(
                          [
                            {
                              field: "exaApiKey" as const,
                              label: "Exa API Key",
                              masked: settings.webSearch?.exaApiKeyMasked,
                              placeholder: "exa-...",
                            },
                            {
                              field: "tavilyApiKey" as const,
                              label: "Tavily API Key",
                              masked: settings.webSearch?.tavilyApiKeyMasked,
                              placeholder: "tvly-...",
                            },
                            {
                              field: "firecrawlApiKey" as const,
                              label: "Firecrawl API Key",
                              masked: settings.webSearch?.firecrawlApiKeyMasked,
                              placeholder: "fc-...",
                            },
                            {
                              field: "braveApiKey" as const,
                              label: "Brave API Key",
                              masked: settings.webSearch?.braveApiKeyMasked,
                              placeholder: "BSA...",
                            },
                            {
                              field: "perplexityApiKey" as const,
                              label: "Perplexity API Key",
                              masked: settings.webSearch?.perplexityApiKeyMasked,
                              placeholder: "pplx-...",
                            },
                          ] as const
                        ).map((item) => {
                          const draftVal = webKeyDrafts[item.field] ?? "";
                          return (
                            <div
                              key={item.field}
                              className="flex flex-wrap items-center justify-between gap-2 text-xs"
                            >
                              <span className="w-36 shrink-0 font-medium text-zenshi-fg-secondary">
                                {item.label}
                              </span>
                              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                <input
                                  type="password"
                                  value={draftVal}
                                  onChange={(e) =>
                                    setWebKeyDrafts((p) => ({
                                      ...p,
                                      [item.field]: e.target.value,
                                    }))
                                  }
                                  placeholder={item.masked ?? item.placeholder}
                                  aria-label={item.label}
                                  className="h-8 min-w-0 flex-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg"
                                />
                                <button
                                  type="button"
                                  disabled={!draftVal.trim()}
                                  onClick={() => {
                                    const clean = draftVal.trim();
                                    if (!clean) return;
                                    setWebKeyDrafts((p) => ({ ...p, [item.field]: "" }));
                                    void updateWebSearch({ [item.field]: clean });
                                  }}
                                  className="inline-flex h-8 shrink-0 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-45"
                                >
                                  {t("settings.save")}
                                </button>
                              </div>
                            </div>
                          );
                        })}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                          <span className="w-36 shrink-0 font-medium text-zenshi-fg-secondary">
                            SearXNG URL
                          </span>
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <input
                              type="url"
                              value={searxngUrlDraft}
                              onChange={(e) => setSearxngUrlDraft(e.target.value)}
                              placeholder="https://searx.example.com"
                              aria-label="SearXNG URL"
                              className="h-8 min-w-0 flex-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                void updateWebSearch({ searxngUrl: searxngUrlDraft.trim() });
                              }}
                              className="inline-flex h-8 shrink-0 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                            >
                              {t("settings.save")}
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {/* 9b. COMPUTER USE (`电脑控制`) */}
          {currentTab === "computer-use" ? (
            <ComputerUseSettingsTab
              snapshot={computerSnapshot}
              {...(onUpdateComputerSettings ? { onUpdateSettings: onUpdateComputerSettings } : {})}
              {...(onRequestComputerPermissions
                ? { onRequestPermissions: onRequestComputerPermissions }
                : {})}
              {...(onRemoveComputerAppApproval
                ? { onRemoveAppApproval: onRemoveComputerAppApproval }
                : {})}
              {...(onStopComputer ? { onStop: onStopComputer } : {})}
              {...(onRefreshComputerWindows
                ? { onRefreshWindows: onRefreshComputerWindows }
                : {})}
            />
          ) : null}

          {/* 10. ENVIRONMENT (`运行环境`) */}
          {currentTab === "about" ? (
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                  {t("settings.tab.environment")}
                </h2>
              </div>

              <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                <div className="flex items-center justify-between px-4 py-3 text-[13px]">
                  <span className="text-zenshi-fg">{t("settings.version")}</span>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <span className="font-mono text-xs tabular-nums text-zenshi-muted">
                      v{updaterState.currentVersion} ({updaterState.channel})
                    </span>
                    <button
                      type="button"
                      onClick={() => setTab("about-app")}
                      className="rounded-md px-2 py-1 text-xs text-zenshi-primary outline-none hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                    >
                      {locale.startsWith("zh") ? "更新日志" : "Release notes"}
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <span className="text-[13px] text-zenshi-fg">{t("settings.about.channel")}</span>
                  <SegmentedPill<UpdateChannel>
                    ariaLabel={t("settings.about.channel")}
                    value={updaterState.channel}
                    options={[
                      { id: "stable", label: "Stable" },
                      { id: "beta", label: "Beta" },
                      { id: "canary", label: "Canary" },
                    ]}
                    onChange={(ch) => {
                      setUpdaterState((prev) => ({ ...prev, channel: ch }));
                      if (client) {
                        void client
                          .invoke("updater.setChannel", { channel: ch })
                          .then(setUpdaterState)
                          .catch(() => {});
                      }
                    }}
                  />
                </div>
                <SwitchRow
                  label={t("settings.registry.ed25519")}
                  checked={settings.pluginsRegistry?.requireEd25519Signature ?? false}
                  onChange={(next) => {
                    void updatePluginsRegistry({ requireEd25519Signature: next });
                  }}
                />
                <SwitchRow
                  label={t("settings.registry.quarantine")}
                  checked={settings.pluginsRegistry?.quarantineEnabled ?? false}
                  onChange={(next) => {
                    void updatePluginsRegistry({ quarantineEnabled: next });
                  }}
                />
              </div>

              {/* Local Plugin Folders */}
              <div className="space-y-2.5 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3.5">
                <div className="text-xs font-medium text-zenshi-fg">
                  {t("settings.registry.localDirs")}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const dir = newPluginDir.trim();
                    const currentDirs = settings.pluginsRegistry?.localPluginDirs ?? [];
                    if (!dir || currentDirs.includes(dir)) return;
                    setNewPluginDir("");
                    void updatePluginsRegistry({
                      localPluginDirs: [...currentDirs, dir],
                    });
                  }}
                  className="flex flex-wrap gap-1.5"
                >
                  <input
                    type="text"
                    value={newPluginDir}
                    onChange={(e) => setNewPluginDir(e.target.value)}
                    placeholder="./bundles"
                    aria-label={t("settings.registry.localDirs")}
                    className="h-8 min-w-40 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg"
                  />
                  {client ? (
                    <button
                      type="button"
                      onClick={() => {
                        void client
                          .invoke("projects.pickDirectory", {})
                          .then((res) => {
                            const currentDirs = settings.pluginsRegistry?.localPluginDirs ?? [];
                            if (res.path && !currentDirs.includes(res.path)) {
                              void updatePluginsRegistry({
                                localPluginDirs: [...currentDirs, res.path],
                              });
                            }
                          })
                          .catch(() => {});
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                    >
                      <FolderOpen className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      <span>{t("plugins.browse")}</span>
                    </button>
                  ) : null}
                  <button
                    type="submit"
                    className="inline-flex h-8 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                  >
                    {t("settings.registry.addPath")}
                  </button>
                </form>

                {(settings.pluginsRegistry?.localPluginDirs?.length ?? 0) > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {(settings.pluginsRegistry?.localPluginDirs ?? []).map((dir) => (
                      <button
                        key={dir}
                        type="button"
                        aria-label={`Remove ${dir}`}
                        onClick={() => {
                          void updatePluginsRegistry({
                            localPluginDirs: (
                              settings.pluginsRegistry?.localPluginDirs ?? []
                            ).filter((d) => d !== dir),
                          });
                        }}
                        className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--zenshi-fill-subtle)] px-2 font-mono text-[11px] text-zenshi-fg-secondary hover:text-zenshi-danger"
                      >
                        <span>{dir}</span>
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={updaterBusy}
                  onClick={() => {
                    if (!client) return;
                    setUpdaterBusy(true);
                    void client
                      .invoke("updater.check", { channel: updaterState.channel })
                      .then((next) => {
                        setUpdaterState(next);
                        setUpdaterNotice(
                          next.status === "available" && next.availableRelease
                            ? `v${next.availableRelease.version} available`
                            : next.lastError
                              ? `v${next.currentVersion} (${next.status}) — ${next.lastError}`
                              : `v${next.currentVersion} (${next.status})`,
                        );
                      })
                      .catch((err: unknown) =>
                        setUpdaterNotice(
                          err instanceof Error ? err.message : "Unable to reach update feed.",
                        ),
                      )
                      .finally(() => setUpdaterBusy(false));
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-3 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("settings.checkUpdates")}</span>
                </button>

                {updaterState.status === "available" ? (
                  <button
                    type="button"
                    disabled={updaterBusy}
                    onClick={() => {
                      if (!client) return;
                      setUpdaterBusy(true);
                      void client
                        .invoke("updater.download", {})
                        .then((next) => {
                          setUpdaterState(next);
                          setUpdaterNotice(`Downloaded v${next.availableRelease?.version ?? ""}`);
                        })
                        .catch((err: unknown) =>
                          setUpdaterNotice(
                            err instanceof Error ? err.message : "Download failed.",
                          ),
                        )
                        .finally(() => setUpdaterBusy(false));
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t("settings.download")}</span>
                  </button>
                ) : null}

                {updaterState.status === "downloaded" ? (
                  <button
                    type="button"
                    disabled={updaterBusy}
                    onClick={() => {
                      if (!client) return;
                      setUpdaterBusy(true);
                      void client
                        .invoke("updater.install", {})
                        .then((res) => setUpdaterNotice(res.message))
                        .finally(() => setUpdaterBusy(false));
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t("settings.installAndRestart")}</span>
                  </button>
                ) : null}

                {updaterState.runtime.lastKnownGoodVersion &&
                updaterState.runtime.lastKnownGoodVersion !== updaterState.runtime.activeVersion ? (
                  <button
                    type="button"
                    disabled={updaterBusy}
                    onClick={() => {
                      if (!client) return;
                      setUpdaterBusy(true);
                      void client
                        .invoke("updater.rollbackRuntime", {
                          reason: "User triggered rollback from Settings",
                        })
                        .then((res) => {
                          setUpdaterState(res.state);
                          setUpdaterNotice(
                            `Runtime v${res.state.runtime.activeVersion} active`,
                          );
                        })
                        .finally(() => setUpdaterBusy(false));
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-3 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t("settings.rollbackRuntime")}</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  disabled={updaterBusy}
                  onClick={() => {
                    if (!client) return;
                    setUpdaterBusy(true);
                    void client
                      .invoke("updater.exportDiagnostics", {})
                      .then((res) => {
                        setDiagnosticsResult(res);
                        setUpdaterNotice(res.filePath ?? res.bundle.generatedAt);
                      })
                      .finally(() => setUpdaterBusy(false));
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-3 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                >
                  <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("settings.exportDiagnostics")}</span>
                </button>
              </div>

              {updaterNotice || diagnosticsResult ? (
                <div className="rounded-md border border-zenshi-border bg-zenshi-bg px-3 py-2 font-mono text-xs text-zenshi-muted">
                  {updaterNotice ?? diagnosticsResult?.bundle.redactedFieldsNote}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 11. PROJECT MANAGEMENT */}
          {currentTab === "project" ? (
            <ProjectSettingsTab
              project={projects.find((p) => p.id === selectedSettingsProjectId) ?? projects[0] ?? null}
              settings={settings}
              plugins={plugins}
              {...(client ? { client } : {})}
              {...(onSettingsChange ? { onSettingsChange } : {})}
              onSavedFeedback={setSaveFeedback}
              onOpenProjectPermissions={(projectId) => {
                setScope(projectId);
                setPermSubview("main");
                setTab("execution-permissions");
              }}
            />
          ) : null}

          {/* 12. ABOUT ZENSHI */}
          {currentTab === "about-app" ? (
            <AboutAppTab
              settings={settings}
              {...(client ? { client } : {})}
              updaterState={updaterState}
              updaterBusy={updaterBusy}
              updaterNotice={updaterNotice}
              onSetUpdaterState={setUpdaterState}
              onSetUpdaterBusy={setUpdaterBusy}
              onSetUpdaterNotice={setUpdaterNotice}
              onToggleAutoCheckUpdates={(next) => {
                void updateAppearance({ autoCheckUpdates: next });
              }}
            />
          ) : null}
        </div>
      </div>
    </div>
  );

  if (!modal) {
    return dialogInner;
  }

  return (
    <div
      onClick={() => onClose?.()}
      data-testid="settings-modal-backdrop"
      data-state={presence.state}
      className="zenshi-scrim fixed inset-x-0 bottom-0 top-[var(--zenshi-titlebar-h)] z-50 flex items-center justify-center overflow-hidden px-3 py-4"
      style={{ backgroundColor: "var(--zenshi-scrim)" }}
    >
      {dialogInner}
    </div>
  );
}

export default SettingsView;
