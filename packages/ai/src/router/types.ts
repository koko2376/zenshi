/**
 * Configuration and runtime state types for `@zenshi/ai`'s smart router,
 * account/plan pool, and failover engine.
 */

import type { ModelPricing, ProtocolDialect, ReasoningEffort } from "../ir.js";

export type EndpointTier = "fast" | "balanced" | "flagship";

export type BillingMode = "local" | "free" | "subscription" | "included" | "payg";

export type RetryPolicyMode = "off" | "limited" | "infinite";

export type RetryableErrorCategory =
  | "rate-limit"
  | "server-error"
  | "timeout"
  | "network"
  | "empty-response"
  | "quota";

export interface RetryPolicyConfig {
  /** `"off"` disables same-node retries; `"limited"` retries up to `maxRetries`; `"infinite"` retries until success or abort. */
  readonly mode: RetryPolicyMode;
  /** Maximum same-node retries when `mode === "limited"` (default 3, range 1..99). */
  readonly maxRetries?: number;
  /** Initial exponential backoff delay in milliseconds (default 800). */
  readonly baseDelayMs?: number;
  /** Maximum exponential backoff cap in milliseconds (default 30000). */
  readonly maxDelayMs?: number;
  /** Eligible error categories for automatic retry. */
  readonly retryableCategories?: readonly RetryableErrorCategory[];
  /** Optional case-insensitive error message/code/status substrings that force automatic retry when matched. */
  readonly matchKeywords?: readonly string[];
}

export type RoutingStrategy =
  | "smart"
  | "orchestrator"
  | "fastest"
  | "cheapest"
  | "context-fit"
  | "drain"
  | "pace"
  | "pace-drain"
  | "free-cheap"
  | "manual"
  | "sequential"
  | "round-robin"
  | "least-used"
  | "free-first"
  | "weighted";

export type RoutingRuleConditionKind =
  | "vision"
  | "long-context"
  | "high-reasoning"
  | "fast-aux"
  | "code-refactor"
  | "always"
  | "custom";

export interface RoutingConditionRule {
  readonly id: string;
  readonly label?: string;
  readonly condition?: RoutingRuleConditionKind;
  readonly targetEndpointId?: string;
  readonly enabled?: boolean;
  /** Optional group id scope restricting this rule to a specific routing group. */
  readonly groupId?: string;
  /** Ordered backup endpoint, `group/<id>`, or `auto/<model>` targets when primary target is unavailable. */
  readonly fallbackTargets?: readonly string[];
  /** Optional reasoning effort override applied when this rule matches. */
  readonly effortOverride?: ReasoningEffort;
  /** Minimum estimated input token count (inclusive). */
  readonly minTokens?: number;
  /** Maximum estimated input token count (inclusive). */
  readonly maxTokens?: number;
  /** Require presence (`true`) or absence (`false`) of image inputs. */
  readonly hasImages?: boolean;
  /** Match subagent requests (`true`) or main-agent requests (`false`). */
  readonly isSubagent?: boolean;
  /** Match context-compaction requests (`true`) or normal requests (`false`). */
  readonly isCompaction?: boolean;
  /** Regex or substring pattern matched against prompt/system text. */
  readonly promptPattern?: string;
  /** Regex or substring pattern matched against `metadata.workspace` / `metadata.cwd`. */
  readonly workspacePattern?: string;
  /** UTC time window in `"HH:MM-HH:MM"` 24-hour format (supports overnight spans such as `"22:00-06:00"`). */
  readonly timeWindowUtc?: string;
}

/** Active account. Use the same opaque id across the provider's models. */
export interface ApiKeyEntry {
  readonly id: string;
  readonly key: string;
  /** User pause: -1 until resumed, positive Unix ms until expiry, 0/absent to resume. */
  readonly pausedUntil?: number;
  /** Exact upstream model IDs. Omitted allows all current and future models, [] allows none. */
  readonly allowedModels?: readonly string[];
  readonly headers?: Readonly<Record<string, string>>;
  readonly proxyUrl?: string;
  readonly maxConcurrency?: number;
  readonly requestsPerMinute?: number;
  readonly minIntervalMs?: number;
}

/** Safe to forward to the renderer. Never include credentials, headers or upstream bodies. */
export interface ApiKeyActivity {
  readonly endpointId: string;
  /** Portion of account-wide inflight attributed to this model. */
  readonly endpointInflight?: number;
  readonly keyId: string;
  readonly inflight: number;
  readonly status: "active" | "idle" | "cooldown" | "error";
  readonly cooldownUntil: number;
  readonly lastErrorCode?: number | string;
  readonly timestamp: number;
}

