import { useEffect, useMemo, useState } from "react";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Search,
} from "lucide-react";
import type {
  ModelEndpointConfig,
  RoutingGroupConfig,
  ReasoningEffort,
  SubagentItem,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { redactForStreamerMode } from "../../lib/streamer-redact.js";
import { modelDisplay, safeModelLabel, subagentModelDisplay } from "../../lib/model-display.js";
import { delegationOptions } from "../../lib/delegation.js";
import { StatusRing } from "../chrome/TitleBar.js";

export interface SubagentsTabProps {
  readonly subagents: readonly SubagentItem[];
  readonly sessionTitles?: ReadonlyMap<string, string>;
  readonly shareAgentsAcrossSessions?: boolean;
  readonly endpoints?: readonly ModelEndpointConfig[];
  readonly streamerMode?: boolean;
  readonly routingGroups?: readonly RoutingGroupConfig[];
  readonly activeSubagentModel?: string;
  readonly activeSubagentEffort?: ReasoningEffort;
  readonly onUpdateAgentModels?: (next: {
    readonly subagentModel?: string | null;
    readonly swarmModel?: string | null;
    readonly subagentReasoningEffort?: ReasoningEffort | null;
  }) => void;
  readonly onOpenTranscript?: (subagent: SubagentItem) => void;
}

type StatusFilter = "all" | SubagentItem["status"];

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

function formatDurationMs(startedAt: number, completedAt?: number, nowMs = Date.now()): string {
  const elapsedMs = Math.max(0, (completedAt ?? nowMs) - startedAt);
  if (elapsedMs < 1000) return `${elapsedMs}ms`;
  const sec = elapsedMs / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

function getStatusColor(status: SubagentItem["status"]): string {
  switch (status) {
    case "running":
      return "var(--zenshi-success)";
    case "waiting":
      return "var(--zenshi-warning)";
    case "error":
      return "var(--zenshi-danger)";
    case "done":
      return "var(--zenshi-muted)";
  }
}

export function SubagentsTab({
  subagents,
  sessionTitles,
  shareAgentsAcrossSessions = false,
  endpoints = [],
  streamerMode = false,
  routingGroups = [],
  activeSubagentModel,
  activeSubagentEffort,
  onUpdateAgentModels,
  onOpenTranscript,
}: SubagentsTabProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");
  const [collapsedSessions, setCollapsedSessions] = useState<Readonly<Record<string, boolean>>>({});
  const [expandedTranscriptId, setExpandedTranscriptId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const totals = useMemo(() => {
    let running = 0;
    let totalTokens = 0;
    let cacheReadTokens = 0;
    let estimatedCostUsd = 0;

    for (const sub of subagents) {
      if (sub.status === "running") running += 1;
      totalTokens += sub.tokenUsage.totalTokens;
      cacheReadTokens += sub.tokenUsage.cacheReadTokens;
      estimatedCostUsd += sub.tokenUsage.estimatedCostUsd ?? 0;
    }

    return { running, totalTokens, cacheReadTokens, estimatedCostUsd };
  }, [subagents]);

  useEffect(() => {
    if (totals.running === 0) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [totals.running]);

  const modelLabels = useMemo(() => new Map(subagents.map((sub) => [
    sub, subagentModelDisplay(sub, endpoints, routingGroups, isZh),
  ])), [subagents, endpoints, routingGroups, isZh]);

  const groupedBySession = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = subagents.filter((sub) => {
      if (statusFilter !== "all" && sub.status !== statusFilter) return false;
      if (!q) return true;
      return `${sub.name} ${sub.role} ${sub.model} ${modelLabels.get(sub)?.title} ${sub.summary}`.toLowerCase().includes(q);
    });

    const map = new Map<string, SubagentItem[]>();
    for (const sub of filtered) {
      const list = map.get(sub.parentSessionId);
      if (list) list.push(sub);
      else map.set(sub.parentSessionId, [sub]);
    }
    return [...map.entries()];
  }, [subagents, statusFilter, query, modelLabels]);

  const toggleSession = (sessionId: string): void => {
    setCollapsedSessions((prev) => ({ ...prev, [sessionId]: !prev[sessionId] }));
  };

  const handleJumpTranscript = (sub: SubagentItem): void => {
    setExpandedTranscriptId((prev) => (prev === sub.id ? null : sub.id));
    onOpenTranscript?.(sub);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden text-zenshi-fg" data-testid="aux-subagents-tab">
      {/* Compact Telemetry Summary */}
      <div className="border-b border-zenshi-border px-4 py-3">
        {shareAgentsAcrossSessions ? (
          <div className="mb-2 text-[11px] font-medium text-zenshi-muted" title={t("settings.appearance.shareAgents")}>
            {isZh ? "所有会话 · 跨会话共享" : "All conversations · Shared"}
          </div>
        ) : null}
        <div className="grid grid-cols-3 gap-2">
          <div>
            <div className="text-[11px] text-zenshi-muted">{t("subagents.active")}</div>
            <div className="font-mono text-sm font-medium tabular-nums text-zenshi-fg">
              {totals.running}/{subagents.length}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-zenshi-muted">{t("subagents.tokens")}</div>
            <div className="font-mono text-sm font-medium tabular-nums text-zenshi-fg">
              {formatTokens(totals.totalTokens)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-zenshi-muted">{t("subagents.estCost")}</div>
            <div className="font-mono text-sm font-medium tabular-nums text-zenshi-fg">
              ${totals.estimatedCostUsd.toFixed(4)}
            </div>
          </div>
        </div>

        {/* Per-session Subagent Model & Reasoning Effort Quick Switch */}
        {onUpdateAgentModels && (endpoints.length > 0 || activeSubagentModel) ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-zenshi-border pt-2 text-[11px] text-zenshi-muted">
            <select
              value={activeSubagentModel ?? ""}
              onChange={(e) => onUpdateAgentModels({ subagentModel: e.target.value || null })}
              aria-label={isZh ? "切换当前会话子代理模型" : "Switch session subagent model"}
              className="h-6 min-w-0 flex-1 rounded-md border border-zenshi-border bg-zenshi-card px-1.5 font-mono text-[11px] text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
            >
              <option value="">{isZh ? "子代理模型：全局设置" : "Model: Global default"}</option>
              <option value="inherit">{t("subagents.modelFollowMain")}</option>
              {delegationOptions(routingGroups, endpoints, "subagent", isZh, activeSubagentModel).map((item) => (
                <option key={item.value} value={item.value}>
                  {item.value.startsWith("model/") && endpoints.some((ep) => ep.enabled && `model/${ep.id}` === item.value)
                    ? modelDisplay(item.value, endpoints, routingGroups, isZh).combined
                    : safeModelLabel(item.label) ?? "—"}
                </option>
              ))}
            </select>
            <select
              value={activeSubagentEffort ?? ""}
              onChange={(e) =>
                onUpdateAgentModels({
                  subagentReasoningEffort: (e.target.value || null) as ReasoningEffort | null,
                })
              }
              aria-label={isZh ? "子代理推理档位" : "Subagent reasoning effort"}
              className="h-6 rounded-md border border-zenshi-border bg-zenshi-card px-1.5 text-[11px] text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
            >
              <option value="">{t("subagents.effortInherit")}</option>
              <option value="none">{t("composer.thinkOff")}</option>
              <option value="low">{t("composer.thinkLow")}</option>
              <option value="medium">{t("composer.thinkMed")}</option>
              <option value="high">{t("composer.thinkHigh")}</option>
              <option value="xhigh">{t("composer.thinkXHigh")}</option>
              <option value="max">{t("composer.thinkMax")}</option>
            </select>
          </div>
        ) : null}

        {/* Search & Status Filter */}
        <div className="mt-3 flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zenshi-muted" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label={t("subagents.filterPlaceholder")}
              placeholder={t("subagents.filterPlaceholder")}
              className="h-7 w-full rounded border border-zenshi-border bg-zenshi-surface pl-7 pr-2 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
            />
          </div>
          <div className="inline-flex items-center gap-0.5 rounded border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5">
            {(["all", "running", "waiting", "done", "error"] as const).map((st) => (
              <button
                key={st}
                type="button"
                data-testid={`subagents-filter-${st}`}
                onClick={() => setStatusFilter(st)}
                className={`inline-flex h-6 items-center whitespace-nowrap rounded px-2 text-[11px] font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                  statusFilter === st
                    ? "bg-zenshi-card text-zenshi-fg"
                    : "text-zenshi-muted hover:text-zenshi-fg"
                }`}
              >
                {t(`subagents.status.${st}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Subagent Tree */}
      <div className="flex-1 overflow-y-auto px-4 pb-3 pt-0">
        {groupedBySession.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <Bot className="h-5 w-5 text-zenshi-muted" />
            <p className="mt-2 text-xs text-zenshi-muted">{t("subagents.empty")}</p>
          </div>
        ) : (
          <div className="space-y-3">
            {groupedBySession.map(([sessionId, items]) => {
              const collapsed = Boolean(collapsedSessions[sessionId]);
              const title = sessionTitles?.get(sessionId)?.trim();
              const label = title === "New Conversation" ? t("sidebar.newConversation") : title;
              const id = redactForStreamerMode(sessionId, streamerMode);
              return (
                <div key={sessionId}>
                  <button
                    type="button"
                    onClick={() => toggleSession(sessionId)}
                    aria-expanded={!collapsed}
                    title={id}
                    className="sticky top-0 z-10 -mx-4 flex w-[calc(100%+2rem)] items-center gap-1.5 border-b border-zenshi-border bg-zenshi-card px-4 py-2 text-left text-[11px] font-medium text-zenshi-muted hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  >
                    {collapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate">
                      {label ? redactForStreamerMode(label, streamerMode) : t("subagents.session", { id })}
                    </span>
                    <span className="ml-auto font-mono tabular-nums">{items.length}</span>
                  </button>

                  {!collapsed && (
                    <div className="ml-2 mt-1 space-y-2 border-l border-zenshi-border pl-3">
                      {items.map((sub) => {
                        const cachePct =
                          sub.tokenUsage.inputTokens > 0
                            ? Math.round(
                                (sub.tokenUsage.cacheReadTokens / sub.tokenUsage.inputTokens) * 100,
                              )
                            : 0;
                        const showingInline = expandedTranscriptId === sub.id;
                        const model = modelLabels.get(sub)!;

                        return (
                          <div
                            key={sub.id}
                            className="rounded-md border border-zenshi-border px-3 py-2"
                            style={{ backgroundColor: "var(--zenshi-fill-subtle)" }}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  {sub.status === "running" ? (
                                    <StatusRing
                                      testId={`subagent-status-ring-${sub.id}`}
                                      className="text-zenshi-fg-secondary"
                                    />
                                  ) : (
                                    <span
                                      className="inline-block h-2 w-2 shrink-0 rounded-full"
                                      style={{ backgroundColor: getStatusColor(sub.status) }}
                                    />
                                  )}
                                  <span className="truncate font-mono text-xs font-medium text-zenshi-fg">
                                    {sub.name}
                                  </span>
                                  <span className="text-[11px] text-zenshi-muted">
                                    {t(`subagents.status.${sub.status}`)}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1 text-[11px] text-zenshi-muted">
                                  <span className="truncate">{sub.role} ·</span>
                                  <span
                                    data-testid={`subagent-model-${sub.id}`}
                                    className="min-w-0 truncate text-zenshi-fg-secondary"
                                    title={redactForStreamerMode(model.title, streamerMode)}
                                  >
                                    {redactForStreamerMode(model.label, streamerMode)}
                                  </span>
                                </div>
                              </div>

                              <button
                                type="button"
                                onClick={() => handleJumpTranscript(sub)}
                                aria-expanded={showingInline}
                                className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] font-medium text-zenshi-fg-secondary transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                                title={sub.transcriptPath ?? "Inspect subagent transcript"}
                              >
                                <span>{t("subagents.transcript")}</span>
                                {showingInline ? (
                                  <ChevronDown className="h-3 w-3" />
                                ) : (
                                  <ExternalLink className="h-3 w-3" />
                                )}
                              </button>
                            </div>

                            {sub.summary && (
                              <p className="mt-1.5 max-w-[68ch] text-xs text-zenshi-fg-secondary">
                                {redactForStreamerMode(sub.summary, streamerMode)}
                              </p>
                            )}

                            {/* Token & Timing Footer */}
                            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-zenshi-border pt-1.5 font-mono text-[11px] tabular-nums text-zenshi-muted">
                              <span>
                                in {formatTokens(sub.tokenUsage.inputTokens)} / out{" "}
                                {formatTokens(sub.tokenUsage.outputTokens)}
                              </span>
                              <span>cache {cachePct}%</span>
                              {sub.tokenUsage.estimatedCostUsd !== undefined && (
                                <span>${sub.tokenUsage.estimatedCostUsd.toFixed(4)}</span>
                              )}
                              <span className="ml-auto inline-flex items-center gap-1">
                                <Clock className="h-3 w-3" />
                                {formatDurationMs(sub.startedAt, sub.completedAt, nowMs)}
                              </span>
                            </div>

                            {showingInline && (
                              <div
                                className="mt-2 max-h-72 space-y-2 overflow-y-auto border-t border-zenshi-border pt-2 text-xs"
                                data-testid="subagent-transcript-panel"
                              >
                                <div className="flex items-center justify-between font-mono text-[11px] text-zenshi-muted">
                                  <span>ID: {sub.id}</span>
                                  {sub.transcript && sub.transcript.length > 0 ? (
                                    <span>{t("subagents.steps", { count: sub.transcript.length })}</span>
                                  ) : null}
                                </div>
                                {sub.transcriptPath && (
                                  <div
                                    data-privacy="sensitive"
                                    className="truncate font-mono text-[11px] text-zenshi-muted"
                                  >
                                    {t("subagents.path", {
                                      path: redactForStreamerMode(sub.transcriptPath, streamerMode),
                                    })}
                                  </div>
                                )}
                                {sub.transcript && sub.transcript.length > 0 ? (
                                  <div className="space-y-1.5">
                                    {sub.transcript.map((entry) => (
                                      <div
                                        key={entry.id}
                                        className="rounded border border-zenshi-border bg-zenshi-card px-2.5 py-1.5"
                                      >
                                        <div className="mb-1 flex items-center justify-between font-mono text-[11px]">
                                          <span
                                            className={
                                              entry.role === "user"
                                                ? "font-medium text-zenshi-primary"
                                                : entry.role === "tool"
                                                  ? entry.isError
                                                    ? "font-medium text-zenshi-danger"
                                                    : "font-medium text-zenshi-fg-secondary"
                                                  : "font-medium text-zenshi-fg"
                                            }
                                          >
                                            {entry.role === "tool"
                                              ? `tool:${entry.toolName ?? "call"}`
                                              : entry.role}
                                          </span>
                                          <span className="tabular-nums text-zenshi-muted">
                                            {new Date(entry.timestamp).toLocaleTimeString()}
                                          </span>
                                        </div>
                                        {entry.thinking ? (
                                          <pre className="mb-1 max-h-24 overflow-auto whitespace-pre-wrap border-l border-zenshi-border pl-2 font-mono text-[11px] text-zenshi-muted">
                                            {entry.thinking}
                                          </pre>
                                        ) : null}
                                        {entry.content ? (
                                          <pre className="max-h-36 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-zenshi-fg-secondary">
                                            {entry.content}
                                          </pre>
                                        ) : null}
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="text-[11px] text-zenshi-muted">
                                    {sub.summary || t("subagents.noTranscript")}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
