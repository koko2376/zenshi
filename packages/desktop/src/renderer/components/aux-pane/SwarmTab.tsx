import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleDot,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  GitBranch,
  Hash,
  Image as ImageIcon,
  LayoutGrid,
  MessageSquare,
  Network,
  Pause,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import type {
  ModelEndpointConfig,
  RoutingGroupConfig,
  SwarmBoardMessageItem,
  SwarmMemberItem,
  SwarmMemberModelUpdate,
  SwarmMemberState,
  SwarmOverviewSnapshot,
  SwarmPlanThreadItem,
  SwarmScreenshotItem,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { swarmLabels } from "../../lib/swarm-labels.js";
import { eligibleGroups, swarmDefaultGroups } from "../../lib/delegation.js";
import { displayEndpoint, displayGroup, endpointDisplay, modelDisplay, safeModelLabel } from "../../lib/model-display.js";
import { displayBoardMessage } from "../../lib/swarm-model-messages.js";
import { buildOrderedProviderGroups } from "../../lib/model-grouping.js";
import { ModelBrandIcon } from "../common/ModelBrandIcon.js";
import { useSwarmBoardHistory, type ReadSwarmBoard } from "./SwarmBoardHistory.js";

export type SwarmEffortOption = "default" | "none" | "low" | "medium" | "high" | "xhigh" | "max";
export type { SwarmMemberModelUpdate };

export interface SwarmTabProps {
  readonly swarm: SwarmOverviewSnapshot;
  readonly endpoints?: readonly ModelEndpointConfig[];
  readonly routingGroups?: readonly RoutingGroupConfig[];
  readonly providerOrder?: readonly string[];
  readonly activeSwarmModel?: string;
  readonly mainModel?: string;
  readonly defaultModel?: string;
  readonly onUpdateSwarmModel?: (model: string | null) => void;
  readonly onUpdateMemberModels?: (
    updates: readonly SwarmMemberModelUpdate[],
  ) => void | Promise<void>;
  readonly swarmPaused?: boolean;
  readonly onPauseSwarm?: () => void | Promise<void>;
  readonly onResumeSwarm?: () => void | Promise<void>;
  readonly onDiscardSwarm?: () => void | Promise<void>;
  readonly onReadBoard?: ReadSwarmBoard;
  readonly maxParallelWorkers?: number;
  readonly onUpdateMaxParallelWorkers?: (next: number | undefined) => void;
  readonly onOpenConcurrencySettings?: () => void;
  readonly onRefresh?: () => void;
}

export interface ResolvedSwarmMemberModel {
  readonly label: string;
  readonly raw: string;
  readonly isInherited: boolean;
  readonly isInternalGroup: boolean;
}

const INTERNAL_GROUP_ID_RE = /^group\/g-[a-z0-9_-]+$/i;

const SWARM_EFFORT_OPTIONS: readonly {
  readonly value: SwarmEffortOption;
  readonly zh: string;
  readonly en: string;
}[] = [
  { value: "default", zh: "默认", en: "Default" },
  { value: "none", zh: "关闭", en: "None" },
  { value: "low", zh: "低 (low)", en: "low" },
  { value: "medium", zh: "中 (medium)", en: "medium" },
  { value: "high", zh: "高 (high)", en: "high" },
  { value: "xhigh", zh: "超高 (xhigh)", en: "xhigh" },
  { value: "max", zh: "最大 (max)", en: "max" },
];

export function isInternalRoutingGroupId(rawModel: string | undefined): boolean {
  if (!rawModel) return false;
  return INTERNAL_GROUP_ID_RE.test(rawModel.trim());
}

/**
 * Resolve the effective human-readable model label for a Swarm member card.
 * Never exposes internal `group/g-xxx` routing IDs or a stale `inherit` pill
 * when an explicit model or active Swarm session model is configured.
 */
export function resolveSwarmMemberEffectiveModel(
  memberModel: string | undefined,
  activeSwarmModel: string | undefined,
  endpoints: readonly ModelEndpointConfig[] = [],
  isZh = false,
  routingGroups: readonly RoutingGroupConfig[] = [],
): ResolvedSwarmMemberModel {
  const memberRaw = memberModel?.trim() ?? "";
  const swarmRaw = activeSwarmModel?.trim() ?? "";
  const memberIsFallback =
    !memberRaw || memberRaw === "inherit" || memberRaw === "default";
  const memberGroup = displayGroup(memberRaw, routingGroups);
  const swarmGroup = displayGroup(swarmRaw, routingGroups);
  const memberIsInternal = !memberGroup && isInternalRoutingGroupId(memberRaw);
  const swarmIsExplicit =
    swarmRaw.length > 0 &&
    swarmRaw !== "inherit" &&
    swarmRaw !== "default" &&
    (Boolean(swarmGroup) || !isInternalRoutingGroupId(swarmRaw));

  if (!memberIsFallback && !memberIsInternal) {
    return {
      label: modelDisplay(memberRaw, endpoints, routingGroups, isZh).model,
      raw: memberRaw,
      isInherited: false,
      isInternalGroup: false,
    };
  }

  if (swarmIsExplicit) {
    return {
      label: modelDisplay(swarmRaw, endpoints, routingGroups, isZh).model,
      raw: swarmRaw,
      isInherited: true,
      isInternalGroup: memberIsInternal,
    };
  }

  return {
    label: isZh ? "跟随主对话" : "Follow main",
    raw: memberRaw || "inherit",
    isInherited: true,
    isInternalGroup: memberIsInternal,
  };
}

export function formatSwarmConcurrencyLabel(
  maxParallelWorkers: number | undefined,
  t: (key: "swarm.concurrency.unlimited" | "swarm.concurrency.cap", vars?: Record<string, string | number>) => string,
): string {
  if (typeof maxParallelWorkers === "number" && Number.isFinite(maxParallelWorkers) && maxParallelWorkers >= 1) {
    return t("swarm.concurrency.cap", { count: Math.floor(maxParallelWorkers) });
  }
  return t("swarm.concurrency.unlimited");
}

export function SwarmConcurrencyBadge({
  maxParallelWorkers,
  onUpdate,
  onOpenSettings,
}: {
  readonly maxParallelWorkers?: number;
  readonly onUpdate?: (next: number | undefined) => void;
  readonly onOpenSettings?: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() =>
    typeof maxParallelWorkers === "number" && maxParallelWorkers >= 1
      ? String(Math.floor(maxParallelWorkers))
      : "",
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(
      typeof maxParallelWorkers === "number" && maxParallelWorkers >= 1
        ? String(Math.floor(maxParallelWorkers))
        : "",
    );
    const onPointerDown = (ev: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open, maxParallelWorkers]);

  const badgeLabel = formatSwarmConcurrencyLabel(maxParallelWorkers, t);
  const isCapped =
    typeof maxParallelWorkers === "number" &&
    Number.isFinite(maxParallelWorkers) &&
    maxParallelWorkers >= 1;

  const commitDraft = () => {
    if (!onUpdate) return;
    const raw = draft.trim();
    if (raw === "") {
      onUpdate(undefined);
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const val = Number(raw);
    if (Number.isFinite(val) && val === 0) {
      onUpdate(0);
    } else if (Number.isFinite(val) && val >= 1) {
      onUpdate(Math.floor(val));
    }
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div
      ref={containerRef}
      className="relative shrink-0"
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        data-testid="swarm-concurrency-badge"
        aria-label={t("swarm.concurrency.title")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 font-mono text-[11px] tabular-nums outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
          isCapped
            ? "border-zenshi-border-strong bg-[var(--zenshi-fill-muted)] text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
            : "border-zenshi-border bg-zenshi-card text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
        }`}
      >
        <span>{badgeLabel}</span>
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={t("swarm.concurrency.title")}
          data-testid="swarm-concurrency-popover"
          className="absolute right-0 z-40 mt-1 w-60 overflow-hidden rounded-xl border border-zenshi-border-strong bg-zenshi-card text-xs text-zenshi-fg"
          style={{ boxShadow: "var(--zenshi-shadow-md)" }}
        >
          <div className="p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-zenshi-fg">
              {t("swarm.concurrency.title")}
            </span>
            <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
              {badgeLabel}
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-zenshi-muted">
            {t("swarm.concurrency.hint")}
          </p>
          {onUpdate ? (
            <form
              className="mt-2.5 flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                commitDraft();
              }}
            >
              <input
                type="number"
                min={0}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                data-testid="swarm-concurrency-input"
                placeholder={t("swarm.concurrency.unlimited")}
                className="h-7 min-w-0 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2 text-right font-mono text-[11px] tabular-nums text-zenshi-fg outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
              />
              <button
                type="submit"
                data-testid="swarm-concurrency-apply"
                className="inline-flex h-7 shrink-0 items-center rounded-md bg-zenshi-fg px-2.5 text-[11px] font-medium text-zenshi-bg outline-none transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
              >
                {t("swarm.concurrency.save")}
              </button>
            </form>
          ) : null}
          {onUpdate || onOpenSettings ? (
            <div className="mt-2 flex items-center justify-between gap-2 border-t border-zenshi-border pt-2">
              {onUpdate ? (
                <button
                  type="button"
                  data-testid="swarm-concurrency-reset"
                  onClick={() => {
                    onUpdate(undefined);
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                  className="rounded px-1.5 py-0.5 text-[11px] text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                >
                  {t("swarm.concurrency.unlimited")}
                </button>
              ) : (
                <span />
              )}
              {onOpenSettings ? (
                <button
                  type="button"
                  data-testid="swarm-concurrency-open-settings"
                  onClick={() => {
                    setOpen(false);
                    onOpenSettings();
                  }}
                  className="rounded px-1.5 py-0.5 text-[11px] font-medium text-zenshi-primary outline-none hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                >
                  {t("swarm.concurrency.openSettings")}
                </button>
              ) : null}
            </div>
          ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function swarmProviderGroups(endpoints: readonly ModelEndpointConfig[], providerOrder?: readonly string[]) {
  return buildOrderedProviderGroups(endpoints, providerOrder).map((group) => {
    const first = group.endpoints.find((ep) => ep.providerLabel?.trim()) ?? group.endpoints[0]!;
    const { provider, model } = endpointDisplay(first);
    return { ...group, label: provider || model };
  });
}

export function SwarmModelPicker({
  endpoints,
  routingGroups = [],
  providerOrder,
  activeSwarmModel,
  onSelect,
  followMainLabel,
  ariaLabel,
}: {
  readonly endpoints: readonly ModelEndpointConfig[];
  readonly routingGroups?: readonly RoutingGroupConfig[];
  readonly providerOrder?: readonly string[];
  readonly activeSwarmModel?: string;
  readonly onSelect: (model: string | null) => void;
  readonly followMainLabel: string;
  readonly ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const { locale } = useI18n();
  const zh = locale.startsWith("zh");
  const globalLabel = zh ? "全局设置" : "Global default";
  const activeRoute = displayGroup(activeSwarmModel ?? "", routingGroups);
  const [focusedLevel, setFocusedLevel] = useState<"providers" | "models">("providers");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const enabledEndpoints = useMemo(
    () => endpoints.filter((ep) => ep.enabled),
    [endpoints],
  );
  const groups = useMemo(
    () => swarmProviderGroups(enabledEndpoints, providerOrder),
    [enabledEndpoints, providerOrder],
  );

  const matchedEndpoint = useMemo(
    () => activeSwarmModel && !activeRoute && activeSwarmModel !== "inherit"
      ? displayEndpoint(activeSwarmModel, enabledEndpoints) : undefined,
    [activeSwarmModel, activeRoute, enabledEndpoints],
  );

  const activeProviderKey = useMemo(() => {
    if (matchedEndpoint) {
      const hit = groups.find((g) => g.endpoints.some((e) => e.id === matchedEndpoint.id));
      if (hit) return hit.key;
    }
    return groups[0]?.key ?? null;
  }, [matchedEndpoint, groups]);

  const [selectedProviderKey, setSelectedProviderKey] = useState<string | null>(
    activeProviderKey,
  );
  const [selectedModelIdx, setSelectedModelIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setSelectedProviderKey(activeProviderKey);
      setFocusedLevel("providers");
      const targetGroup = groups.find((g) => g.key === activeProviderKey) ?? groups[0];
      const modelIdx =
        matchedEndpoint && targetGroup
          ? Math.max(0, targetGroup.endpoints.findIndex((e) => e.id === matchedEndpoint.id))
          : 0;
      setSelectedModelIdx(modelIdx);
    }
  }, [open, activeProviderKey, groups, matchedEndpoint]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const activeGroup =
    groups.find((g) => g.key === selectedProviderKey) ?? groups[0] ?? null;

  const triggerLabel = matchedEndpoint ? endpointDisplay(matchedEndpoint).combined
    : activeRoute || /^auto\//i.test(activeSwarmModel ?? "") ? modelDisplay(activeSwarmModel, endpoints, routingGroups, zh).combined
    : !activeSwarmModel ? globalLabel : activeSwarmModel === "inherit" ? followMainLabel : zh ? "不可用" : "Unavailable";

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.target !== triggerRef.current || groups.length === 0) return;

    const currentGroupIdx = Math.max(
      0,
      groups.findIndex((g) => g.key === activeGroup?.key),
    );
    if (focusedLevel === "providers") {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        const nextIdx = (currentGroupIdx + 1) % groups.length;
        setSelectedProviderKey(groups[nextIdx]!.key);
        setSelectedModelIdx(0);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        const prevIdx = (currentGroupIdx - 1 + groups.length) % groups.length;
        setSelectedProviderKey(groups[prevIdx]!.key);
        setSelectedModelIdx(0);
      } else if (e.key === "ArrowRight" || e.key === "Enter") {
        e.preventDefault();
        setFocusedLevel("models");
        setSelectedModelIdx(0);
      }
    } else if (activeGroup && activeGroup.endpoints.length > 0) {
      const len = activeGroup.endpoints.length;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setFocusedLevel("providers");
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedModelIdx((i) => (i + 1) % len);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedModelIdx((i) => (i - 1 + len) % len);
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const picked = activeGroup.endpoints[selectedModelIdx];
        if (picked) {
          onSelect(`model/${picked.id}`);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    }
  };

  return (
    <div
      ref={containerRef}
      className="relative"
      onKeyDown={handleKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        data-testid="swarm-model-picker-trigger"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-6 max-w-[208px] items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-2 text-[11px] text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
      >
        {matchedEndpoint ? (
          <ModelBrandIcon
            model={matchedEndpoint.model}
            label={matchedEndpoint.label}
            baseUrl={matchedEndpoint.baseUrl}
            className="h-3.5 w-3.5 shrink-0"
          />
        ) : null}
        <span className="min-w-0 truncate" title={triggerLabel}>{triggerLabel}</span>
        <ChevronDown className="h-3 w-3 shrink-0 text-zenshi-muted" aria-hidden="true" />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={ariaLabel}
          data-testid="swarm-model-picker-popover"
          className="absolute right-0 z-40 mt-1 w-[304px] max-w-[90vw] overflow-hidden rounded-xl border border-zenshi-border-strong bg-zenshi-card text-[11px]"
          style={{ boxShadow: "var(--zenshi-shadow-md)" }}
        >
          <button
            type="button"
            onClick={() => { onSelect(null); setOpen(false); triggerRef.current?.focus(); }}
            className="flex w-full items-center justify-between px-2.5 py-2 text-left outline-none hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset"
          >
            {globalLabel}
            {!activeSwarmModel ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : null}
          </button>
          <button
            type="button"
            data-testid="swarm-model-follow-main"
            onClick={() => {
              onSelect("inherit");
              setOpen(false);
              triggerRef.current?.focus();
            }}
            className={`flex w-full items-center justify-between gap-2 border-b border-zenshi-border px-2.5 py-2 text-left transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
              activeSwarmModel === "inherit" ? "font-medium text-zenshi-fg" : "text-zenshi-fg-secondary"
            }`}
          >
            <span className="truncate">{followMainLabel}</span>
            {activeSwarmModel === "inherit" ? (
              <Check className="h-3.5 w-3.5 shrink-0 text-zenshi-primary" aria-hidden="true" />
            ) : null}
          </button>

          <RouteOptions groups={routingGroups} value={activeRoute?.id ?? activeSwarmModel} onPick={(id) => {
            onSelect(id);
            setOpen(false);
            triggerRef.current?.focus();
          }} />
          {/* 2-level Provider -> Model selector */}
          <div className="grid max-h-60 grid-cols-[minmax(112px,1fr)_minmax(140px,1.25fr)] divide-x divide-zenshi-border">
            <div
              role="listbox"
              aria-label="Providers"
              data-testid="swarm-model-provider-list"
              className="overflow-y-auto p-1"
            >
              {groups.map((grp) => {
                const isActive = activeGroup?.key === grp.key;
                const firstEp = grp.endpoints[0];
                return (
                  <button
                    key={grp.key}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-testid={`swarm-provider-option-${firstEp?.id}`}
                    onMouseEnter={() => {
                      setSelectedProviderKey(grp.key);
                      setSelectedModelIdx(0);
                    }}
                    onClick={() => {
                      setSelectedProviderKey(grp.key);
                      setFocusedLevel("models");
                      setSelectedModelIdx(0);
                    }}
                    className={`flex w-full items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                      isActive
                        ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                        : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {firstEp ? (
                        <ModelBrandIcon
                          model={firstEp.model}
                          label={grp.label}
                          baseUrl={firstEp.baseUrl}
                          className="h-3.5 w-3.5 shrink-0"
                        />
                      ) : null}
                      <span className="truncate" title={grp.label}>{grp.label}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-0.5 text-zenshi-muted tabular-nums">
                      <span>{grp.endpoints.length}</span>
                      <ChevronRight className="h-3 w-3" aria-hidden="true" />
                    </span>
                  </button>
                );
              })}
            </div>

            <div
              role="listbox"
              aria-label="Models"
              data-testid="swarm-model-option-list"
              className="overflow-y-auto p-1"
            >
              {activeGroup ? (
                activeGroup.endpoints.map((ep, idx) => {
                  const isSelected = matchedEndpoint?.id === ep.id;
                  const isKeyboardFocus =
                    focusedLevel === "models" && idx === selectedModelIdx;
                  return (
                    <button
                      key={ep.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-testid={`swarm-model-option-${ep.id}`}
                      onMouseEnter={() => {
                        setFocusedLevel("models");
                        setSelectedModelIdx(idx);
                      }}
                      onClick={() => {
                        onSelect(`model/${ep.id}`);
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                      className={`flex w-full items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-left font-mono transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                        isSelected
                          ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                          : isKeyboardFocus
                            ? "bg-[var(--zenshi-hover)] text-zenshi-fg"
                            : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
                      }`}
                    >
                      <span className="min-w-0 truncate">{endpointDisplay(ep).model}</span>
                      {isSelected ? (
                        <Check
                          className="h-3.5 w-3.5 shrink-0 text-zenshi-primary"
                          aria-hidden="true"
                        />
                      ) : null}
                    </button>
                  );
                })
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function RouteOptions({ groups, value, onPick }: {
  groups: readonly RoutingGroupConfig[];
  value?: string | null;
  onPick: (id: string) => void;
}) {
  const { locale } = useI18n();
  if (!groups.length) return null;
  return (
    <div className="max-h-32 overflow-y-auto border-b border-zenshi-border px-1.5 py-1">
      <div className="px-2 py-1 text-[11px] text-zenshi-muted">{locale.startsWith("zh") ? "路由组" : "Routing groups"}</div>
      {groups.map((group) => (
        <button key={group.id} type="button" role="option" aria-selected={value === group.id}
          onClick={() => onPick(group.id)}
          className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset">
          <span className="truncate">{safeModelLabel(group.label) ?? "—"}</span>
          {value === group.id ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : null}
        </button>
      ))}
    </div>
  );
}

function SearchableGroupedModelDropdown({
  endpoints,
  routingGroups = [],
  providerOrder,
  value,
  onChange,
  disabled = false,
  followMainLabel,
  placeholder,
  ariaLabel,
  testId,
  searchTestId,
}: {
  readonly endpoints: readonly ModelEndpointConfig[];
  readonly routingGroups?: readonly RoutingGroupConfig[];
  readonly providerOrder?: readonly string[];
  readonly value: string | null;
  readonly onChange: (next: string | null) => void;
  readonly disabled?: boolean;
  readonly followMainLabel: string;
  readonly placeholder?: string;
  readonly ariaLabel: string;
  readonly testId: string;
  readonly searchTestId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const enabledEndpoints = useMemo(
    () => endpoints.filter((ep) => ep.enabled),
    [endpoints],
  );
  const groups = useMemo(
    () => swarmProviderGroups(enabledEndpoints, providerOrder),
    [enabledEndpoints, providerOrder],
  );
  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((grp) => {
        const providerMatch = grp.label.toLowerCase().includes(q);
        const matches = providerMatch
          ? grp.endpoints
          : grp.endpoints.filter(
              (ep) =>
                (ep.model ?? "").toLowerCase().includes(q) ||
                (ep.label ?? "").toLowerCase().includes(q) ||
                ep.id.toLowerCase().includes(q),
            );
        if (matches.length === 0) return null;
        return { ...grp, endpoints: matches };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [groups, search]);

  const { locale } = useI18n();
  const route = displayGroup(value ?? "", routingGroups);
  const matchedEndpoint = value && !route && value !== "inherit" && value !== "default"
    ? displayEndpoint(value, enabledEndpoints) : undefined;

  useEffect(() => {
    if (!open) {
      setSearch("");
      return;
    }
    searchRef.current?.focus();
    const onPointerDown = (ev: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const displayLabel = value && (route || !isInternalRoutingGroupId(value)) && value !== "inherit" && value !== "default"
    ? modelDisplay(value, endpoints, routingGroups, locale.startsWith("zh")).combined
    : placeholder ?? followMainLabel;

  return (
    <div
      ref={containerRef}
      className="relative min-w-0 flex-1"
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        data-testid={testId}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        className="flex h-8 w-full min-w-0 items-center justify-between gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-left text-xs text-zenshi-fg outline-none transition-colors duration-150 hover:border-zenshi-border-strong hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {matchedEndpoint ? (
            <ModelBrandIcon
              model={matchedEndpoint.model}
              label={matchedEndpoint.label}
              baseUrl={matchedEndpoint.baseUrl}
              className="h-3.5 w-3.5 shrink-0"
            />
          ) : null}
          <span className="truncate" title={displayLabel}>{displayLabel}</span>
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
      </button>

      {open ? (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 right-0 z-50 mt-1 overflow-hidden rounded-xl border border-zenshi-border-strong bg-zenshi-card text-xs"
          style={{ boxShadow: "var(--zenshi-shadow-md)" }}
        >
          <div className="border-b border-zenshi-border p-2">
            <div className="flex h-7 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-2">
              <Search className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
              <input
                ref={searchRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                data-testid={searchTestId}
                placeholder={ariaLabel}
                className="w-full min-w-0 bg-transparent text-xs text-zenshi-fg placeholder:text-zenshi-muted outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
              />
            </div>
          </div>

          <div className="max-h-56 overflow-y-auto p-1.5">
            <button
              type="button"
              role="option"
              aria-selected={value === null}
              onClick={() => {
                onChange(null);
                setOpen(false);
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                value === null ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg" : "text-zenshi-fg-secondary"
              }`}
            >
              <span className="truncate">{followMainLabel}</span>
              {value === null ? (
                <Check className="h-3.5 w-3.5 shrink-0 text-zenshi-primary" aria-hidden="true" />
              ) : null}
            </button>

            <RouteOptions groups={routingGroups.filter((g) =>
              `${g.label} ${g.id}`.toLowerCase().includes(search.trim().toLowerCase()))}
              value={route?.id ?? value} onPick={(id) => { onChange(id); setOpen(false); }} />
            {filteredGroups.map((grp) => (
              <div key={grp.key} className="mt-1.5 first:mt-1">
                <div className="px-2 py-1 text-[11px] font-medium text-zenshi-muted">
                  {grp.label}
                </div>
                {grp.endpoints.map((ep) => {
                  const token = `model/${ep.id}`;
                  const isSelected = matchedEndpoint?.id === ep.id;
                  return (
                    <button
                      key={ep.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        onChange(token);
                        setOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left font-mono text-[11px] outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                        isSelected
                          ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                          : "text-zenshi-fg-secondary"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <ModelBrandIcon
                          model={ep.model}
                          label={ep.label}
                          baseUrl={ep.baseUrl}
                          className="h-3.5 w-3.5 shrink-0"
                        />
                        <span className="truncate">{endpointDisplay(ep).model}</span>
                      </span>
                      {isSelected ? (
                        <Check className="h-3.5 w-3.5 shrink-0 text-zenshi-primary" aria-hidden="true" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SwarmEffortDropdown({
  value,
  onChange,
  disabled = false,
  isZh,
  ariaLabel,
  testId,
}: {
  readonly value: SwarmEffortOption;
  readonly onChange: (next: SwarmEffortOption) => void;
  readonly disabled?: boolean;
  readonly isZh: boolean;
  readonly ariaLabel: string;
  readonly testId: string;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const current =
    SWARM_EFFORT_OPTIONS.find((opt) => opt.value === value) ?? SWARM_EFFORT_OPTIONS[0]!;

  return (
    <div
      ref={containerRef}
      className="relative shrink-0"
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        data-testid={testId}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        className="inline-flex h-8 w-[104px] items-center justify-between gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2 text-[11px] text-zenshi-fg outline-none transition-colors duration-150 hover:border-zenshi-border-strong hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
      >
        <span className="truncate">{isZh ? current.zh : current.en}</span>
        <ChevronDown className="h-3 w-3 shrink-0 text-zenshi-muted" aria-hidden="true" />
      </button>

      {open ? (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="absolute right-0 z-50 mt-1 w-32 overflow-hidden rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1 text-[11px]"
          style={{ boxShadow: "var(--zenshi-shadow-md)" }}
        >
          {SWARM_EFFORT_OPTIONS.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                  isSelected
                    ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                    : "text-zenshi-fg-secondary"
                }`}
              >
                <span className="truncate">{isZh ? opt.zh : opt.en}</span>
                {isSelected ? (
                  <Check className="h-3 w-3 shrink-0 text-zenshi-primary" aria-hidden="true" />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function buildSwarmMemberUpdates(
  members: readonly SwarmMemberItem[],
  selected: ReadonlySet<string>,
  models: Readonly<Record<string, string | null>>,
  efforts: Readonly<Record<string, SwarmEffortOption>>,
): SwarmMemberModelUpdate[] {
  const updates: SwarmMemberModelUpdate[] = [];
  for (const { name } of members) {
    if (!selected.has(name)) continue;
    const model = Object.hasOwn(models, name) ? models[name] : undefined;
    const effort = Object.hasOwn(efforts, name) ? efforts[name] : undefined;
    if (model === undefined && effort === undefined) continue;
    updates.push({
      name,
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { reasoningEffort: effort === "default" ? null : effort } : {}),
    });
  }
  return updates;
}

export function SwarmEditModelsModal({
  members,
  endpoints,
  routingGroups = [],
  providerOrder,
  activeSwarmModel,
  isPaused,
  isZh,
  stateLabel,
  onSave,
  onClose,
}: {
  readonly members: readonly SwarmMemberItem[];
  readonly endpoints: readonly ModelEndpointConfig[];
  readonly routingGroups?: readonly RoutingGroupConfig[];
  readonly providerOrder?: readonly string[];
  readonly activeSwarmModel?: string;
  readonly isPaused: boolean;
  readonly isZh: boolean;
  readonly stateLabel: (state: SwarmMemberState) => string;
  readonly onSave: (updates: readonly SwarmMemberModelUpdate[]) => Promise<void> | void;
  readonly onClose: () => void;
}) {
  const editableRoster = useMemo(
    () => members.filter((m) => m.state !== "killed"),
    [members],
  );
  // The pause notification can precede the executor's final roster transition.
  const canEditMember = (m: SwarmMemberItem) => m.state !== "working";

  const normalizeInitialModel = (m: SwarmMemberItem): string | null => {
    const raw = m.model?.trim() ?? "";
    if (m.modelSource === "main") return null;
    if (m.modelSource === "default" || !raw || raw === "inherit" || raw === "default") {
      return activeSwarmModel || null;
    }
    return raw;
  };

  const [selectedNames, setSelectedNames] = useState<ReadonlySet<string>>(
    () => new Set(editableRoster.filter(canEditMember).map((m) => m.name)),
  );
  const [draftModels, setDraftModels] = useState<Record<string, string | null>>({});
  const [draftEfforts, setDraftEfforts] = useState<Record<string, SwarmEffortOption>>({});
  const [bulkModel, setBulkModel] = useState<string | null>(
    activeSwarmModel && activeSwarmModel !== "inherit" ? activeSwarmModel : null,
  );
  const [bulkEffort, setBulkEffort] = useState<SwarmEffortOption>("default");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const editableSelectable = useMemo(
    () => editableRoster.filter(canEditMember),
    [editableRoster],
  );
  const hasWorkingMember = useMemo(
    () => editableRoster.some((m) => m.state === "working" && !isPaused),
    [editableRoster, isPaused],
  );
  const allSelected =
    editableSelectable.length > 0 &&
    editableSelectable.every((m) => selectedNames.has(m.name));

  const toggleAll = (checked: boolean) => {
    setSelectedNames(
      checked ? new Set(editableSelectable.map((m) => m.name)) : new Set(),
    );
  };

  const toggleMember = (name: string) => {
    setSelectedNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const applyBulkModel = (nextModel: string | null) => {
    setBulkModel(nextModel);
    if (selectedNames.size === 0) return;
    setDraftModels((prev) => {
      const next = { ...prev };
      for (const name of selectedNames) {
        next[name] = nextModel;
      }
      return next;
    });
  };

  const applyBulkEffort = (nextEffort: SwarmEffortOption) => {
    setBulkEffort(nextEffort);
    if (selectedNames.size === 0) return;
    setDraftEfforts((prev) => {
      const next = { ...prev };
      for (const name of selectedNames) {
        next[name] = nextEffort;
      }
      return next;
    });
  };

  const handleSave = async () => {
    const updates = buildSwarmMemberUpdates(editableSelectable, selectedNames, draftModels, draftEfforts);
    if (updates.length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(updates);
      onClose();
    } catch (err) {
      setSaveError(
        err instanceof Error
          ? err.message
          : isZh
            ? "保存失败，请重试"
            : "Failed to save member models",
      );
    } finally {
      setSaving(false);
    }
  };

  const followMainLabel = isZh ? "跟随主对话" : "Follow main";
  const workers = eligibleGroups(routingGroups, endpoints, "worker");
  const coordinators = eligibleGroups(routingGroups, endpoints, "coordinator");
  const bulkGroups = routingGroups.filter((group) => editableSelectable.every((member) =>
    !selectedNames.has(member.name) || (member.name.toLowerCase() === "coordinator" || member.role.toLowerCase().includes("coordinator")
      ? coordinators : workers).includes(group)));

  return (
    <div
      className="zenshi-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isZh ? "编辑成员模型" : "Edit member models"}
        data-testid="swarm-edit-models-modal"
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zenshi-border-strong bg-zenshi-card text-zenshi-fg"
        style={{ boxShadow: "var(--zenshi-shadow-md)" }}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-zenshi-border px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-zenshi-fg">
              {isZh ? "编辑成员模型" : "Edit member models"}
            </h2>
            <p className="mt-0.5 text-[11px] text-zenshi-muted">
              {isZh
                ? "保存后新模型在恢复工作时生效，主对话模型保持独立"
                : "Saved models take effect when work resumes; main chat stays independent"}
            </p>
          </div>
          <button
            type="button"
            data-testid="swarm-edit-models-close"
            aria-label={isZh ? "关闭" : "Close"}
            onClick={onClose}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4">
          {hasWorkingMember ? (
            <div className="mb-3 flex items-center gap-2 rounded-md border border-zenshi-border bg-[var(--zenshi-warning-soft)] px-3 py-2 text-[11px] text-zenshi-warning">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                {isZh
                  ? "运行中成员需暂停蜂群后才能切换模型；等待或已暂停成员可直接编辑。"
                  : "Pause the swarm to edit actively working members; waiting and paused members can be updated immediately."}
              </span>
            </div>
          ) : null}

          {/* Bulk Edit Row */}
          <div className="rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 px-1.5 text-xs font-medium text-zenshi-fg">
                <input
                  type="checkbox"
                  data-testid="swarm-edit-select-all"
                  checked={allSelected}
                  disabled={editableSelectable.length === 0}
                  onChange={(e) => toggleAll(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-zenshi-border-strong accent-zenshi-primary outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                />
                <span>
                  {isZh ? "选择全部成员" : "Select all members"}
                  <span className="ml-1 font-mono text-[11px] tabular-nums text-zenshi-muted">
                    ({selectedNames.size}/{editableSelectable.length})
                  </span>
                </span>
              </label>

              <SearchableGroupedModelDropdown
                endpoints={endpoints}
                {...(providerOrder ? { providerOrder } : {})}
                routingGroups={bulkGroups}
                value={bulkModel}
                onChange={applyBulkModel}
                disabled={selectedNames.size === 0}
                followMainLabel={followMainLabel}
                ariaLabel={isZh ? "批量选择模型" : "Bulk select model"}
                testId="swarm-bulk-model-trigger"
                searchTestId="swarm-bulk-model-search"
              />

              <SwarmEffortDropdown
                value={bulkEffort}
                onChange={applyBulkEffort}
                disabled={selectedNames.size === 0}
                isZh={isZh}
                ariaLabel={isZh ? "批量推理强度" : "Bulk reasoning effort"}
                testId="swarm-bulk-effort-select"
              />
            </div>
          </div>

          {/* Member Rows */}
          <div className="mt-3 divide-y divide-zenshi-border overflow-visible rounded-xl border border-zenshi-border bg-zenshi-bg">
            {editableRoster.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-zenshi-muted">
                {isZh ? "暂无可编辑成员" : "No editable members"}
              </div>
            ) : (
              editableRoster.map((member) => {
                const editable = canEditMember(member);
                const checked = selectedNames.has(member.name);
                const isCoord =
                  member.name.toLowerCase() === "coordinator" ||
                  member.role.toLowerCase().includes("coordinator");
                return (
                  <div
                    key={member.name}
                    data-testid={`swarm-edit-member-row-${member.name}`}
                    className={`flex flex-wrap items-center gap-2 px-3 py-2 ${
                      editable ? "" : "opacity-65"
                    }`}
                  >
                    <label className="flex min-w-[164px] flex-1 cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!editable}
                        onChange={() => toggleMember(member.name)}
                        className="h-3.5 w-3.5 shrink-0 rounded border-zenshi-border-strong accent-zenshi-primary outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                      />
                      <span
                        className="inline-block h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: getMemberDotColor(member.state) }}
                      />
                      <span className="min-w-0 truncate font-mono text-xs font-medium text-zenshi-fg">
                        {member.name}
                      </span>
                      <span className="shrink-0 text-[11px] text-zenshi-muted">
                        {isCoord
                          ? isZh ? "主控" : "Lead"
                          : stateLabel(member.state)}
                      </span>
                    </label>

                    <div className="flex min-w-[260px] flex-[1.5] items-center gap-2">
                      <SearchableGroupedModelDropdown
                        endpoints={endpoints}
                        {...(providerOrder ? { providerOrder } : {})}
                        value={Object.hasOwn(draftModels, member.name)
                          ? draftModels[member.name] ?? null : normalizeInitialModel(member)}
                        onChange={(next) =>
                          setDraftModels((prev) => ({ ...prev, [member.name]: next }))
                        }
                        disabled={!editable}
                        followMainLabel={followMainLabel}
                        ariaLabel={isZh ? `${member.name} 模型` : `${member.name} model`}
                        routingGroups={isCoord ? coordinators : workers}
                        testId={`swarm-edit-model-${member.name}`}
                      />
                      <SwarmEffortDropdown
                        value={Object.hasOwn(draftEfforts, member.name)
                          ? draftEfforts[member.name] ?? "default" : member.reasoningEffort ?? "default"}
                        onChange={(next) =>
                          setDraftEfforts((prev) => ({ ...prev, [member.name]: next }))
                        }
                        disabled={!editable}
                        isZh={isZh}
                        ariaLabel={`${member.name} reasoning effort`}
                        testId={`swarm-edit-effort-${member.name}`}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {saveError ? (
            <p className="mt-2.5 text-xs text-zenshi-danger">{saveError}</p>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-zenshi-border px-4 py-3">
          <button
            type="button"
            data-testid="swarm-edit-models-cancel"
            onClick={onClose}
            className="inline-flex h-8 items-center rounded-md border border-zenshi-border bg-zenshi-card px-3 text-xs font-medium text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
          >
            {isZh ? "关闭" : "Close"}
          </button>
          <button
            type="button"
            data-testid="swarm-edit-models-save"
            disabled={saving || selectedNames.size === 0}
            onClick={() => {
              void handleSave();
            }}
            className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg outline-none transition-opacity duration-150 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
          >
            {saving ? (isZh ? "保存中..." : "Saving...") : isZh ? "保存模型" : "Save models"}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface SwarmThreadSummary {
  readonly thread: SwarmPlanThreadItem;
  readonly totalCount: number;
  readonly doneCount: number;
  readonly inProgressCount: number;
  readonly blockedCount: number;
  readonly pendingCount: number;
  readonly progressPct: number;
  readonly owners: readonly string[];
}

export interface SwarmGroupedSummary {
  readonly threadSummaries: readonly SwarmThreadSummary[];
  readonly memberGroups: Readonly<Record<SwarmMemberState, readonly SwarmMemberItem[]>>;
  readonly counts: {
    readonly working: number;
    readonly waiting: number;
    readonly stopped: number;
    readonly killed: number;
    readonly totalMembers: number;
    readonly tasksDone: number;
    readonly tasksTotal: number;
  };
}

export interface BoardTextSegment {
  readonly kind: "text" | "mention" | "tag";
  readonly value: string;
  readonly tagKind?: "done" | "stall";
}

export interface SwarmTopologyEdge {
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly directCount?: number;
  readonly viaAllCount?: number;
  readonly lastKind: "mention" | "done" | "stall";
  readonly isLatestStep?: boolean;
}

export interface SwarmTopologyOptions {
  readonly maxStep?: number;
  readonly hideInactive?: boolean;
  readonly expandBroadcast?: boolean;
  readonly width?: number;
}

export interface SwarmTopologyNode {
  readonly name: string;
  readonly state: SwarmMemberState;
  readonly isCoordinator: boolean;
  readonly outsider?: boolean;
  readonly unaddressedCount?: number;
  readonly broadcastCount?: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface SwarmTopologyGraph {
  readonly nodes: readonly SwarmTopologyNode[];
  readonly edges: readonly SwarmTopologyEdge[];
  readonly width: number;
  readonly height: number;
  readonly maxEdgeCount: number;
  readonly inactiveCount: number;
  readonly broadcastEdgeCount: number;
}

const MEMBER_STATE_ORDER: readonly SwarmMemberState[] = [
  "working",
  "waiting",
  "frozen",
  "stopped",
  "killed",
];

/**
 * Collapse complete numbered worker runs (e.g. `researcher-1`, `researcher-2`,
 * `researcher-3` when all members of `researcher-*` are mentioned) into a single
 * `@researcher` group badge so sharded dispatch posts stay crisp and readable.
 */
export function collapseRecipientGroups(
  mentions: readonly string[],
  rosterMemberNames: readonly string[],
): readonly string[] {
  const cleaned = mentions
    .map((m) => m.trim().replace(/^@/, "").toLowerCase())
    .filter((m) => m.length > 0);
  if (cleaned.length <= 1) {
    return cleaned.map((m) => `@${m}`);
  }

  const groupBuckets = new Map<string, Set<string>>();
  for (const rawName of rosterMemberNames) {
    const lower = rawName.trim().toLowerCase();
    const match = /^([a-z0-9][a-z0-9_-]*)-(\d+)$/.exec(lower);
    if (match?.[1]) {
      const prefix = match[1];
      let bucket = groupBuckets.get(prefix);
      if (!bucket) {
        bucket = new Set<string>();
        groupBuckets.set(prefix, bucket);
      }
      bucket.add(lower);
    }
  }

  const mentionSet = new Set(cleaned);
  const collapsedGroups = new Set<string>();
  const suppressedMembers = new Set<string>();

  for (const [prefix, members] of groupBuckets) {
    if (members.size >= 2 && [...members].every((m) => mentionSet.has(m))) {
      collapsedGroups.add(prefix);
      for (const m of members) {
        suppressedMembers.add(m);
      }
    }
  }

  const out: string[] = [];
  const emitted = new Set<string>();
  for (const item of cleaned) {
    if (suppressedMembers.has(item)) {
      const prefix = item.replace(/-\d+$/, "");
      if (collapsedGroups.has(prefix) && !emitted.has(prefix)) {
        emitted.add(prefix);
        const count = groupBuckets.get(prefix)?.size ?? 0;
        out.push(`@${prefix} (×${count})`);
      }
      continue;
    }
    if (!emitted.has(item)) {
      emitted.add(item);
      out.push(`@${item}`);
    }
  }
  return out;
}

/**
 * Deterministically summarize swarm plan threads and group roster members by
 * lifecycle state (`working`, `waiting`, `frozen`, `stopped`, `killed`).
 */
export function groupSwarmThreadsAndMembers(
  snapshot: SwarmOverviewSnapshot,
): SwarmGroupedSummary {
  const memberGroups: Record<SwarmMemberState, SwarmMemberItem[]> = {
    working: [],
    waiting: [],
    frozen: [],
    stopped: [],
    killed: [],
  };

  for (const member of snapshot.members) {
    memberGroups[member.state].push(member);
  }

  for (const state of MEMBER_STATE_ORDER) {
    memberGroups[state].sort((a, b) => a.name.localeCompare(b.name));
  }

  let tasksDone = 0;
  let tasksTotal = 0;

  const threadSummaries: SwarmThreadSummary[] = snapshot.threads.map((thread) => {
    let doneCount = 0;
    let inProgressCount = 0;
    let blockedCount = 0;
    let pendingCount = 0;
    const ownerSet = new Set<string>();

    for (const task of thread.tasks) {
      tasksTotal += 1;
      if (task.owner) ownerSet.add(task.owner);
      if (task.status === "done") {
        doneCount += 1;
        tasksDone += 1;
      } else if (task.status === "in_progress") {
        inProgressCount += 1;
      } else if (task.status === "blocked") {
        blockedCount += 1;
      } else {
        pendingCount += 1;
      }
    }

    const totalCount = thread.tasks.length;
    const progressPct = totalCount === 0 ? 0 : Math.round((doneCount / totalCount) * 100);

    return {
      thread,
      totalCount,
      doneCount,
      inProgressCount,
      blockedCount,
      pendingCount,
      progressPct,
      owners: [...ownerSet].sort((a, b) => a.localeCompare(b)),
    };
  });

  return {
    threadSummaries,
    memberGroups,
    counts: {
      working: memberGroups.working.length,
      waiting: memberGroups.waiting.length,
      stopped: memberGroups.stopped.length,
      killed: memberGroups.killed.length,
      totalMembers: snapshot.members.length,
      tasksDone,
      tasksTotal,
    },
  };
}

/**
 * Tokenize a board message string into plain text, `@mention` tokens (ignoring
 * email addresses such as `name@domain.com`), and `[done]`/`[stall]` status tags.
 */
export function tokenizeBoardMessage(text: string): readonly BoardTextSegment[] {
  if (!text) return [];
  const tokenRe =
    /(^|[^a-zA-Z0-9._%+-])(@#?[a-zA-Z0-9][a-zA-Z0-9_-]{0,31})\b|(\[(?:done|stall)\])/gi;
  const segments: BoardTextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match[2] !== undefined) {
      const prefix = match[1] ?? "";
      const mentionStart = match.index + prefix.length;
      if (mentionStart > lastIndex) {
        segments.push({ kind: "text", value: text.slice(lastIndex, mentionStart) });
      }
      segments.push({ kind: "mention", value: match[2] });
      lastIndex = mentionStart + match[2].length;
    } else if (match[3] !== undefined) {
      if (match.index > lastIndex) {
        segments.push({ kind: "text", value: text.slice(lastIndex, match.index) });
      }
      const lower = match[3].toLowerCase();
      segments.push({
        kind: "tag",
        value: match[3],
        tagKind: lower === "[done]" ? "done" : "stall",
      });
      lastIndex = match.index + match[3].length;
    }
  }

  if (lastIndex < text.length) {
    segments.push({ kind: "text", value: text.slice(lastIndex) });
  }

  return segments;
}

function computeSwarmPillWidth(id: string, maxW: number): number {
  const est = 46 + id.length * 6.8;
  return Math.round(Math.min(maxW, Math.max(88, est)));
}

function computeSwarmEdgeGeom(
  a: { readonly x: number; readonly y: number; readonly w: number; readonly h: number },
  b: { readonly x: number; readonly y: number; readonly w: number; readonly h: number },
): {
  readonly d: string;
  readonly mx: number;
  readonly my: number;
} {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const bend = 24;
  const mx = (a.x + b.x) / 2 + nx * bend;
  const my = (a.y + b.y) / 2 + ny * bend;

  const trim = (
    p: { readonly x: number; readonly y: number; readonly w: number; readonly h: number },
    q: { readonly x: number; readonly y: number },
  ) => {
    const tx = q.x - p.x;
    const ty = q.y - p.y;
    const l = Math.hypot(tx, ty) || 1;
    const ux = tx / l;
    const uy = ty / l;
    const toBorder = Math.min(
      ux ? p.w / 2 / Math.abs(ux) : Infinity,
      uy ? p.h / 2 / Math.abs(uy) : Infinity,
    );
    const t = Math.min(0.45 * l, toBorder + 4);
    return { x: p.x + ux * t, y: p.y + uy * t };
  };

  const s1 = trim(a, { x: mx, y: my });
  const e1 = trim(b, { x: mx, y: my });
  return {
    d: `M${s1.x.toFixed(1)},${s1.y.toFixed(1)} Q${mx.toFixed(1)},${my.toFixed(1)} ${e1.x.toFixed(1)},${e1.y.toFixed(1)}`,
    mx: Math.round(mx),
    my: Math.round(my),
  };
}

/**
 * Build adaptive `@mention` collaboration topology coordinates and directed curved edges:
 * - `<= 16` members: clean ellipse with coordinator anchored at top center so peer edges arc cleanly as chords.
 * - `> 16` members: hierarchical multi-row staggered grid with coordinator centered at top and worker fan converging below.
 */
export function buildSwarmTopologyGraph(
  snapshot: SwarmOverviewSnapshot,
  options: SwarmTopologyOptions = {},
): SwarmTopologyGraph {
  const hideInactive = options.hideInactive ?? false;
  const expandBroadcast = options.expandBroadcast ?? false;
  const width = Math.max(320, Math.round(options.width ?? 520));
  const visibleMessages =
    options.maxStep !== undefined
      ? snapshot.messages.slice(0, Math.max(0, Math.min(options.maxStep, snapshot.messages.length)))
      : snapshot.messages;
  const latestSeq = visibleMessages[visibleMessages.length - 1]?.seq;

  const rosterSet = new Set<string>();
  const channelSubs = new Map<string, readonly string[]>();
  for (const ch of snapshot.channels ?? []) {
    channelSubs.set(
      ch.name.toLowerCase(),
      ch.subscribers.map((s) => s.toLowerCase()),
    );
  }
  for (const m of snapshot.members) {
    const lower = m.name.toLowerCase();
    rosterSet.add(lower);
    for (const c of m.channels ?? []) {
      const prev = channelSubs.get(c.toLowerCase()) ?? [];
      if (!prev.includes(lower)) {
        channelSubs.set(c.toLowerCase(), [...prev, lower]);
      }
    }
  }

  // Pre-scan visible messages to identify direct @mention participants, outsiders, and @all/#channel broadcasts
  const allRosterNames = [...rosterSet];
  const directEdgeParticipants = new Set<string>();
  const outsiderSet = new Set<string>();
  let broadcastEdgeCount = 0;

  for (const msg of visibleMessages) {
    const author = msg.agent.toLowerCase();
    if (!rosterSet.has(author)) outsiderSet.add(author);
    let msgHasBroadcast = false;
    for (const rawTarget of msg.mentions) {
      const target = rawTarget.replace(/^@/, "").toLowerCase();
      if (!target || target === author) continue;
      if (target === "all" || target.startsWith("#")) {
        msgHasBroadcast = true;
        continue;
      }
      if (rosterSet.has(target)) {
        directEdgeParticipants.add(author);
        directEdgeParticipants.add(target);
      } else {
        const groupMatches = allRosterNames.filter(
          (n) =>
            n !== author &&
            n.startsWith(`${target}-`) &&
            /^\d+$/.test(n.slice(target.length + 1)),
        );
        if (groupMatches.length > 0) {
          directEdgeParticipants.add(author);
          for (const matched of groupMatches) {
            directEdgeParticipants.add(matched);
          }
        } else {
          outsiderSet.add(target);
          directEdgeParticipants.add(author);
          directEdgeParticipants.add(target);
        }
      }
    }
    if (msgHasBroadcast) {
      broadcastEdgeCount += 1;
    }
  }

  const activeRosterSet = new Set<string>();
  let inactiveRosterCount = 0;
  for (const m of snapshot.members) {
    const lower = m.name.toLowerCase();
    if (m.state === "stopped" || m.state === "frozen" || m.state === "killed") {
      inactiveRosterCount += 1;
      continue;
    }
    if (m.state === "working" || lower === "coordinator" || directEdgeParticipants.has(lower)) {
      activeRosterSet.add(lower);
    } else {
      inactiveRosterCount += 1;
    }
  }
  const inactiveCount = inactiveRosterCount + outsiderSet.size;

  const known = new Map<string, SwarmMemberState>();
  for (const m of snapshot.members) {
    const lower = m.name.toLowerCase();
    if (hideInactive && !activeRosterSet.has(lower)) {
      continue;
    }
    known.set(lower, m.state);
  }
  if (!hideInactive) {
    for (const outsider of outsiderSet) {
      if (!known.has(outsider)) known.set(outsider, "waiting");
    }
  }

  const names = [...known.keys()];
  if (names.length === 0) {
    return {
      nodes: [],
      edges: [],
      width,
      height: 180,
      maxEdgeCount: 1,
      inactiveCount,
      broadcastEdgeCount,
    };
  }

  const coordIdx = names.findIndex((n) => n === "coordinator");
  const ordered =
    coordIdx >= 0
      ? ["coordinator", ...names.filter((n) => n !== "coordinator").sort((a, b) => a.localeCompare(b))]
      : [...names].sort((a, b) => a.localeCompare(b));

  const unaddressedMap = new Map<string, number>();
  const broadcastMap = new Map<string, number>();
  const edgeMap = new Map<
    string,
    {
      from: string;
      to: string;
      directCount: number;
      viaAllCount: number;
      lastKind: SwarmTopologyEdge["lastKind"];
      isLatestStep: boolean;
    }
  >();

  for (const msg of visibleMessages) {
    const from = msg.agent.toLowerCase();
    if (!known.has(from)) continue;
    const isDone = msg.kind === "done" || /\[done\]/i.test(msg.text);
    const isStall = msg.kind === "stall" || /\[stall\]/i.test(msg.text);
    const edgeKind: SwarmTopologyEdge["lastKind"] = isStall
      ? "stall"
      : isDone
        ? "done"
        : "mention";
    const isLatestStep = latestSeq !== undefined && msg.seq === latestSeq;

    let addressedAny = false;
    let postedAll = false;

    for (const rawTarget of msg.mentions) {
      const target = rawTarget.replace(/^@/, "").toLowerCase();
      if (!target || target === from) continue;

      let targets: string[] = [];
      let isBroadcastTarget = false;
      if (target === "all") {
        postedAll = true;
        isBroadcastTarget = true;
        if (expandBroadcast) {
          targets = ordered.filter((n) => n !== from);
        }
      } else if (target.startsWith("#")) {
        isBroadcastTarget = true;
        if (expandBroadcast) {
          const chName = target.slice(1);
          targets = (channelSubs.get(chName) ?? []).filter((n) => n !== from && known.has(n));
        }
      } else if (known.has(target)) {
        targets = [target];
      } else {
        // Expand numbered group mention `@builder` -> `builder-1..k`
        targets = ordered.filter(
          (n) =>
            n !== from &&
            n.startsWith(`${target}-`) &&
            /^\d+$/.test(n.slice(target.length + 1)),
        );
      }

      for (const to of targets) {
        if (!known.has(to)) continue;
        addressedAny = true;
        const key = `${from}->${to}`;
        const prev = edgeMap.get(key);
        edgeMap.set(key, {
          from,
          to,
          directCount: (prev?.directCount ?? 0) + (isBroadcastTarget ? 0 : 1),
          viaAllCount: (prev?.viaAllCount ?? 0) + (isBroadcastTarget ? 1 : 0),
          lastKind: edgeKind,
          isLatestStep: isLatestStep || (prev?.isLatestStep === true && msg.seq === latestSeq),
        });
      }
    }

    if (postedAll) {
      broadcastMap.set(from, (broadcastMap.get(from) ?? 0) + 1);
    }
    if (!addressedAny && !postedAll) {
      unaddressedMap.set(from, (unaddressedMap.get(from) ?? 0) + 1);
    }
  }

  // Adaptive capsule pill layout matching large-swarm staggered grid and small-swarm ellipse
  const nodeH = 28;
  const posMap = new Map<string, { x: number; y: number; w: number; h: number }>();
  let height = 220;

  if (ordered.length <= 16) {
    const n = ordered.length;
    const maxW = Math.min(162, Math.max(108, width / Math.max(4, Math.ceil(n / 2) + 1) - 10));
    const rx = Math.max(58, width / 2 - maxW / 2 - 16);
    const ry = n <= 2 ? 58 : Math.min(200, Math.max(96, n * 18));
    const cx = width / 2;
    const cy = ry + nodeH / 2 + 22;
    ordered.forEach((name, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
      posMap.set(name, {
        x: Math.round(cx + rx * Math.cos(a)),
        y: Math.round(cy + ry * Math.sin(a)),
        w: computeSwarmPillWidth(name, maxW),
        h: nodeH,
      });
    });
    height = Math.round(cy + ry + nodeH / 2 + 22);
  } else {
    const coordList = ordered.filter((n) => n === "coordinator");
    const workerList = ordered.filter((n) => n !== "coordinator" && rosterSet.has(n));
    const outsiderList = ordered.filter((n) => n !== "coordinator" && !rosterSet.has(n));
    const bands = [coordList, workerList, outsiderList].filter((b) => b.length > 0);
    const minNodeW = 104;
    const lineH = 58;
    const bandGap = 30;
    const perLine = Math.max(2, Math.floor((width - 24) / (minNodeW + 10)));
    let y = 30;
    for (const band of bands) {
      for (let i = 0; i < band.length; i += perLine) {
        const line = band.slice(i, i + perLine);
        const gap = width / (line.length + 1);
        const maxW = Math.min(154, Math.max(minNodeW, gap - 10));
        line.forEach((name, j) => {
          posMap.set(name, {
            x: Math.round(gap * (j + 1)),
            y: Math.round(y + (line.length > 3 && j % 2 === 1 ? 14 : 0)),
            w: computeSwarmPillWidth(name, Math.min(maxW, gap - 6)),
            h: nodeH,
          });
        });
        y += lineH;
      }
      y += bandGap;
    }
    height = Math.max(220, y - bandGap + 18);
  }

  const nodes: SwarmTopologyNode[] = ordered.map((name) => {
    const p = posMap.get(name) ?? { x: width / 2, y: 40, w: 112, h: nodeH };
    const unaddressed = unaddressedMap.get(name) ?? 0;
    const bcast = broadcastMap.get(name) ?? 0;
    return {
      name,
      state: known.get(name) ?? "waiting",
      isCoordinator: name === "coordinator",
      outsider: !rosterSet.has(name),
      ...(unaddressed > 0 ? { unaddressedCount: unaddressed } : {}),
      ...(bcast > 0 ? { broadcastCount: bcast } : {}),
      x: p.x,
      y: p.y,
      w: p.w,
      h: p.h,
    };
  });

  let maxEdgeCount = 1;
  const edges: SwarmTopologyEdge[] = [...edgeMap.values()].map((e) => {
    const total = e.directCount + e.viaAllCount;
    if (total > maxEdgeCount) maxEdgeCount = total;
    return {
      from: e.from,
      to: e.to,
      count: total,
      directCount: e.directCount,
      viaAllCount: e.viaAllCount,
      lastKind: e.lastKind,
      isLatestStep: e.isLatestStep,
    };
  });

  return {
    nodes,
    edges,
    width,
    height,
    maxEdgeCount,
    inactiveCount,
    broadcastEdgeCount,
  };
}

function formatShortTime(input: string | number): string {
  const date = typeof input === "number" ? new Date(input) : new Date(input);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function getMemberDotColor(state: SwarmMemberState): string {
  switch (state) {
    case "working":
      return "var(--zenshi-success)";
    case "waiting":
      return "var(--zenshi-warning)";
    case "killed":
    case "frozen":
    case "stopped":
      return "var(--zenshi-muted)";
  }
}

/**
 * Multi-segment SVG progress ring summarizing `done`, `in_progress`, and `blocked`
 * task fractions across all Swarm plan threads.
 */
function SwarmMultiSegmentRing({
  done,
  inProgress,
  blocked,
  total,
}: {
  readonly done: number;
  readonly inProgress: number;
  readonly blocked: number;
  readonly total: number;
}) {
  const r = 10;
  const c = 2 * Math.PI * r;
  const safeTotal = Math.max(1, total);
  const doneLen = (done / safeTotal) * c;
  const progLen = (inProgress / safeTotal) * c;
  const blockLen = (blocked / safeTotal) * c;

  return (
    <svg
      viewBox="0 0 28 28"
      className="h-7 w-7 shrink-0 -rotate-90"
      aria-hidden="true"
      data-testid="swarm-progress-ring"
    >
      <circle
        cx="14"
        cy="14"
        r={r}
        fill="none"
        stroke="var(--zenshi-fill-muted)"
        strokeWidth="3"
      />
      {doneLen > 0 ? (
        <circle
          cx="14"
          cy="14"
          r={r}
          fill="none"
          stroke="var(--zenshi-success)"
          strokeWidth="3"
          strokeDasharray={`${doneLen} ${c}`}
          strokeDashoffset={0}
        />
      ) : null}
      {progLen > 0 ? (
        <circle
          cx="14"
          cy="14"
          r={r}
          fill="none"
          stroke="var(--zenshi-primary)"
          strokeWidth="3"
          strokeDasharray={`${progLen} ${c}`}
          strokeDashoffset={-doneLen}
        />
      ) : null}
      {blockLen > 0 ? (
        <circle
          cx="14"
          cy="14"
          r={r}
          fill="none"
          stroke="var(--zenshi-danger)"
          strokeWidth="3"
          strokeDasharray={`${blockLen} ${c}`}
          strokeDashoffset={-(doneLen + progLen)}
        />
      ) : null}
    </svg>
  );
}

/**
 * Clean-room Swarm pixel-bee sprite rendered inside a soft tinted tile:
 * - Coordinator: golden queen bee with a tiny 3-point crown on a charcoal tile
 * - Member: warm shaded worker bee with fluttering translucent wings
 * Uses smooth discrete 2-frame wing animation on `working` / `waiting`,
 * landed folded wings + closed eye + quiet `z` on `stopped`, and dimmed on `killed`.
 */
export function ZenshiSwarmUnitSprite({
  state,
  isCoordinator = false,
  name,
  frameless = false,
}: {
  readonly state: SwarmMemberState;
  readonly isCoordinator?: boolean;
  readonly name?: string;
  readonly frameless?: boolean;
}) {
  const isWorking = state === "working";
  const isWaiting = state === "waiting";
  const isSleeping = state === "stopped" || state === "frozen";
  const isOffline = state === "killed";

  // Deterministic pleasant hue shift for worker members (golden queen for coordinator).
  const hueIndex = useMemo(() => {
    const src = name || (isCoordinator ? "coordinator" : "worker");
    let h = 7;
    for (let i = 0; i < src.length; i += 1) {
      h = (h * 31 + src.charCodeAt(i)) >>> 0;
    }
    return h % 6;
  }, [name, isCoordinator]);

  const palette = isCoordinator
    ? {
        hi: "var(--zenshi-bee-0-hi)",
        mid: "var(--zenshi-bee-0-mid)",
        sh: "var(--zenshi-bee-0-sh)",
        stripe: "var(--zenshi-bee-outline)",
        tileBg: "var(--zenshi-bee-queen-tile)",
      }
    : {
        hi: `var(--zenshi-bee-${hueIndex}-hi)`,
        mid: `var(--zenshi-bee-${hueIndex}-mid)`,
        sh: `var(--zenshi-bee-${hueIndex}-sh)`,
        stripe: "var(--zenshi-bee-outline)",
        tileBg: `color-mix(in srgb, var(--zenshi-bee-${hueIndex}-mid) 18%, var(--zenshi-card))`,
      };

  const bodyMid = isOffline ? "var(--zenshi-muted)" : palette.mid;
  const bodyHi = isOffline ? "var(--zenshi-border-strong)" : palette.hi;
  const bodySh = isOffline ? "var(--zenshi-border)" : palette.sh;
  const stripeFill = isOffline ? "var(--zenshi-border-strong)" : palette.stripe;
  const outline = isOffline ? "var(--zenshi-muted)" : "var(--zenshi-bee-outline)";

  return (
    <span
      aria-hidden="true"
      className={
        frameless
          ? "relative inline-flex h-10 w-10 shrink-0 items-center justify-center"
          : `relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-zenshi-border ${
              isCoordinator && !isOffline ? "zenshi-bee-queen-tile" : ""
            }`
      }
      style={
        frameless
          ? { opacity: isOffline ? 0.5 : 1 }
          : {
              backgroundColor: isOffline ? "var(--zenshi-bg)" : palette.tileBg,
              opacity: isOffline ? 0.5 : 1,
            }
      }
    >
      <svg
        viewBox="0 0 22 18"
        width="32"
        height="26"
        shapeRendering="crispEdges"
        aria-hidden="true"
      >
        {/* Ground shadow */}
        {!isOffline ? (
          <rect
            x="6"
            y="16"
            width="10"
            height="1"
            fill="var(--zenshi-fg)"
            opacity={isSleeping ? "0.18" : "0.10"}
          />
        ) : null}

        {/* Translucent wings: folded on rest, crisp 2-frame flutter when active */}
        {isSleeping || isOffline ? (
          <g>
            <rect x="13" y="5" width="5" height="2" fill="var(--zenshi-card)" opacity="0.88" />
            <rect x="14" y="4" width="3" height="1" fill="var(--zenshi-border-strong)" opacity="0.7" />
          </g>
        ) : (
          <>
            <g>
              <rect x="11" y="1" width="4" height="5" fill="var(--zenshi-card)" opacity="0.82" />
              <rect x="12" y="2" width="2" height="3" fill="var(--zenshi-bg)" opacity="0.9" />
              <rect x="15" y="2" width="3" height="4" fill="var(--zenshi-card)" opacity="0.7" />
              <animate
                attributeName="opacity"
                values="1;0;1"
                dur={isWorking ? "0.2s" : "0.9s"}
                calcMode="discrete"
                repeatCount="indefinite"
              />
            </g>
            <g opacity="0">
              <rect x="12" y="3" width="5" height="3" fill="var(--zenshi-card)" opacity="0.86" />
              <rect x="15" y="4" width="4" height="2" fill="var(--zenshi-card)" opacity="0.72" />
              <animate
                attributeName="opacity"
                values="0;1;0"
                dur={isWorking ? "0.2s" : "0.9s"}
                calcMode="discrete"
                repeatCount="indefinite"
              />
            </g>
          </>
        )}

        {/* Coordinator crown or member antennae */}
        {isCoordinator ? (
          <g>
            <rect x="5" y="4" width="1" height="2" fill={bodyHi} />
            <rect x="7" y="3" width="1" height="3" fill={bodyHi} />
            <rect x="9" y="4" width="1" height="2" fill={bodyHi} />
            <rect x="5" y="5" width="5" height="1" fill={bodyMid} />
            <rect x="7" y="5" width="1" height="1" fill="var(--zenshi-danger)" />
          </g>
        ) : (
          <g>
            <rect x="5" y="4" width="1" height="1" fill={outline} />
            <rect x="6" y="5" width="1" height="1" fill={outline} />
            <rect x="8" y="3" width="1" height="1" fill={outline} />
            <rect x="8" y="4" width="1" height="2" fill={outline} />
          </g>
        )}

        {/* Shaded bee body silhouette */}
        <rect x="6" y="6" width="10" height="1" fill={outline} />
        <rect x="5" y="7" width="12" height="1" fill={bodyHi} />
        <rect x="4" y="8" width="14" height="4" fill={bodyMid} />
        <rect x="5" y="12" width="12" height="2" fill={bodySh} />
        <rect x="6" y="14" width="10" height="1" fill={outline} />
        {/* Crisp left & right body caps */}
        <rect x="3" y="9" width="1" height="3" fill={outline} />
        <rect x="18" y="9" width="1" height="3" fill={outline} />
        {/* Soft specular glint */}
        <rect x="6" y="7" width="4" height="1" fill="var(--zenshi-card)" opacity="0.65" />

        {/* Stripes */}
        <rect x="10" y="7" width="2" height="7" fill={stripeFill} />
        <rect x="14" y="7" width="2" height="7" fill={stripeFill} />

        {/* Tiny stinger */}
        <rect x="19" y="10" width="2" height="1" fill={outline} />

        {/* Expressive eye & rosy cheek */}
        {isSleeping || isOffline ? (
          <rect x="6" y="10" width="2" height="1" fill={outline} />
        ) : (
          <>
            <rect x="6" y="9" width="1" height="1" fill="var(--zenshi-card)" />
            <rect x="7" y="9" width="1" height="2" fill={outline} />
            <rect x="6" y="10" width="1" height="1" fill={outline} />
          </>
        )}
        {!isOffline ? (
          <rect x="4" y="11" width="2" height="1" fill="var(--zenshi-danger)" opacity="0.45" />
        ) : null}

        {/* Quiet sleeping z */}
        {isSleeping ? (
          <g fill="var(--zenshi-muted)">
            <rect x="1" y="1" width="3" height="1" />
            <rect x="2" y="2" width="1" height="1" />
            <rect x="1" y="3" width="3" height="1" />
          </g>
        ) : null}
      </svg>

      {/* Corner status dot on live states */}
      {isWorking || isWaiting ? (
        <span
          className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-zenshi-card"
          style={{
            backgroundColor: isWorking ? "var(--zenshi-success)" : "var(--zenshi-warning)",
          }}
        />
      ) : null}
    </span>
  );
}

type BoardFilterMode = "all" | "done" | "stall";
type SwarmSubView = "colony" | "topology" | "board" | "raw";
type RawFileId = "members.json" | "board.jsonl" | "plan.json";

export function SwarmTab({
  swarm,
  endpoints = [],
  routingGroups = [],
  providerOrder,
  activeSwarmModel,
  mainModel,
  defaultModel,
  onUpdateSwarmModel,
  onUpdateMemberModels,
  swarmPaused,
  onPauseSwarm,
  onResumeSwarm,
  onDiscardSwarm,
  onReadBoard,
  maxParallelWorkers,
  onUpdateMaxParallelWorkers,
  onOpenConcurrencySettings,
  onRefresh,
}: SwarmTabProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const labels = swarmLabels(locale);
  const [subView, setSubView] = useState<SwarmSubView>("colony");
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [selectedChannel, setSelectedChannel] = useState<string>("all");
  const [boardSearch, setBoardSearch] = useState("");
  const [boardFilter, setBoardFilter] = useState<BoardFilterMode>("all");
  const [hideInactive, setHideInactive] = useState(false);
  const [expandBroadcast, setExpandBroadcast] = useState(false);
  const [hoveredGraphAgent, setHoveredGraphAgent] = useState<string | null>(null);
  const graphContainerRef = useRef<HTMLDivElement | null>(null);
  const [graphWidth, setGraphWidth] = useState<number>(520);
  const [activeRawFile, setActiveRawFile] = useState<RawFileId>("members.json");
  const [copiedRaw, setCopiedRaw] = useState(false);
  const copyRawTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [previewShot, setPreviewShot] = useState<SwarmScreenshotItem | null>(null);
  const [editModelsOpen, setEditModelsOpen] = useState(false);
  const [localPaused, setLocalPaused] = useState(false);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [goalExpanded, setGoalExpanded] = useState(false);

  useEffect(() => {
    setGoalExpanded(false);
  }, [swarm.sessionId]);

  useEffect(() => {
    return () => {
      if (copyRawTimerRef.current) clearTimeout(copyRawTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (subView !== "topology") return;
    const el = graphContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const next = Math.max(320, Math.round(el.clientWidth));
      setGraphWidth((prev) => (Math.abs(prev - next) >= 12 ? next : prev));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [subView]);

  // Discard ends this dispatch, not the roster. Use the existing offline visuals
  // for the list and graph without revoking model edits or reuse in a later task.
  const offline = swarm.discarded && !swarm.active && !swarm.paused && !swarm.pendingCount;
  const display = useMemo(() => offline
    ? { ...swarm, members: swarm.members.map((member) => ({ ...member, state: "killed" as const })) }
    : swarm, [offline, swarm]);
  const summary = useMemo(() => groupSwarmThreadsAndMembers(display), [display]);

  const topology = useMemo(
    () =>
      buildSwarmTopologyGraph(display, {
        hideInactive,
        expandBroadcast,
        width: graphWidth,
      }),
    [display, hideInactive, expandBroadcast, graphWidth],
  );

  const stateLabel = (state: SwarmMemberState): string => {
    if (offline) return t("swarm.state.killed");
    switch (state) {
      case "working":
        return t("swarm.state.working");
      case "waiting":
        return t("swarm.state.waiting");
      case "frozen":
        return labels.frozen;
      case "stopped":
        return t("swarm.state.stopped");
      case "killed":
        return t("swarm.state.killed");
    }
  };

  const availableChannels = useMemo(() => {
    const names = new Set<string>(swarm.boardChannels);
    for (const ch of swarm.channels ?? []) {
      if (!ch.archived) names.add(ch.name.toLowerCase());
    }
    for (const msg of swarm.messages) {
      if (msg.channel) names.add(msg.channel.toLowerCase());
    }
    return [...names];
  }, [swarm.channels, swarm.boardChannels, swarm.messages]);

  const rosterNames = useMemo(() => swarm.members.map((m) => m.name), [swarm.members]);

  const history = useSwarmBoardHistory(swarm, onReadBoard, subView === "raw" ? {} : {
    search: boardSearch.trim(), channel: selectedChannel, agent: selectedAgent ?? undefined, filter: boardFilter,
  });
  const filteredMessages = useMemo((): readonly SwarmBoardMessageItem[] => {
    if (history.page) return history.page.messages;
    const q = boardSearch.trim().toLowerCase();
    return swarm.messages.filter((msg) => {
      if (selectedChannel !== "all") {
        const msgCh = (msg.channel ?? "main").toLowerCase();
        const mentionsCh = msg.mentions.some(
          (m) => m.replace(/^@/, "").toLowerCase() === `#${selectedChannel}`,
        );
        if (msgCh !== selectedChannel && !mentionsCh) return false;
      }
      if (selectedAgent) {
        const target = selectedAgent.toLowerCase();
        const matchesAuthor = msg.agent.toLowerCase() === target;
        const matchesMention = msg.mentions.some((m) => {
          const clean = m.replace(/^@/, "").toLowerCase();
          return clean === target || (target.startsWith(`${clean}-`) && /^\d+$/.test(target.slice(clean.length + 1)));
        });
        if (!matchesAuthor && !matchesMention) return false;
      }
      if (boardFilter === "done" && msg.kind !== "done" && !/\[done\]/i.test(msg.text)) {
        return false;
      }
      if (boardFilter === "stall" && msg.kind !== "stall" && !/\[stall\]/i.test(msg.text)) {
        return false;
      }
      if (q) {
        const hay = `#${msg.seq} ${msg.agent} ${msg.text}`.toLowerCase();
        if (!hay.includes(q) && !displayBoardMessage(msg, endpoints, routingGroups, isZh).toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [history.page, swarm.messages, selectedChannel, selectedAgent, boardFilter, boardSearch, endpoints, routingGroups, isZh]);

  const taskStatusTotals = useMemo(() => {
    let inProgress = 0;
    let blocked = 0;
    for (const th of summary.threadSummaries) {
      inProgress += th.inProgressCount;
      blocked += th.blockedCount;
    }
    return { inProgress, blocked };
  }, [summary.threadSummaries]);

  const overallPct =
    summary.counts.tasksTotal === 0
      ? 0
      : Math.round((summary.counts.tasksDone / summary.counts.tasksTotal) * 100);

  const visibleMembers = useMemo(() => {
    const ordered = MEMBER_STATE_ORDER.flatMap((state) => summary.memberGroups[state]);
    if (!hideInactive) return ordered;
    return ordered.filter((m) => m.state === "working" || m.state === "waiting");
  }, [summary.memberGroups, hideInactive]);

  const memberModels = useMemo(() => {
    const selected = defaultModel ?? activeSwarmModel;
    const fallback = selected && selected !== "inherit" && selected !== "default" ? selected : mainModel;
    return new Map(swarm.members.map((member) => {
      const effective = resolveSwarmMemberEffectiveModel(
        member.modelSource === "main" || member.modelSource === "default" ? undefined : member.model,
        member.modelSource === "main" ? mainModel : fallback,
        endpoints, isZh, routingGroups,
      );
      const { provider } = modelDisplay(effective.raw, endpoints, routingGroups, isZh);
      const model = effective.label;
      return [member.name.toLowerCase(), { provider, model, combined: provider ? `${provider} · ${model}` : model }];
    }));
  }, [swarm.members, mainModel, defaultModel, activeSwarmModel, endpoints, routingGroups, isZh]);

  const effectivePaused = swarmPaused ?? swarm.paused ?? localPaused;
  const hasFrozen = summary.memberGroups.frozen.length > 0;
  const pausedMemberCount = summary.counts.stopped + summary.memberGroups.frozen.length;
  const canPause = Boolean(onPauseSwarm) && !effectivePaused && !pauseBusy && !offline &&
    (swarm.active || summary.counts.working > 0 || (swarm.pendingCount ?? 0) > 0);
  const canResume = Boolean(onResumeSwarm) && !offline && !pauseBusy &&
    (effectivePaused || (swarmPaused === undefined && swarm.paused === undefined && pausedMemberCount > 0));

  const handlePauseClick = async () => {
    if (!onPauseSwarm || !canPause) return;
    setPauseBusy(true);
    try {
      await onPauseSwarm();
      if (swarmPaused === undefined) setLocalPaused(true);
    } finally {
      setPauseBusy(false);
    }
  };

  const handleResumeClick = async () => {
    if (!onResumeSwarm || !canResume) return;
    setPauseBusy(true);
    try {
      await onResumeSwarm();
      if (swarmPaused === undefined) setLocalPaused(false);
    } finally {
      setPauseBusy(false);
    }
  };

  const handleSaveMemberModels = async (updates: readonly SwarmMemberModelUpdate[]) => {
    if (!onUpdateMemberModels) {
      throw new Error(isZh ? "蜂群会话不可用" : "Swarm session unavailable");
    }
    await onUpdateMemberModels(updates);
  };

  const rawContent = useMemo(() => {
    if (activeRawFile === "members.json") {
      return (
        swarm.rawFiles?.membersJson ||
        JSON.stringify(
          {
            title: swarm.goal,
            members: swarm.members,
            ...(swarm.channels ? { channels: swarm.channels } : {}),
          },
          null,
          2,
        )
      );
    }
    if (activeRawFile === "board.jsonl") {
      if (history.page) return history.page.raw;
      return (
        swarm.rawFiles?.boardJsonl ||
        swarm.messages.map((m) => JSON.stringify(m)).join("\n")
      );
    }
    return (
      swarm.rawFiles?.planJson ||
      JSON.stringify(
        {
          goal: swarm.goal,
          threads: swarm.threads,
          screenshots: swarm.screenshots,
        },
        null,
        2,
      )
    );
  }, [activeRawFile, history.page, swarm]);

  const sessionPicker = onUpdateSwarmModel && (activeSwarmModel || endpoints.some((ep) => ep.enabled)) ? (
    <SwarmModelPicker
      endpoints={endpoints}
      providerOrder={providerOrder}
      activeSwarmModel={activeSwarmModel}
      routingGroups={swarmDefaultGroups(routingGroups, endpoints)}
      onSelect={onUpdateSwarmModel}
      followMainLabel={t("swarm.followMain")}
      ariaLabel={t("swarm.sessionModel")}
    />
  ) : null;

  return (
    <div className="flex h-full flex-col overflow-hidden text-zenshi-fg" data-testid="aux-swarm-tab">
      {/* Goal Header, Multi-Segment Progress Ring & 4-View Tabs */}
      <div className="border-b border-zenshi-border px-4 pt-3 pb-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {summary.counts.tasksTotal > 0 ? (
              <SwarmMultiSegmentRing
                done={summary.counts.tasksDone}
                inProgress={taskStatusTotals.inProgress}
                blocked={taskStatusTotals.blocked}
                total={summary.counts.tasksTotal}
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-xs text-zenshi-muted">
                <span
                  className="inline-block h-2 w-2 shrink-0 rounded-full"
                  style={{
                    backgroundColor: swarm.active ? "var(--zenshi-success)" : "var(--zenshi-muted)",
                  }}
                  aria-hidden="true"
                />
                <span className="font-medium text-zenshi-fg-secondary">
                  {offline ? t("swarm.state.killed") : hasFrozen ? labels.frozenSwarm : effectivePaused ? labels.paused : swarm.active ? t("swarm.active") : t("swarm.idle")}
                </span>
                {effectivePaused && <span className="tabular-nums">{labels.queued(swarm.pendingCount ?? 0)}</span>}
                <span className="tabular-nums">
                  {summary.counts.working} / {summary.counts.totalMembers}
                </span>
                {summary.counts.tasksTotal > 0 ? (
                  <span className="font-mono text-[11px] tabular-nums">
                    · {summary.counts.tasksDone}/{summary.counts.tasksTotal} ({overallPct}%)
                  </span>
                ) : null}
              </div>
              {swarm.goal.trim().length > 0 && (
                <h2
                  data-testid="swarm-goal-heading"
                  data-expanded={goalExpanded ? "true" : "false"}
                  className={`mt-0.5 text-sm font-medium text-zenshi-fg ${
                    goalExpanded
                      ? "max-h-36 overflow-y-auto break-words pr-1 leading-snug"
                      : "min-w-0 truncate"
                  }`}
                  title={goalExpanded ? undefined : swarm.goal}
                >
                  <button
                    type="button"
                    data-testid="swarm-goal-toggle"
                    aria-expanded={goalExpanded}
                    onClick={() => setGoalExpanded((prev) => !prev)}
                    className={`cursor-pointer w-full min-w-0 rounded-sm text-left text-sm font-medium text-zenshi-fg outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                      goalExpanded ? "break-words leading-snug" : "block truncate"
                    }`}
                  >
                    {swarm.goal}
                  </button>
                </h2>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <SwarmConcurrencyBadge
              {...(maxParallelWorkers !== undefined ? { maxParallelWorkers } : {})}
              {...(onUpdateMaxParallelWorkers ? { onUpdate: onUpdateMaxParallelWorkers } : {})}
              {...(onOpenConcurrencySettings ? { onOpenSettings: onOpenConcurrencySettings } : {})}
            />
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border border-transparent text-zenshi-muted outline-none transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                aria-label="Refresh swarm overview"
                title="Refresh swarm overview"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 4-View Switcher: Colony | Topology Replay | Board | Raw */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1">
          {(
            [
              { id: "colony", Icon: LayoutGrid, label: t("swarm.view.colony") },
              { id: "topology", Icon: Network, label: t("swarm.view.topology") },
              {
                id: "board",
                Icon: MessageSquare,
                label: `${t("swarm.view.board")} (${swarm.boardTotal ?? swarm.messages.length})`,
              },
              {
                id: "raw",
                Icon: FileCode2,
                label: "Raw",
              },
            ] as const
          ).map(({ id, Icon, label }) => (
            <button
              key={id}
              type="button"
              data-testid={`swarm-subview-${id}`}
              onClick={() => setSubView(id)}
              className={`inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors duration-150 motion-reduce:transition-none ${
                subView === id
                  ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                  : "text-zenshi-muted hover:text-zenshi-fg"
              }`}
            >
              <Icon className="h-3 w-3" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto">
        {/* VIEW 1: Animated Zenshi Colony Matrix + Threads + Roster */}
        {subView === "colony" && (
          <>
            <section className="border-b border-zenshi-border px-4 py-3" aria-label="Animated colony">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-zenshi-muted">
                  <Users className="h-3.5 w-3.5" />
                  <span>{t("swarm.workerRoster")}</span>
                </h3>
                <div className="flex items-center gap-2">
                  {(pausedMemberCount > 0 || summary.counts.killed > 0) && (
                    <button
                      type="button"
                      data-testid="swarm-toggle-hide-inactive"
                      onClick={() => setHideInactive((v) => !v)}
                      className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    >
                      {hideInactive ? (
                        <Eye className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <EyeOff className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>{isZh ? "隐藏休眠" : "Hide inactive"}</span>
                    </button>
                  )}
                  <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                    {summary.counts.working}W · {summary.counts.waiting}I · {pausedMemberCount}P ·{" "}
                    {summary.counts.killed}K
                  </span>
                </div>
              </div>

              {visibleMembers.length === 0 ? (
                <div className="flex items-center gap-3 py-2">
                  <ZenshiSwarmUnitSprite state="stopped" isCoordinator frameless />
                  <p className="flex-1 text-xs text-zenshi-muted">{t("swarm.noMembers")}</p>
                  {sessionPicker}
                </div>
              ) : (
                <div className="space-y-2">
                  {/* Issue #109: Compact 3-button Swarm action bar + session model picker */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-0.5">
                    <div
                      data-testid="swarm-action-bar"
                      className="inline-flex flex-wrap items-center gap-1.5"
                    >
                      <button
                        type="button"
                        data-testid="swarm-edit-models-button"
                        onClick={() => setEditModelsOpen(true)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-2.5 text-[11px] font-medium text-zenshi-fg outline-none transition-colors duration-150 hover:border-zenshi-border-strong hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                      >
                        <SlidersHorizontal className="h-3 w-3 text-zenshi-muted" aria-hidden="true" />
                        <span>{isZh ? "编辑成员模型" : "Edit member models"}</span>
                      </button>

                      <button
                        type="button"
                        data-testid="swarm-pause-button"
                        disabled={!canPause}
                        title={
                          offline ? t("swarm.state.killed") : !onPauseSwarm
                            ? isZh
                              ? "当前运行时暂未接入暂停蜂群能力"
                              : "Pause control is not wired for this runtime yet"
                            : !effectivePaused && !canPause
                              ? t("swarm.idle")
                              : effectivePaused
                              ? isZh
                                ? "蜂群已暂停"
                                : "Swarm is already paused"
                              : isZh
                                ? "暂停全部运行中的蜂群成员"
                                : "Pause active swarm members"
                        }
                        onClick={() => {
                          void handlePauseClick();
                        }}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-2.5 text-[11px] font-medium text-zenshi-fg outline-none transition-colors duration-150 hover:border-zenshi-border-strong hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
                      >
                        <Pause className="h-3 w-3 text-zenshi-muted" aria-hidden="true" />
                        <span>{onDiscardSwarm ? labels.stopPause : isZh ? "暂停蜂群" : "Pause swarm"}</span>
                      </button>

                      <button
                        type="button"
                        data-testid="swarm-resume-button"
                        disabled={!canResume}
                        title={
                          offline ? t("swarm.state.killed") : !onResumeSwarm
                            ? isZh
                              ? "当前运行时暂未接入恢复蜂群能力"
                              : "Resume control is not wired for this runtime yet"
                            : isZh
                              ? "恢复已暂停的蜂群成员"
                              : "Resume paused swarm members"
                        }
                        onClick={() => {
                          void handleResumeClick();
                        }}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${
                          effectivePaused
                            ? "border-zenshi-primary/45 bg-zenshi-primary/12 text-zenshi-fg hover:bg-zenshi-primary/20"
                            : "border-zenshi-border bg-zenshi-card text-zenshi-fg hover:border-zenshi-border-strong hover:bg-[var(--zenshi-hover)]"
                        }`}
                      >
                        <Play className="h-3 w-3" aria-hidden="true" />
                        <span>
                          {hasFrozen ? labels.startFrozen : labels.resume}
                          {pausedMemberCount > 0 ? ` (${pausedMemberCount})` : ""}
                        </span>
                      </button>
                      {onDiscardSwarm && (effectivePaused || swarm.active || Boolean(swarm.pendingCount)) && (
                        <button type="button" data-testid="swarm-discard-button" disabled={pauseBusy}
                          onClick={() => void onDiscardSwarm()}
                          className="inline-flex h-7 items-center rounded-md border border-zenshi-border bg-zenshi-card px-2.5 text-[11px] font-medium text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-50 motion-reduce:transition-none">
                          {labels.stopDiscard}
                        </button>
                      )}
                    </div>

                    {sessionPicker}
                  </div>
                  <div className="divide-y divide-zenshi-border overflow-hidden rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)]">
                    {visibleMembers.map((member) => {
                      const isSelected = selectedAgent === member.name;
                      const isCoord =
                        member.name.toLowerCase() === "coordinator" ||
                        member.role.toLowerCase().includes("coordinator");
                      const effectiveModel = memberModels.get(member.name.toLowerCase())!;
                      return (
                        <button
                          key={member.name}
                          type="button"
                          onClick={() =>
                            setSelectedAgent((prev) => (prev === member.name ? null : member.name))
                          }
                          className={`flex w-full items-center justify-between gap-2.5 px-2.5 py-2 text-left transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                            isCoord
                              ? "border-l-2 border-l-[var(--zenshi-warning)] bg-[var(--zenshi-fill-muted)]"
                              : "border-l-2 border-l-transparent"
                          } ${
                            isSelected ? "bg-[var(--zenshi-fill-muted)]" : "hover:bg-[var(--zenshi-hover)]"
                          }`}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <div className="shrink-0">
                              <ZenshiSwarmUnitSprite
                                state={member.state}
                                isCoordinator={isCoord}
                                name={member.name}
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className="inline-block h-2 w-2 shrink-0 rounded-full"
                                  style={{ backgroundColor: getMemberDotColor(member.state) }}
                                />
                                <span className="min-w-0 truncate font-mono text-xs font-medium text-zenshi-fg" title={member.name}>
                                  {member.name}
                                </span>
                                <span
                                  className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${
                                    isCoord
                                      ? "border border-zenshi-border-strong bg-zenshi-card text-zenshi-warning"
                                      : "text-zenshi-muted"
                                  }`}
                                >
                                  {isCoord ? t("swarm.roleLead") : t("swarm.roleWorker")}
                                </span>
                                <span className="shrink-0 text-[11px] text-zenshi-muted">
                                  {stateLabel(member.state)}
                                </span>
                                {member.forkedFrom ? (
                                  <span className="font-mono text-[11px] text-zenshi-muted">
                                    fork:@{member.forkedFrom}
                                  </span>
                                ) : null}
                                {member.channels?.map((ch) => (
                                  <span
                                    key={ch}
                                    className="font-mono text-[11px] text-zenshi-primary"
                                  >
                                    #{ch}
                                  </span>
                                ))}
                              </div>
                              <div
                                className="mt-0.5 truncate text-[11px]"
                                style={{
                                  color:
                                    member.state === "working"
                                      ? "var(--zenshi-primary)"
                                      : "var(--zenshi-muted)",
                                }}
                              >
                                {member.taskSummary || member.role}
                              </div>
                            </div>
                          </div>

                          <div className="flex min-w-0 max-w-[48%] shrink-0 flex-col items-end gap-0.5">
                            <span className="inline-flex max-w-full items-center gap-1 rounded border border-zenshi-border px-1.5 py-0.5 font-mono text-[11px] text-zenshi-muted">
                              <GitBranch className="h-3 w-3 shrink-0" />
                              <span className="truncate" title={member.branch ?? member.workspaceMode}>{member.branch ?? member.workspaceMode}</span>
                            </span>
                            <span
                              data-testid={`swarm-member-route-${member.name}`}
                              className="flex min-w-0 max-w-full items-center text-[11px] text-zenshi-fg-secondary"
                              title={effectiveModel.combined}
                            >
                              {effectiveModel.provider && <>
                                <span className="max-w-[45%] truncate">{effectiveModel.provider}</span>
                                <span className="shrink-0 whitespace-pre text-zenshi-muted"> · </span>
                              </>}
                              <span data-testid={`swarm-member-model-${member.name}`} className="truncate font-mono">
                                {effectiveModel.model}
                              </span>
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* Thread Groups */}
            <section className="border-b border-zenshi-border px-4 py-3" aria-label="Plan threads">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-[11px] font-medium uppercase tracking-wide text-zenshi-muted">
                  {t("swarm.threadGroups")}
                </h3>
                <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                  {summary.threadSummaries.length}
                </span>
              </div>

              {summary.threadSummaries.length === 0 ? (
                <p className="text-xs text-zenshi-muted">{t("swarm.noThreads")}</p>
              ) : (
                <div className="space-y-2">
                  {summary.threadSummaries.map((item) => (
                    <div
                      key={item.thread.id}
                      className="rounded-md border border-zenshi-border px-3 py-2"
                      style={{ backgroundColor: "var(--zenshi-fill-subtle)" }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-zenshi-fg">
                          {item.thread.title}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted">
                          {item.doneCount}/{item.totalCount}
                        </span>
                      </div>

                      {item.thread.tasks.length > 0 && (
                        <ul className="mt-2 space-y-1">
                          {item.thread.tasks.map((task) => (
                            <li
                              key={task.id}
                              className="flex items-start justify-between gap-2 text-xs"
                            >
                              <span className="flex min-w-0 items-start gap-1.5">
                                {task.status === "done" ? (
                                  <CheckCircle2
                                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                                    style={{ color: "var(--zenshi-success)" }}
                                  />
                                ) : task.status === "in_progress" ? (
                                  <CircleDot
                                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                                    style={{ color: "var(--zenshi-primary)" }}
                                  />
                                ) : task.status === "blocked" ? (
                                  <AlertTriangle
                                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                                    style={{ color: "var(--zenshi-danger)" }}
                                  />
                                ) : (
                                  <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zenshi-muted" />
                                )}
                                <span
                                  className={
                                    task.status === "done"
                                      ? "text-zenshi-muted"
                                      : "text-zenshi-fg-secondary"
                                  }
                                >
                                  {task.title}
                                </span>
                              </span>
                              {task.owner && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSelectedAgent((prev) =>
                                      prev === task.owner ? null : (task.owner ?? null),
                                    )
                                  }
                                  className="inline-flex h-6 shrink-0 items-center font-mono text-[11px] text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:text-zenshi-fg"
                                >
                                  @{task.owner}
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {/* VIEW 2: Directed @mention Collaboration Topology Graph (Capsule Pills, Curved Bezier Fan & Counts) */}
        {subView === "topology" && (
          <section className="border-b border-zenshi-border px-4 py-3" aria-label="Swarm topology">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-mono text-zenshi-muted tabular-nums">
                {topology.nodes.length} {isZh ? "节点" : "nodes"} · {topology.edges.length}{" "}
                {isZh ? "连线" : "edges"}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={hideInactive}
                  data-testid="swarm-topology-active-only"
                  title={
                    topology.inactiveCount === 0
                      ? t("swarm.topology.activeOnlyAllActive")
                      : t("swarm.topology.activeOnlyTooltip", { count: topology.inactiveCount })
                  }
                  onClick={() => setHideInactive((v) => !v)}
                  className={`inline-flex h-6 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                    hideInactive
                      ? "border-zenshi-primary/45 bg-zenshi-primary/12 text-zenshi-fg"
                      : "border-zenshi-border bg-zenshi-card text-zenshi-muted hover:border-zenshi-border-strong hover:text-zenshi-fg"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`relative inline-flex h-3 w-5 shrink-0 items-center rounded-full transition-colors duration-150 motion-reduce:transition-none ${
                      hideInactive ? "bg-zenshi-primary" : "bg-zenshi-fg/20"
                    }`}
                  >
                    <span
                      className={`inline-block h-2 w-2 rounded-full bg-zenshi-card transition-transform duration-150 motion-reduce:transition-none ${
                        hideInactive ? "translate-x-2.5" : "translate-x-0.5"
                      }`}
                    />
                  </span>
                  <span>{t("swarm.topology.activeOnly")}</span>
                  {hideInactive && topology.inactiveCount > 0 ? (
                    <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                      (-{topology.inactiveCount})
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={topology.broadcastEdgeCount > 0 && expandBroadcast}
                  disabled={topology.broadcastEdgeCount === 0}
                  data-testid="swarm-topology-expand-all"
                  title={
                    topology.broadcastEdgeCount === 0
                      ? t("swarm.topology.expandAllEmpty")
                      : t("swarm.topology.expandAllTooltip")
                  }
                  onClick={() => setExpandBroadcast((v) => !v)}
                  className={`inline-flex h-6 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:cursor-not-allowed disabled:opacity-45 motion-reduce:transition-none ${
                    topology.broadcastEdgeCount > 0 && expandBroadcast
                      ? "border-zenshi-primary/45 bg-zenshi-primary/12 text-zenshi-fg"
                      : "border-zenshi-border bg-zenshi-card text-zenshi-muted hover:border-zenshi-border-strong hover:text-zenshi-fg"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`relative inline-flex h-3 w-5 shrink-0 items-center rounded-full transition-colors duration-150 motion-reduce:transition-none ${
                      topology.broadcastEdgeCount > 0 && expandBroadcast
                        ? "bg-zenshi-primary"
                        : "bg-zenshi-fg/20"
                    }`}
                  >
                    <span
                      className={`inline-block h-2 w-2 rounded-full bg-zenshi-card transition-transform duration-150 motion-reduce:transition-none ${
                        topology.broadcastEdgeCount > 0 && expandBroadcast
                          ? "translate-x-2.5"
                          : "translate-x-0.5"
                      }`}
                    />
                  </span>
                  <span className="font-mono">{t("swarm.topology.expandAll")}</span>
                </button>
              </div>
            </div>

            {topology.nodes.length === 0 ? (
              <p className="py-6 text-center text-xs text-zenshi-muted">{t("swarm.topologyEmpty")}</p>
            ) : (
              <div ref={graphContainerRef} className="w-full">
                {(() => {
                  const focusAgent = (hoveredGraphAgent ?? selectedAgent)?.toLowerCase() ?? null;
                  const nodeByName = new Map(topology.nodes.map((n) => [n.name, n]));
                  const connectedToFocus = new Set<string>();
                  if (focusAgent) {
                    connectedToFocus.add(focusAgent);
                    for (const edge of topology.edges) {
                      if (edge.from === focusAgent || edge.to === focusAgent) {
                        connectedToFocus.add(edge.from);
                        connectedToFocus.add(edge.to);
                      }
                    }
                  }

                  const renderedEdges = topology.edges
                    .map((edge) => {
                      const src = nodeByName.get(edge.from);
                      const dst = nodeByName.get(edge.to);
                      if (!src || !dst) return null;
                      const geom = computeSwarmEdgeGeom(src, dst);
                      const strokeWidth = Number(
                        (1 + (3 * edge.count) / Math.max(1, topology.maxEdgeCount)).toFixed(2),
                      );
                      const isViaAllOnly = (edge.directCount ?? edge.count) === 0 && (edge.viaAllCount ?? 0) > 0;
                      const isIncident =
                        focusAgent !== null && (edge.from === focusAgent || edge.to === focusAgent);
                      const dimmed = focusAgent !== null && !isIncident;
                      return {
                        edge,
                        geom,
                        strokeWidth,
                        isViaAllOnly,
                        isIncident,
                        dimmed,
                      };
                    })
                    .filter((item): item is NonNullable<typeof item> => item !== null);

                  return (
                    <>
                      <div className="overflow-x-auto rounded-xl border border-zenshi-border bg-zenshi-bg">
                        <svg
                          viewBox={`0 0 ${topology.width} ${topology.height}`}
                          style={{ height: `${topology.height}px`, minHeight: "220px" }}
                          className="zenshi-swarm-graph block w-full"
                          role="img"
                          data-testid="swarm-topology-svg"
                          aria-label="Swarm @mention collaboration graph"
                        >
                          <defs>
                            <marker
                              id="zenshi-swarm-arrow"
                              viewBox="0 0 10 10"
                              refX="8.5"
                              refY="5"
                              markerUnits="userSpaceOnUse"
                              markerWidth="8"
                              markerHeight="8"
                              orient="auto-start-reverse"
                            >
                              <path
                                className="zenshi-swarm-arrowhead"
                                d="M1,1.2 L9,5 L1,8.8 Q2.6,5 1,1.2 z"
                              />
                            </marker>
                            <marker
                              id="zenshi-swarm-arrow-hot"
                              viewBox="0 0 10 10"
                              refX="8.5"
                              refY="5"
                              markerUnits="userSpaceOnUse"
                              markerWidth="8"
                              markerHeight="8"
                              orient="auto-start-reverse"
                            >
                              <path
                                fill="var(--zenshi-fg)"
                                d="M1,1.2 L9,5 L1,8.8 Q2.6,5 1,1.2 z"
                              />
                            </marker>
                          </defs>

                          {/* Layer 1: Curved Quadratic Bezier Edges */}
                          <g>
                            {renderedEdges.map(({ edge, geom, strokeWidth, isViaAllOnly, isIncident, dimmed }) => (
                              <path
                                key={`${edge.from}->${edge.to}`}
                                d={geom.d}
                                strokeWidth={strokeWidth}
                                markerEnd={
                                  isIncident || edge.isLatestStep
                                    ? "url(#zenshi-swarm-arrow-hot)"
                                    : "url(#zenshi-swarm-arrow)"
                                }
                                className={`zenshi-swarm-edge${isViaAllOnly ? " is-via-all" : ""}${
                                  isIncident || edge.isLatestStep ? " is-hot" : ""
                                }${dimmed ? " is-dim" : ""}`}
                              >
                                <title>
                                  {`${edge.from} → ${edge.to}: ${edge.count}`}
                                </title>
                              </path>
                            ))}
                          </g>

                          {/* Layer 2: Halod Edge Message Count Badges */}
                          <g>
                            {renderedEdges.map(({ edge, geom, dimmed }) =>
                              edge.count > 1 ? (
                                <text
                                  key={`cnt:${edge.from}->${edge.to}`}
                                  x={geom.mx}
                                  y={geom.my + 3}
                                  textAnchor="middle"
                                  className={`zenshi-swarm-count${dimmed ? " is-dim" : ""}`}
                                >
                                  {edge.count}
                                </text>
                              ) : null,
                            )}
                          </g>

                          {/* Layer 3: Capsule Pill Nodes with Outer Dashed Halo, Mini Pixel Bee & @all Badge */}
                          <g>
                            {topology.nodes.map((node) => {
                              const isSelected = selectedAgent?.toLowerCase() === node.name;
                              const isHovered = hoveredGraphAgent?.toLowerCase() === node.name;
                              const isHot = isSelected || isHovered;
                              const isDim = focusAgent !== null && !connectedToFocus.has(node.name);
                              const isKilled = node.state === "killed";
                              const isWorking = node.state === "working";
                              const isWaiting = node.state === "waiting";
                              const showHaloRing =
                                !node.isCoordinator &&
                                ((node.unaddressedCount ?? 0) > 0 || !isKilled);
                              const beeX = node.x - node.w / 2 + 8;
                              const beeY = node.y - 7;
                              const dotX = beeX + 18;
                              const dotY = node.y - 6;
                              const labelX = beeX + 24;
                              const maxChars = Math.max(
                                4,
                                Math.floor((node.x + node.w / 2 - 10 - labelX) / 6.8),
                              );
                              const displayName =
                                node.name.length > maxChars
                                  ? `${node.name.slice(0, maxChars - 1)}…`
                                  : node.name;
                              const showBcastBadge =
                                !expandBroadcast && (node.broadcastCount ?? 0) > 0;
                              const bcastText = `@all ${node.broadcastCount ?? 0}`;
                              const bcastW = 36 + String(node.broadcastCount ?? 0).length * 6;
                              const model = memberModels.get(node.name.toLowerCase())?.combined;

                              // Deterministic subtle bee hue matching ZenshiSwarmUnitSprite
                              let h = 7;
                              for (let i = 0; i < node.name.length; i += 1) {
                                h = (h * 31 + node.name.charCodeAt(i)) >>> 0;
                              }
                              const hueIdx = node.isCoordinator ? 0 : h % 6;
                              const beeBody = isKilled
                                ? "var(--zenshi-muted)"
                                : `var(--zenshi-bee-${hueIdx}-mid)`;
                              const beeHi = isKilled
                                ? "var(--zenshi-border-strong)"
                                : `var(--zenshi-bee-${hueIdx}-hi)`;
                              const beeStripe = isKilled
                                ? "var(--zenshi-border-strong)"
                                : "var(--zenshi-bee-outline)";

                              return (
                                <g
                                  key={node.name}
                                  data-testid={`swarm-node-${node.name}`}
                                  onMouseEnter={() => setHoveredGraphAgent(node.name)}
                                  onMouseLeave={() => setHoveredGraphAgent(null)}
                                  onClick={() =>
                                    setSelectedAgent((prev) =>
                                      prev?.toLowerCase() === node.name ? null : node.name,
                                    )
                                  }
                                  className={`zenshi-swarm-node${isHot ? " is-hot" : ""}${
                                    isDim ? " is-dim" : ""
                                  }${isKilled ? " is-killed" : ""}${
                                    node.outsider ? " is-outsider" : ""
                                  }`}
                                >
                                  <title>
                                    {`${node.name}${model ? ` · ${model}` : ""} · ${stateLabel(node.state)}${
                                      node.unaddressedCount
                                        ? ` · ${node.unaddressedCount} unaddressed`
                                        : ""
                                    }${node.broadcastCount ? ` · ${node.broadcastCount} @all` : ""}`}
                                  </title>

                                  {showHaloRing ? (
                                    <rect
                                      className="zenshi-swarm-ring"
                                      x={node.x - node.w / 2 - 4}
                                      y={node.y - node.h / 2 - 4}
                                      width={node.w + 8}
                                      height={node.h + 8}
                                      rx={node.h / 2 + 4}
                                    />
                                  ) : null}

                                  <rect
                                    className="zenshi-swarm-node-box"
                                    x={node.x - node.w / 2}
                                    y={node.y - node.h / 2}
                                    width={node.w}
                                    height={node.h}
                                    rx={node.h / 2}
                                  />

                                  {/* Miniature Pixel Bee Emblem inside Pill */}
                                  <g
                                    transform={`translate(${beeX}, ${beeY})`}
                                    shapeRendering="crispEdges"
                                    opacity={isKilled ? "0.45" : "1"}
                                  >
                                    {/* Wings */}
                                    <rect x="6" y="1" width="4" height="3" fill="var(--zenshi-fg)" opacity="0.28" />
                                    {/* Coordinator 3-point crown */}
                                    {node.isCoordinator ? (
                                      <>
                                        <rect x="2" y="2" width="1" height="2" fill={beeHi} />
                                        <rect x="4" y="1" width="1" height="3" fill={beeHi} />
                                        <rect x="6" y="2" width="1" height="2" fill={beeHi} />
                                      </>
                                    ) : null}
                                    {/* Body + stripes */}
                                    <rect x="2" y="5" width="10" height="6" fill={beeBody} />
                                    <rect x="3" y="4" width="8" height="1" fill={beeHi} />
                                    <rect x="6" y="5" width="2" height="6" fill={beeStripe} />
                                    <rect x="10" y="5" width="2" height="6" fill={beeStripe} />
                                    {/* Eye */}
                                    <rect x="3" y="6" width="2" height="2" fill={beeStripe} />
                                    <rect x="3" y="6" width="1" height="1" fill="var(--zenshi-card)" />
                                  </g>

                                  {/* Live shoulder status dot */}
                                  <circle
                                    cx={dotX}
                                    cy={dotY}
                                    r="2.8"
                                    className={`zenshi-swarm-status-dot ${
                                      isWorking
                                        ? "is-working"
                                        : isWaiting
                                          ? "is-waiting"
                                          : "is-muted"
                                    }`}
                                  />

                                  {/* Pill Label */}
                                  <text
                                    x={labelX}
                                    y={node.y + 4}
                                    className={`zenshi-swarm-node-label${
                                      node.isCoordinator ? " is-coord" : ""
                                    }${isKilled ? " is-killed" : ""}`}
                                  >
                                    {displayName}
                                  </text>

                                  {/* @all Broadcast Pill Badge */}
                                  {showBcastBadge ? (
                                    <g
                                      className="zenshi-swarm-bcast"
                                      transform={`translate(${node.x + node.w / 2 - bcastW + 6}, ${
                                        node.y - node.h / 2 - 12
                                      })`}
                                    >
                                      <rect width={bcastW} height={16} rx={8} />
                                      <text x={bcastW / 2} y={11.5} textAnchor="middle">
                                        {bcastText}
                                      </text>
                                    </g>
                                  ) : null}
                                </g>
                              );
                            })}
                          </g>
                        </svg>
                      </div>

                      {/* Quiet Monochrome Graph Legend */}
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zenshi-muted">
                        <span className="inline-flex items-center gap-1.5">
                          <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
                            <line
                              x1="0"
                              y1="4"
                              x2="14"
                              y2="4"
                              stroke="currentColor"
                              strokeWidth="1.5"
                            />
                            <path d="M13,1.5 L19,4 L13,6.5 z" fill="currentColor" />
                          </svg>
                          <span>{isZh ? "直接 @提及" : "Direct @mention"}</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
                            <line
                              x1="0"
                              y1="4"
                              x2="14"
                              y2="4"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              strokeDasharray="3 2.5"
                            />
                            <path d="M13,1.5 L19,4 L13,6.5 z" fill="currentColor" />
                          </svg>
                          <span>{isZh ? "@all 广播" : "@all broadcast"}</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
                            <rect
                              x="1"
                              y="1"
                              width="14"
                              height="8"
                              rx="4"
                              fill="none"
                              stroke="currentColor"
                              strokeDasharray="2 2"
                            />
                          </svg>
                          <span>{isZh ? "活跃节点环" : "Active node halo"}</span>
                        </span>
                      </div>
                    </>
                  );
                })()}

                {topology.edges.length === 0 ? (
                  <p className="mt-2 text-[11px] text-zenshi-muted">{t("swarm.topologyEmpty")}</p>
                ) : null}
              </div>
            )}
          </section>
        )}

        {/* VIEW 4: Raw State Inspector (members.json / board.jsonl / plan.json) */}
        {subView === "raw" && (
          <section className="px-4 py-3" aria-label="Raw swarm files" data-testid="swarm-raw-inspector">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                {(["members.json", "board.jsonl", "plan.json"] as const).map((fileId) => (
                  <button
                    key={fileId}
                    type="button"
                    onClick={() => setActiveRawFile(fileId)}
                    className={`inline-flex h-7 items-center rounded px-2 font-mono text-[11px] transition-colors duration-150 ${
                      activeRawFile === fileId
                        ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                        : "text-zenshi-muted hover:text-zenshi-fg"
                    }`}
                  >
                    {fileId}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (typeof navigator !== "undefined" && navigator.clipboard) {
                    void navigator.clipboard.writeText(rawContent);
                  }
                  if (copyRawTimerRef.current) clearTimeout(copyRawTimerRef.current);
                  setCopiedRaw(true);
                  copyRawTimerRef.current = setTimeout(() => {
                    copyRawTimerRef.current = null;
                    setCopiedRaw(false);
                  }, 1200);
                }}
                className="inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              >
                {copiedRaw ? (
                  <Check className="h-3 w-3 text-zenshi-success" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copiedRaw ? t("chat.copied") : t("chat.copy")}</span>
              </button>
            </div>
            {activeRawFile === "board.jsonl" && history.controls}
            <pre className="max-h-[420px] overflow-auto rounded-md border border-zenshi-border bg-zenshi-surface p-2.5 font-mono text-[11px] leading-relaxed text-zenshi-fg-secondary">
              {rawContent}
            </pre>
          </section>
        )}

        {/* Live Message Board Stream (Visible in Colony & Board views, or when filtered in Topology) */}
        {(subView === "colony" || subView === "board" || (subView === "topology" && selectedAgent !== null)) && (
          <section className="border-b border-zenshi-border px-4 py-3" aria-label="Message board">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-zenshi-muted">
                <MessageSquare className="h-3.5 w-3.5" />
                <span>{t("swarm.messageBoard")}</span>
                <span className="font-mono tabular-nums">({filteredMessages.length})</span>
              </h3>

              <div className="flex items-center gap-1">
                {selectedAgent && (
                  <button
                    type="button"
                    onClick={() => setSelectedAgent(null)}
                    className="inline-flex h-6 items-center gap-1 rounded bg-[var(--zenshi-fill-muted)] px-1.5 font-mono text-[11px] text-zenshi-fg"
                  >
                    <span>@{selectedAgent}</span>
                    <X className="h-3 w-3" />
                  </button>
                )}
                {(["all", "done", "stall"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setBoardFilter(mode)}
                    className={`inline-flex h-7 items-center rounded px-2 font-mono text-[11px] font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                      boardFilter === mode
                        ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                        : "text-zenshi-muted hover:text-zenshi-fg"
                    }`}
                  >
                    {mode === "all" ? t("swarm.filterAll") : `[${mode}]`}
                  </button>
                ))}
              </div>
            </div>

            {subView === "board" && (
              <div className="mb-2.5 space-y-1.5">
                <div className="flex h-7 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-surface px-2">
                  <Search className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <input
                    type="text"
                    value={boardSearch}
                    onChange={(e) => setBoardSearch(e.target.value)}
                    placeholder={isZh ? "搜索消息、#序号或 @成员…" : "Search posts, #seq, or @member…"}
                    data-testid="swarm-board-search"
                    className="w-full rounded bg-transparent text-xs text-zenshi-fg placeholder:text-zenshi-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  />
                  {boardSearch ? (
                    <button
                      type="button"
                      onClick={() => setBoardSearch("")}
                      aria-label="Clear search"
                      className="text-zenshi-muted hover:text-zenshi-fg"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  ) : null}
                </div>

                {availableChannels.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setSelectedChannel("all")}
                      className={`inline-flex h-6 items-center rounded px-1.5 font-mono text-[11px] ${
                        selectedChannel === "all"
                          ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                          : "text-zenshi-muted hover:text-zenshi-fg"
                      }`}
                    >
                      {t("swarm.filterAll")}
                    </button>
                    {availableChannels.map((ch) => (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => setSelectedChannel(ch)}
                        className={`inline-flex h-6 items-center gap-0.5 rounded px-1.5 font-mono text-[11px] ${
                          selectedChannel === ch
                            ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                            : "text-zenshi-muted hover:text-zenshi-fg"
                        }`}
                      >
                        <Hash className="h-2.5 w-2.5" />
                        <span>{ch}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {history.controls}
            {filteredMessages.length === 0 ? (
              history.loading ? null : <p className="text-xs text-zenshi-muted">{t("swarm.noMessages")}</p>
            ) : (
              <div className="divide-y divide-zenshi-border">
                {filteredMessages.map((msg, index) => {
                  const segments = tokenizeBoardMessage(displayBoardMessage(msg, endpoints, routingGroups, isZh));
                  const collapsedRecipients = collapseRecipientGroups(msg.mentions, rosterNames);
                  return (
                    <article key={`${msg.seq}-${index}`} className="py-2.5 first:pt-1">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="font-mono tabular-nums text-zenshi-muted">#{msg.seq}</span>
                          <span className="truncate font-mono font-medium text-zenshi-fg">
                            {msg.agent}
                          </span>
                          {msg.channel && msg.channel !== "main" ? (
                            <span className="font-mono text-zenshi-primary">#{msg.channel}</span>
                          ) : null}
                          {collapsedRecipients.length > 0 &&
                          collapsedRecipients.length < msg.mentions.length ? (
                            <span className="font-mono text-zenshi-muted">
                              → {collapsedRecipients.join(", ")}
                            </span>
                          ) : null}
                          {msg.kind === "brief" && (
                            <span className="rounded border border-zenshi-border px-1 font-mono text-[11px] text-zenshi-muted">
                              {t("swarm.kindBrief")}
                            </span>
                          )}
                        </div>
                        <time className="shrink-0 font-mono tabular-nums text-zenshi-muted">
                          {formatShortTime(msg.timestamp)}
                        </time>
                      </div>
                      <p data-testid={`swarm-board-message-${msg.seq}`} className="mt-1 max-w-[68ch] whitespace-pre-wrap break-words text-xs leading-relaxed text-zenshi-fg-secondary">
                        {segments.map((seg, idx) => {
                          if (seg.kind === "mention") {
                            return (
                              <span
                                key={idx}
                                className="rounded px-1 font-mono font-medium text-zenshi-primary"
                                style={{ backgroundColor: "var(--zenshi-accent-soft)" }}
                              >
                                {seg.value}
                              </span>
                            );
                          }
                          if (seg.kind === "tag") {
                            return (
                              <span
                                key={idx}
                                className="mx-0.5 inline-block rounded px-1.5 font-mono text-[11px] font-medium"
                                style={
                                  seg.tagKind === "done"
                                    ? {
                                        backgroundColor: "var(--zenshi-success-soft)",
                                        color: "var(--zenshi-success)",
                                      }
                                    : {
                                        backgroundColor: "var(--zenshi-warning-soft)",
                                        color: "var(--zenshi-warning)",
                                      }
                                }
                              >
                                {seg.value}
                              </span>
                            );
                          }
                          return <span key={idx}>{seg.value}</span>;
                        })}
                      </p>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Screenshot Timeline Strip */}
        {subView === "colony" && (
          <section className="px-4 py-3" aria-label="Screenshot timeline">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-zenshi-muted">
                <ImageIcon className="h-3.5 w-3.5" />
                <span>{t("swarm.screenshots")}</span>
              </h3>
              <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                {swarm.screenshots.length}
              </span>
            </div>

            {swarm.screenshots.length === 0 ? (
              <p className="text-xs text-zenshi-muted">{t("swarm.noScreenshots")}</p>
            ) : (
              <div className="flex gap-2 overflow-x-auto pb-1">
                {swarm.screenshots.map((shot) => (
                  <button
                    key={shot.id}
                    type="button"
                    onClick={() => setPreviewShot(shot)}
                    className="w-36 shrink-0 overflow-hidden rounded-md border border-zenshi-border text-left transition-colors duration-150 motion-reduce:transition-none hover:border-zenshi-border-strong focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                    style={{ backgroundColor: "var(--zenshi-fill-subtle)" }}
                  >
                    <div className="flex h-20 items-center justify-center overflow-hidden border-b border-zenshi-border bg-zenshi-surface">
                      {shot.dataUrl ? (
                        <img
                          src={shot.dataUrl}
                          alt={shot.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <ImageIcon className="h-5 w-5 text-zenshi-muted" />
                      )}
                    </div>
                    <div className="px-2 py-1.5">
                      <div className="truncate text-[11px] font-medium text-zenshi-fg">
                        {shot.title}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between font-mono text-[11px] text-zenshi-muted">
                        <span className="truncate">{shot.author}</span>
                        <span className="tabular-nums">{formatShortTime(shot.capturedAt)}</span>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}

            {previewShot && (
              <div className="mt-2 rounded-md border border-zenshi-border-strong bg-zenshi-card px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-zenshi-fg">
                      {previewShot.title}
                    </div>
                    <div className="truncate font-mono text-[11px] text-zenshi-muted">
                      {previewShot.path}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewShot(null)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    aria-label="Close screenshot preview"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {previewShot.dataUrl && (
                  <img
                    src={previewShot.dataUrl}
                    alt={previewShot.title}
                    className="mt-2 max-h-48 w-full rounded border border-zenshi-border object-contain"
                  />
                )}
              </div>
            )}
          </section>
        )}
      </div>

      {editModelsOpen ? (
        <SwarmEditModelsModal
          members={swarm.members}
          endpoints={endpoints}
          {...(providerOrder ? { providerOrder } : {})}
          routingGroups={routingGroups}
          activeSwarmModel={defaultModel ?? activeSwarmModel}
          isPaused={effectivePaused}
          isZh={isZh}
          stateLabel={stateLabel}
          onSave={handleSaveMemberModels}
          onClose={() => setEditModelsOpen(false)}
        />
      ) : null}
    </div>
  );
}