export interface ModelEndpoint {
  /** Unique identifier for this endpoint/credential node (e.g. "acct-a-sonnet", "local-ollama"). */
  readonly id: string;
  /** Optional human-friendly label for UI/telemetry displays. */
  readonly label?: string;
  /** User-defined provider name, independent of the endpoint label. */
  readonly providerLabel?: string;
  readonly dialect: ProtocolDialect;
  readonly baseUrl: string;
  /** Canonical model identifier used for capability inference and `auto/<model>` matching. */
  readonly model: string;
  /** Optional upstream wire model override or wildcard template (e.g. `"accounts/fireworks/models/*"`). */
  readonly wireModel?: string;
  /** Fixed effort levels advertised by this model on this endpoint. */
  readonly reasoningEfforts?: readonly ReasoningEffort[];
  readonly apiKey?: string;
  /** Optional multi-key rotation pool with independent per-key cooldown tracking. */
  readonly apiKeys?: readonly string[];
  /** Authoritative ordered accounts when present, including an empty eligible pool. */
  readonly apiKeyEntries?: readonly ApiKeyEntry[];
  /** Key selection policy when `apiKeys` contains multiple keys. Default: `"round-robin"`. */
  readonly keySelectionMode?: "round-robin" | "sticky-primary";
  /** Explicit upstream auth header policy (`auto` infers from key prefix/billing). */
  readonly authMode?: "auto" | "api-key" | "bearer" | "oauth";
  /** Optional maximum concurrent inflight requests allowed on this endpoint. */
  readonly maxConcurrency?: number;
  /** Optional soft requests-per-minute pacing limit for this endpoint. */
  readonly requestsPerMinute?: number;
  /** Optional minimum spacing in milliseconds between consecutive requests to this endpoint. */
  readonly minIntervalMs?: number;
  /** Optional per-endpoint HTTP/HTTPS proxy URL or `"direct"` to bypass environment proxies. */
  readonly proxyUrl?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Lower values have higher priority in `sequential` and tie-breaking. Default: 100. */
  readonly priority?: number;
  /** Positive weight used by the `weighted` strategy. Default: 1. */
  readonly weight?: number;
  /** Capability/speed tier used by the `smart` complexity strategy. Default: "balanced". */
  readonly tier?: EndpointTier;
  /** Billing tier used by `free-first`, `free-cheap`, `drain`, `pace`, and `pace-drain`. Default: "payg". */
  readonly billing?: BillingMode;
  /** Optional pricing rates for USD cost estimation. */
  readonly pricing?: ModelPricing;
  /** Optional enforceable daily USD spend cap (UTC day window). */
  readonly dailyBudgetUsd?: number;
  /** Optional enforceable monthly USD spend cap (UTC calendar month window). */
  readonly monthlyBudgetUsd?: number;
  /** Connect + Time-To-First-Token timeout in milliseconds. */
  readonly ttftTimeoutMs?: number;
  /** Overall request timeout in milliseconds. */
  readonly requestTimeoutMs?: number;
  /** Optional upstream context window override in tokens (e.g. discovered from `/v1/models`). */
  readonly contextWindow?: number;
  /** Optional upstream max output tokens override (e.g. discovered from `/v1/models`). */
  readonly maxOutputTokens?: number;
  /** Optional current 5-hour quota window utilization percentage (`0..100`). */
  readonly quotaUsedPct?: number;
  /** Optional current 7-day quota window utilization percentage (`0..100`). */
  readonly quotaWeekUsedPct?: number;
  /** Optional epoch timestamp (ms) when the current subscription quota window resets. */
  readonly quotaResetAt?: number;
  /** Whether the endpoint is active in routing. Default: true. */
  readonly enabled?: boolean;
  /** Provider pause, independent of enabled and key pauses. Same convention as ApiKeyEntry. */
  readonly pausedUntil?: number;
}

