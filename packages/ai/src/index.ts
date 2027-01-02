/**
 * `@zenshi/ai` — Unified multi-protocol streaming IR, 4-dialect bidirectional
 * translators, smart 6-strategy model router with auto-failover, real-time
 * route telemetry, opt-in stream-safe secret masking, and local loopback HTTP
 * gateway.
 */

// Unified Internal Streaming IR
export {
  assistantMessage,
  collectStreamResponse,
  createTokenUsage,
  EMPTY_USAGE,
  estimateUsageCostUsd,
  extractMessageText,
  getConversationMessages,
  normalizeSystemParts,
  safeParseToolArguments,
  textPart,
  toolResultMessage,
  userMessage,
  type CacheControl,
  type CollectedResponse,
  type ContentPart,
  type DoneEvent,
  type ErrorEvent,
  type GenerationRequest,
  type RoutingRole,
  type ImagePart,
  type ImageSource,
  type JsonSchema,
  type Message,
  type MessageRole,
  type ModelPricing,
  type PersistentReasoningMode,
  type ProtocolDialect,
  type ReasoningEffort,
  type RouteSelectedEvent,
  type ResponsesReasoningItem,
  type ResponsesReasoningState,
  type ResponsesOutputSlot,
  type StopReason,
  type StreamErrorInfo,
  type StreamEvent,
  type TextDeltaEvent,
  type TextPart,
  type ThinkingDeltaEvent,
  type ThinkingPart,
  type TokenUsage,
  type ToolArgumentParseResult,
  type ToolCallDeltaEvent,
  type ToolCallEndEvent,
  type ToolCallPart,
  type ToolCallStartEvent,
  type ToolChoice,
  type ToolDefinition,
  type ToolResultPart,
  type UsageEvent,
} from "./ir.js";

export { mergeResponsesReasoning, responsesScope } from "./responses-reasoning.js";
export { COMPACTION_DEADLINE_MS, compactionFirstResponseMs } from "./compaction.js";

// Zero-dep SSE Parser & Encoder
export {
  formatSseEvent,
  parseSseStream,
  SseDecoder,
  type ParseSseOptions,
  type SseEvent,
  type SseSource,
} from "./sse.js";

// Bidirectional 4-Dialect Translators
export {
  anthropicMessagesTranslator,
  geminiTranslator,
  getTranslator,
  openaiChatTranslator,
  openaiResponsesTranslator,
  SUPPORTED_DIALECTS,
  type DecodeStreamContext,
  type EndpointAuthContext,
  type InboundDecodeMeta,
  type OutboundEncodeMeta,
  type OutboundHttpRequest,
  type ProtocolTranslator,
} from "./translators/index.js";
export {
  CLIENT_CLOCK_SLEEP_TOOL_DEF,
  CLIENT_CLOCK_SLEEP_TOOL_NAME,
  classifyResponsesPersistentReject,
  hasClientClockTool,
  parsePersistentDeadlineMs,
  pollBackgroundResponse,
  retrieveOpenAIResponse,
  type PollBackgroundResponseOptions,
  type ResponsesDecodeStreamContext,
  type ResponsesPersistentRejectKind,
} from "./translators/openai-responses.js";
export {
  createThinkTagStreamSplitter,
  type ThinkTagSplitChunk,
} from "./translators/openai-chat.js";

// Real-Time Route Telemetry
export {
  RouteTelemetryBus,
  type RouteCompleteEvent,
  type RouteDispatchEvent,
  type RouteErrorEvent,
  type RouteFailoverEvent,
  type RouteHopEvent,
  type RouteTelemetryAnyListener,
  type RouteTelemetryBusOptions,
  type RouteTelemetryEventMap,
  type RouteTelemetryEventName,
  type RouteTelemetryListener,
  type RouteTelemetryRecord,
} from "./telemetry.js";

// Smart Router, Account Pool & Auto-Failover
export {
  AccountPool,
  DispatchScheduler,
  type ApiKeyActivity,
  type ApiKeyEntry,
  buildAppAttributionHeaders,
  classifyHttpFailure,
  classifyRequestComplexity,
  classifyThrownFailure,
  createLocalAwareFetch,
  directNodeFetch,
  executeWithFailover,
  hasActiveEnvProxy,
  isSpecialLocalOrVirtualHost,
  parseRetryAfterMs,
  RequestTimeoutError,
  sanitizeRequestForDialect,
  clearCopilotSessionCache,
  extractQuotaWindowHeaders,
  isAnthropicOAuthToken,
  isGeminiOAuthToken,
  parseResetDurationMs,
  resolveEndpointRuntimeAuth,
  SmartRouter,
  StrategyPlanner,
  TtftTimeoutError,
  ZENSHI_CLIENT_REFERER,
  ZENSHI_CLIENT_TITLE,
  ZENSHI_CLIENT_USER_AGENT,
  type AccountPoolOptions,
  type AfterRequestErrorContext,
  type AfterRequestErrorHook,
  type AfterRequestErrorResult,
  type AppAttributionIdentity,
  type BeforeSendRequestContext,
  type BeforeSendRequestHook,
  type BeforeSendRequestResult,
  type BillingMode,
  type QuotaWindowTelemetry,
  type ComplexityLevel,
  type EndpointHealthSnapshot,
  type EndpointHealthStatus,
  type EndpointTier,
  type FailoverExecutionOptions,
  type FailureRecordInput,
  type ModelEndpoint,
  type RequestComplexityAssessment,
  type RetryPolicyConfig,
  type RetryPolicyMode,
  type RetryableErrorCategory,
  type RouterStreamOptions,
  type RoutingConditionRule,
  type RoutingGroup,
  type RoutingRuleConditionKind,
  type RoutingStrategy,
  type SmartRouterOptions,
  type StrategySelection,
  type SuccessRecordMetrics,
} from "./router/index.js";

// Opt-In Local Secret Masker
export {
  computeShannonEntropy,
  restoreStreamEvents,
  SecretMasker,
  type SecretMaskerOptions,
  type SecretMaskResult,
  type SecretPatternRule,
  type StreamRestorer,
  type StreamRestorerOptions,
} from "./privacy/secret-masker.js";

// Optional Local Loopback HTTP Gateway
export {
  createLocalGateway,
  LocalGateway,
  type LocalGatewayAddress,
  type LocalGatewayOptions,
} from "./gateway/http-server.js";

// Production Model Capability & Provider Parameter Compatibility Matrix
export {
  clampMaxTokensToContextWindow,
  inferModelCapabilities,
  resolveWireEffort,
  isProviderContextOverflowError,
  lookupCatalogContextWindow,
  resolveGemini25ThinkingBudget,
  toGeminiThinkingLevel,
  type GeminiThinkingWireMode,
  type ResolvedModelCapabilities,
} from "./model-capabilities.js";