export interface RoutingGroup {
  /** Missing lists allow all roles. Empty lists allow none. */
  readonly allowedRoles?: readonly import("../ir.js").RoutingRole[];
  readonly memberRoles?: Readonly<Record<string, readonly import("../ir.js").RoutingRole[]>>;
  /** Group identifier referenced by `GenerationRequest.model` (e.g. "group/coding"). */
  readonly id: string;
  readonly strategy: RoutingStrategy;
  /** Member IDs: concrete endpoint IDs, nested `group/<childId>`, or virtual `auto/<modelName>`. */
  readonly endpointIds: readonly string[];
  readonly description?: string;
  /** Optional 1-click manual pin placing this member first when healthy while keeping remaining members as fallback. */
  readonly pinnedEndpointId?: string;
  /** Primary planner/coordinator endpoint id used by the `orchestrator` strategy. */
  readonly orchestratorEndpointId?: string;
  /** Fast worker/executor endpoint id used by the `orchestrator` strategy. */
  readonly executorEndpointId?: string;
  /** When false, keep each request on its initially selected endpoint. Defaults to true. */
  readonly enableFailover?: boolean;
  /** Optional cap on failover attempts within this group. Defaults to candidate count. */
  readonly maxFailoverAttempts?: number;
  /** Optional declarative condition routing rules evaluated before strategy ranking. */
  readonly rules?: readonly RoutingConditionRule[];
  /** Enable sticky session prompt-cache affinity across consecutive turns (default: false unless set). */
  readonly cacheAffinityEnabled?: boolean;
  /** Sticky prompt-cache affinity TTL in milliseconds (default: 300_000ms). */
  readonly cacheAffinityTtlMs?: number;
}

export type EndpointHealthStatus = "healthy" | "cooldown" | "paused" | "disabled";

export interface EndpointHealthSnapshot {
  readonly endpointId: string;
  readonly status: EndpointHealthStatus;
  readonly activeRequests: number;
  readonly totalRequests: number;
  readonly totalSuccesses: number;
  readonly totalFailures: number;
  readonly errorStreak: number;
  readonly cooldownUntil: number;
  readonly cooldownRemainingMs: number;
  readonly quotaExhaustedUntil?: number;
  readonly quota5hUsedPct?: number;
  readonly quotaWeekUsedPct?: number;
  readonly quotaResetAt?: number;
  readonly avgTtftMs?: number;
  readonly avgTps?: number;
  readonly dailySpendUsd?: number;
  readonly monthlySpendUsd?: number;
  readonly reservedSpendUsd?: number;
  readonly budgetExhausted?: boolean;
  readonly healthyKeyCount?: number;
  readonly totalKeyCount?: number;
  readonly lastErrorCode?: number | string;
  readonly lastErrorMessage?: string;
  readonly lastLatencyMs?: number;
  readonly lastUsedAt: number;
}

export interface PersistedKeyHealthState {
  /** Prefer stable account identity when the active key order has changed. */
  readonly keyId?: string;
  readonly cooldownUntil: number;
  readonly quotaExhaustedUntil?: number;
  readonly errorStreak?: number;
}

export interface PersistedEndpointHealthState {
  readonly endpointId: string;
  readonly totalRequests?: number;
  readonly totalSuccesses?: number;
  readonly totalFailures?: number;
  readonly errorStreak?: number;
  readonly cooldownUntil?: number;
  readonly quotaExhaustedUntil?: number;
  readonly quota5hUsedPct?: number;
  readonly quotaWeekUsedPct?: number;
  readonly quotaResetAt?: number;
  readonly avgTtftMs?: number;
  readonly avgTps?: number;
  readonly lastErrorCode?: number | string;
  readonly lastErrorMessage?: string;
  readonly lastLatencyMs?: number;
  readonly lastUsedAt?: number;
  readonly dailySpendUsd?: number;
  readonly dailySpendDayKey?: string;
  readonly monthlySpendUsd?: number;
  readonly monthlySpendMonthKey?: string;
  readonly keyStatesByIndex?: Readonly<Record<string, PersistedKeyHealthState>>;
}

export interface PoolHealthSnapshot {
  readonly version: 1;
  readonly exportedAt: number;
  readonly endpoints: Readonly<Record<string, PersistedEndpointHealthState>>;
}

export type ComplexityLevel = "simple" | "moderate" | "complex";

export interface RequestComplexityAssessment {
  readonly level: ComplexityLevel;
  readonly score: number;
  readonly reasons: readonly string[];
}

export interface StrategySelection {
  readonly candidates: readonly ModelEndpoint[];
  readonly reason: string;
  readonly decisionSteps?: readonly string[];
  readonly complexity?: RequestComplexityAssessment;
  readonly matchedRuleId?: string;
  readonly effortOverride?: ReasoningEffort;
  readonly cacheAffinityHit?: boolean;
}

export interface RoutePlanResult {
  readonly groupId: string;
  readonly strategy: string;
  readonly selectionReason: string;
  readonly candidates: readonly ModelEndpoint[];
  readonly decisionSteps: readonly string[];
  readonly matchedRuleId?: string;
  readonly effortOverride?: ReasoningEffort;
  readonly cacheAffinityHit?: boolean;
  readonly maxAttempts?: number;
  readonly cacheAffinityEnabled?: boolean;
  readonly cacheAffinityTtlMs?: number;
}
