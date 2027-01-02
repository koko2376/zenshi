import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  BarChart3,
  Check,
  ChevronRight,
  Infinity as InfinityIcon,
  Lock,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import {
  inferDesktopModelContextWindow,
  type ModelEndpointConfig,
  type ReasoningEffort,
  type RoutingGroupConfig,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import {
  DAYLIGHT_WAVE_PALETTE,
  NIGHT_WAVE_PALETTE,
  SAKURA_WAVE_PALETTE,
  detectCurrentLiquidVariant,
  spawnLiquidWave,
} from "../../lib/liquid-fx.js";
import { buildOrderedProviderGroups, filterProviderGroups } from "../../lib/model-grouping.js";
import { ModelBrandIcon } from "../common/ModelBrandIcon.js";
import { useRoutePauses } from "../route-graph/route-pauses.js";

export type ModelPickerViewMode = "list";

const EFFORT_STEPS: readonly ReasoningEffort[] = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

const GOLDEN_RATIO = 0.6180339887498949;
const STAR_PARTICLE_COUNT = 22;

interface StarParticleSpec {
  readonly id: number;
  readonly yPct: number;
  readonly durationSec: number;
  readonly delaySec: number;
  readonly brightness: number;
}

function starHash01(index: number, salt: number): number {
  const value = ((index + 1) * salt * 2654435761) % 4294967296;
  return ((value >>> 8) % 1000) / 1000;
}

const STAR_PARTICLES: readonly StarParticleSpec[] = (() => {
  const raw: Array<{
    id: number;
    phase: number;
    brightness: number;
    yPct: number;
  }> = [];
  const byPhase: number[] = [];
  for (let i = 0; i < STAR_PARTICLE_COUNT; i += 1) {
    const b = 0.52 + 0.48 * starHash01(i, 61);
    raw.push({
      id: i,
      phase: ((i + 1) * GOLDEN_RATIO) % 1,
      brightness: Math.round(b * 1000) / 1000,
      yPct: 50,
    });
    byPhase.push(i);
  }
  byPhase.sort((a, b) => raw[a]!.phase - raw[b]!.phase);
  const slots = [
    10, 21, 1, 8, 19, 6, 17, 4, 15, 2, 13, 20, 0, 11, 18, 9, 16, 7, 14, 5, 12, 3,
  ];
  for (let r = 0; r < STAR_PARTICLE_COUNT; r += 1) {
    const targetIdx = byPhase[r]!;
    const slotVal = slots[r] ?? r;
    raw[targetIdx]!.yPct =
      Math.round((10 + (slotVal / (STAR_PARTICLE_COUNT - 1)) * 80) * 100) / 100;
  }
  return raw.map((item) => {
    const dur = 1.65 * (0.92 + 0.16 * starHash01(item.id, 29));
    const delay = -((item.phase + starHash01(item.id, 53) * 0.03) % 1) * dur;
    return {
      id: item.id,
      yPct: item.yPct,
      durationSec: Number(dur.toFixed(3)),
      delaySec: Number(delay.toFixed(3)),
      brightness: item.brightness,
    };
  });
})();

const KNOWN_FIXED_NON_REASONING_RE =
  /(?:gpt-4o|gpt-4-turbo|gpt-3\.5|claude-3-5|deepseek-v3(?:\.\d+)?(?:$|[-_])|deepseek-coder|llama-3|mistral-small|codestral)/i;

function formatCtxTag(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1_000)}K`;
}

const LAST_EFFORT = EFFORT_STEPS.length - 1;

/** Max starts at the last reachable thumb center, not halfway through the final interval. */
export function effortSliderPosition(clientX: number, left: number, width: number, radius = 11) {
  const span = width - 2 * radius;
  if (span <= 0) return undefined;
  const offset = clientX - left - radius;
  const fraction = offset >= span ? 1 : Math.max(0, offset / span);
  const index = fraction === 1 ? LAST_EFFORT : Math.min(LAST_EFFORT - 1, Math.round(fraction * LAST_EFFORT));
  return { fraction, index };
}

export interface PeriodicModelConsoleProps {
  readonly enabledEndpoints: readonly ModelEndpointConfig[];
  readonly providerOrder?: readonly string[];
  readonly routingGroups: readonly RoutingGroupConfig[];
  readonly activeGroupId: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly persistentReasoning?: boolean;
  readonly layout?: string;
  readonly onLayoutChange?: (next: ModelPickerViewMode) => void;
  readonly onSelectGroup: (groupId: string) => void;
  readonly onChangeReasoningEffort: (effort: ReasoningEffort) => void;
  readonly onChangePersistentReasoning?: (enabled: boolean) => void;
  readonly onRefreshModels?: () => void;
  readonly onOpenUsageSettings?: () => void;
  readonly onOpenRoutingSettings: () => void;
  readonly onClose: () => void;
  readonly effortLabelFor: (effort: ReasoningEffort) => string;
}

export function PeriodicModelConsole({
  enabledEndpoints,
  providerOrder,
  routingGroups,
  activeGroupId,
  reasoningEffort,
  persistentReasoning = false,
  onSelectGroup,
  onChangeReasoningEffort,
  onChangePersistentReasoning,
  onRefreshModels,
  onOpenUsageSettings,
  onOpenRoutingSettings,
  onClose,
  effortLabelFor,
}: PeriodicModelConsoleProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [filterQuery, setFilterQuery] = useState("");
  const [collapsedProviders, setCollapsedProviders] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedMatches, setCollapsedMatches] = useState<ReadonlySet<string>>(() => new Set());
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pausedEndpoints = useRoutePauses(enabledEndpoints);
  const [hoveredGroupId, setHoveredGroupId] = useState<string | null>(null);
  const sliderTrackRef = useRef<HTMLDivElement | null>(null);
  const dragPointer = useRef<number | null>(null);
  const [drag, setDrag] = useState<ReturnType<typeof effortSliderPosition>>();
  const showPersistent = persistentReasoning && !drag;
  const targetIdx = drag?.index ?? (showPersistent ? LAST_EFFORT : Math.max(0, EFFORT_STEPS.indexOf(reasoningEffort)));
  const shownEffort = EFFORT_STEPS[targetIdx]!;
  const visualPct = drag?.fraction ?? targetIdx / LAST_EFFORT;

  const q = filterQuery.trim().toLowerCase();
  const providers = useMemo(
    () => buildOrderedProviderGroups(enabledEndpoints, providerOrder),
    [enabledEndpoints, providerOrder],
  );
  const visibleProviders = useMemo(() => filterProviderGroups(providers, q), [providers, q]);
  const collapsed = q ? collapsedMatches : collapsedProviders;
  const toggleProvider = (key: string) => {
    const next = new Set(collapsed);
    if (!next.delete(key)) next.add(key);
    (q ? setCollapsedMatches : setCollapsedProviders)(next);
  };

  useLayoutEffect(() => {
    const popover = popoverRef.current;
    const anchor = popover?.parentElement;
    if (!popover || !anchor) return;
    const titlebar = document.querySelector('[data-testid="workbench-titlebar"]');
    // Keep the width stable when filtering. Reserve the draggable title bar above the menu.
    const preferredWidth = popover.offsetWidth;
    const place = () => {
      const { left, top } = anchor.getBoundingClientRect();
      const width = Math.min(preferredWidth, window.innerWidth - 16);
      const height = Math.max(0, Math.min(420, top - (titlebar?.getBoundingClientRect().bottom ?? 0) - 14));
      popover.style.width = width + "px";
      popover.style.left = Math.max(8 - left, Math.min(0, window.innerWidth - left - width - 8)) + "px";
      popover.style.maxHeight = height + "px";
      popover.dataset.compact = String(height < 350);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(popover);
    observer.observe(anchor);
    if (titlebar) observer.observe(titlebar);
    window.addEventListener("resize", place);
    const target = window.matchMedia("(pointer: coarse)").matches ? popover : searchRef.current ?? popover;
    target.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, []);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (q) {
      list.scrollTop = 0;
      if (list.parentElement) list.parentElement.scrollTop = 0;
    } else list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeGroupId, q]);

  const handlePickerKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    const list = listRef.current;
    const target = event.target as HTMLElement;
    const searching = target === searchRef.current || target === popoverRef.current;
    if (!list || (!searching && !list.contains(target))) return;
    if (searching && event.key === "Enter") {
      event.preventDefault();
      list.querySelector<HTMLButtonElement>("button:not(:disabled):not([aria-expanded])")?.click();
      return;
    }
    if (!searching && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      const header = target.closest('[role="group"]')?.querySelector<HTMLButtonElement>("[aria-expanded]");
      if (!header) return;
      event.preventDefault();
      if (target !== header) {
        if (event.key === "ArrowLeft") header.focus();
      } else if ((event.key === "ArrowRight") !== (header.getAttribute("aria-expanded") === "true")) {
        header.click();
      }
      return;
    }
    const down = event.key === "ArrowDown" || (event.ctrlKey && event.key === "n");
    const up = event.key === "ArrowUp" || (event.ctrlKey && event.key === "p");
    if (!up && !down && (searching || (event.key !== "Home" && event.key !== "End"))) return;
    event.preventDefault();
    const rows = Array.from(list.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    const index = rows.findIndex((row) => row === target);
    const next = searching || event.key === "Home" || event.key === "End"
      ? up || event.key === "End" ? rows.at(-1) : rows[0]
      : rows[(index + (down ? 1 : -1) + rows.length) % rows.length];
    next?.focus({ preventScroll: true });
    next?.scrollIntoView({ block: "nearest" });
  };

  const visibleGroups = useMemo(
    () =>
      routingGroups.filter(
        (g) =>
          (enabledEndpoints.length >= 2 || g.strategy === "orchestrator" || g.id === activeGroupId) &&
          (!q || `${g.label} ${g.strategy}`.toLowerCase().includes(q)),
      ),
    [enabledEndpoints.length, routingGroups, q, activeGroupId],
  );

  const activeEndpoint = useMemo(() => {
    const inspectId = hoveredGroupId ?? activeGroupId;
    if (inspectId.startsWith("model/")) {
      const epId = inspectId.slice("model/".length);
      return enabledEndpoints.find((e) => e.id === epId) ?? enabledEndpoints[0];
    }
    if (enabledEndpoints.length === 1) return enabledEndpoints[0];
    return undefined;
  }, [activeGroupId, enabledEndpoints, hoveredGroupId]);

  const isClaudeSelected = Boolean(
    activeEndpoint &&
      /claude|anthropic/i.test(`${activeEndpoint.model} ${activeEndpoint.label}`),
  );
  const isEffortLocked = Boolean(
    activeEndpoint && KNOWN_FIXED_NON_REASONING_RE.test(activeEndpoint.model),
  );

  const waveDelayRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (waveDelayRef.current) clearTimeout(waveDelayRef.current);
    };
  }, []);

  const triggerMaxEffortInhaleWave = (origin?: {
    readonly clientX: number;
    readonly clientY: number;
  }) => {
    if (typeof window === "undefined") return;
    if (waveDelayRef.current) clearTimeout(waveDelayRef.current);
    const rect = sliderTrackRef.current?.getBoundingClientRect();
    const ox =
      origin?.clientX ?? (rect ? rect.left + rect.width - 11 : window.innerWidth * 0.5);
    const oy =
      origin?.clientY ?? (rect ? rect.top + rect.height / 2 : window.innerHeight - 120);
    // Keep the effect off the input frame.
    waveDelayRef.current = setTimeout(() => {
      waveDelayRef.current = null;
      const variant = detectCurrentLiquidVariant();
      spawnLiquidWave(ox, oy, variant === "dark", {
        mode: "center",
        peel: false,
        palette:
          variant === "sakura"
            ? SAKURA_WAVE_PALETTE
            : variant === "dark"
              ? NIGHT_WAVE_PALETTE
              : DAYLIGHT_WAVE_PALETTE,
        anticDur: 0.32,
        travelDur: 1.8,
        totalDur: 2.75,
      });
    }, 65);
  };

  const applyEffortChange = (next: ReasoningEffort) => {
    if (persistentReasoning) onChangePersistentReasoning?.(false);
    if (next === reasoningEffort) return;
    onChangeReasoningEffort(next);
    if (next === "max") triggerMaxEffortInhaleWave();
  };

  const knobRadius = isClaudeSelected ? 9 : 11;
  const readPointer = (clientX: number) => {
    const rect = sliderTrackRef.current?.getBoundingClientRect();
    return rect && effortSliderPosition(clientX, rect.left, rect.width, knobRadius);
  };
  const finishSliderDrag = (pointerId: number, clientX?: number) => {
    if (dragPointer.current !== pointerId) return;
    dragPointer.current = null;
    setDrag(undefined);
    if (isEffortLocked || clientX === undefined) return;
    const final = readPointer(clientX);
    if (final) applyEffortChange(EFFORT_STEPS[final.index]!);
  };
  const positionCss = (fraction: number) => `calc(${knobRadius}px + (100% - ${2 * knobRadius}px) * ${fraction})`;
  const knobPosCss = positionCss(visualPct);
  const isOff = !showPersistent && shownEffort === "none";
  const energyAttr = shownEffort === "max" ? "max" : shownEffort === "high" || shownEffort === "xhigh" ? "high" : "normal";

  const activeEffortDisplay = isEffortLocked
    ? isZh
      ? "固定"
      : "Fixed"
    : showPersistent
      ? isZh
        ? "持续推理"
        : "Persistent"
      : shownEffort === "none"
        ? isZh
          ? "无"
          : "Off"
        : effortLabelFor(shownEffort);

  return (
    <div
      ref={popoverRef}
      role="dialog"
      tabIndex={-1}
      aria-label={t("composer.modelsHeader")}
      data-testid="composer-model-popover"
      onKeyDown={handlePickerKey}
      className="group/picker absolute bottom-full left-0 z-30 mb-1.5 flex max-h-[420px] w-max min-w-[min(16rem,calc(100vw-16px))] max-w-[min(24rem,calc(100vw-16px))] flex-col overflow-hidden rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1 text-xs focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--zenshi-focus-ring)]"
      style={{ boxShadow: "var(--zenshi-shadow-md)" }}
    >
      <div data-testid="model-selector-panel" className="flex min-h-0 flex-col">
        <div
          data-testid="model-selector-header"
          className="flex shrink-0 items-center justify-between gap-2 px-2 pb-1 text-[12.5px] font-medium text-zenshi-muted"
        >
          <span>{t("composer.modelsHeader")}</span>
          {onRefreshModels && enabledEndpoints.length > 0 ? (
            <button
              type="button"
              onClick={onRefreshModels}
              data-testid="model-selector-header-refresh"
              aria-label={isZh ? "刷新模型" : "Refresh models"}
              title={isZh ? "刷新模型" : "Refresh models"}
              className="inline-flex h-5 w-5 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {enabledEndpoints.length > 0 ? (
          <div className="flex shrink-0 items-center gap-2 border-b border-zenshi-border px-3 text-zenshi-muted">
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              data-testid="model-selector-filter"
              value={filterQuery}
              onChange={(event) => {
                setFilterQuery(event.target.value);
                setCollapsedMatches(new Set());
              }}
              placeholder={isZh ? "筛选模型…" : "Filter models…"}
              aria-label={isZh ? "筛选模型" : "Filter models"}
              className="zenshi-bare-input h-9.5 min-w-0 flex-1 bg-transparent text-[13px] text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
            />
          </div>
        ) : null}

        <div data-testid="model-selector-scroll" className="flex min-h-0 flex-col group-data-[compact=true]/picker:overflow-y-auto group-data-[compact=true]/picker:overscroll-contain">
          <div
            ref={listRef}
            data-testid="model-picker-list-view"
            className="min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain py-1.25 group-data-[compact=true]/picker:shrink-0 group-data-[compact=true]/picker:overflow-visible"
          >
            {visibleGroups.length > 0 ? (
              <div className="flex flex-col gap-px pb-1">
                {visibleGroups.map((grp) => {
                  const selected = grp.id === activeGroupId;
                  const isOrchestrator = grp.strategy === "orchestrator";
                  const resolvePairLabel = (id: string | undefined): string | null => {
                    if (!id) return null;
                    const ep = enabledEndpoints.find((e) => e.id === id);
                    return ep ? ep.label?.trim() || ep.model : null;
                  };
                  const plannerEp =
                    enabledEndpoints.find((e) => e.id === grp.orchestratorEndpointId) ??
                    enabledEndpoints.find((e) => e.tier === "flagship" || e.tier === "reasoning") ??
                    enabledEndpoints[0];
                  const executorEp =
                    enabledEndpoints.find((e) => e.id === grp.executorEndpointId) ??
                    enabledEndpoints.find((e) => e.id !== plannerEp?.id && (e.tier === "fast" || e.tier === "standard")) ??
                    enabledEndpoints.find((e) => e.id !== plannerEp?.id) ??
                    plannerEp;
                  const pairSubtitle = isOrchestrator && plannerEp
                    ? `${resolvePairLabel(plannerEp.id) ?? plannerEp.model}${
                        executorEp && executorEp.id !== plannerEp.id
                          ? ` → ${resolvePairLabel(executorEp.id) ?? executorEp.model}`
                          : ""
                      }`
                    : null;
                  return (
                    <button
                      key={grp.id}
                      type="button"
                      aria-current={selected || undefined}
                      title={pairSubtitle ? grp.label + " · " + pairSubtitle : grp.label}
                      data-testid={isOrchestrator ? "model-selector-orchestrator-item" : "model-selector-item"}
                      onMouseEnter={() => setHoveredGroupId(grp.id)}
                      onMouseLeave={() => setHoveredGroupId(null)}
                      onClick={() => {
                        onSelectGroup(grp.id);
                        onClose();
                      }}
                      className={`flex h-8.5 w-full items-center gap-2.25 rounded-[var(--zenshi-menu-item-radius)] px-2 text-left text-[12.5px] leading-[18px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                        selected
                          ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                          : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                      }`}
                    >
                      <ModelBrandIcon label={grp.label} className="h-4 w-4" />
                      <span className="flex min-w-0 flex-1 items-baseline gap-2.25">
                        <span className="max-w-[62%] truncate">{grp.label}</span>
                        {pairSubtitle ? (
                          <span className="min-w-0 flex-1 truncate text-[11px] font-normal text-zenshi-muted">
                            {pairSubtitle}
                          </span>
                        ) : null}
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        <span className="font-mono text-[11px] text-zenshi-muted">
                          {isOrchestrator ? "PAIR" : "AUTO"}
                        </span>
                        {selected ? (
                          <Check className="h-3.5 w-3.5 text-zenshi-fg" aria-hidden="true" />
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {visibleProviders.map((provider) => {
              const expanded = !collapsed.has(provider.key);
              return (
                <div
                  key={provider.key}
                  role="group"
                  aria-label={provider.label}
                  data-testid="model-selector-provider-group"
                  data-provider-key={provider.key}
                  className="mt-0.5 first:mt-0"
                >
                  <button
                    type="button"
                    data-testid="model-selector-provider-header"
                    aria-expanded={expanded}
                    title={provider.label}
                    onClick={() => toggleProvider(provider.key)}
                    className="flex h-6 w-full items-center gap-1.5 rounded-[var(--zenshi-menu-item-radius)] px-2 pt-1.75 text-left text-[11px] font-semibold tracking-[0.05em] text-zenshi-muted uppercase outline-none hover:text-zenshi-fg focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--zenshi-focus-ring)]"
                  >
                    <ModelBrandIcon label={provider.label} baseUrl={provider.endpoints[0]?.baseUrl} className="h-3.5 w-3.5" />
                    <span className="min-w-0 truncate">{provider.label}</span>
                    <span className="shrink-0 font-normal tabular-nums">{provider.endpoints.length}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className={`ml-auto h-3 w-3 shrink-0 ${expanded ? "rotate-90" : ""}`}
                    />
                  </button>
                  {expanded && provider.endpoints.map((ep) => {
                    const pinId = `model/${ep.id}`;
                    const selected = activeGroupId === pinId;
                    const pause = pausedEndpoints.get(ep.id);
                    const pauseLabel = pause === "keys"
                      ? isZh ? "密钥已暂停" : "Keys paused"
                      : pause ? isZh ? "已暂停" : "Paused" : null;
                    const ctxTokens = ep.contextWindow ?? inferDesktopModelContextWindow(ep.model, ep.baseUrl);
                    const remSub = ep.billing === "subscription" && typeof ep.quotaUsedPct === "number"
                      ? Math.max(0, 100 - ep.quotaUsedPct)
                      : null;
                    const displayTitle = ep.label?.trim() || ep.model;
                    const showModelSub = displayTitle.toLowerCase() !== ep.model.trim().toLowerCase();
                    return (
                      <button
                        key={ep.id}
                        type="button"
                        data-testid="model-selector-item"
                        data-endpoint-id={ep.id}
                        data-paused={pause}
                        disabled={Boolean(pause)}
                        aria-current={selected || undefined}
                        onMouseEnter={() => setHoveredGroupId(pinId)}
                        onMouseLeave={() => setHoveredGroupId(null)}
                        onClick={() => {
                          onSelectGroup(pinId);
                          onClose();
                        }}
                        title={[provider.label, displayTitle, showModelSub ? ep.model : null, pauseLabel]
                          .filter(Boolean)
                          .join(" · ")}
                        className={`flex h-8.5 w-full items-center gap-2.25 rounded-[var(--zenshi-menu-item-radius)] pr-2 pl-5 text-left text-[12.5px] leading-[18px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--zenshi-focus-ring)] disabled:cursor-default disabled:text-zenshi-muted motion-reduce:transition-none ${
                          selected
                            ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                            : "text-zenshi-fg-secondary enabled:hover:bg-[var(--zenshi-hover)] enabled:hover:text-zenshi-fg"
                        }`}
                      >
                        <ModelBrandIcon model={ep.model} label={ep.label} baseUrl={ep.baseUrl} className="h-4 w-4" />
                        <span className="flex min-w-0 flex-1 items-baseline gap-2.25">
                          <span className={showModelSub ? "max-w-[62%] truncate" : "truncate"}>{displayTitle}</span>
                          {showModelSub && (
                            <span className="min-w-0 flex-1 truncate text-[11px] font-normal text-zenshi-muted">
                              {ep.model}
                            </span>
                          )}
                        </span>
                        <span className="flex shrink-0 items-center gap-1 text-[11px] font-normal tabular-nums">
                          {pauseLabel && <span className="text-zenshi-muted">{pauseLabel}</span>}
                          {remSub !== null ? (
                            <span
                              className={
                                remSub <= 15
                                  ? "text-zenshi-danger"
                                  : remSub <= 35
                                    ? "text-zenshi-warning"
                                    : "text-zenshi-success"
                              }
                            >
                              5h {remSub}%
                            </span>
                          ) : null}
                          <span className="text-zenshi-muted">{formatCtxTag(ctxTokens)}</span>
                          {selected ? (
                            <Check className="h-3.5 w-3.5 text-zenshi-fg" aria-hidden="true" />
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
            {enabledEndpoints.length === 0 ? (
              <div className="px-1.5 py-1.5">
                <p className="text-zenshi-muted">{t("composer.noModelsConfigured")}</p>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenRoutingSettings();
                  }}
                  className="mt-1.5 inline-flex h-6 w-full items-center justify-center rounded-md bg-zenshi-fg px-2 text-xs font-medium text-zenshi-bg transition-opacity duration-150 hover:opacity-90 motion-reduce:transition-none"
                >
                  {t("composer.configureModel")}
                </button>
              </div>
            ) : !visibleProviders.length && !visibleGroups.length ? (
              <p role="status" className="px-2 py-2.5 text-center text-zenshi-muted">
                {isZh ? "无匹配模型" : "No matching models"}
              </p>
            ) : null}
          </div>

          {/* Compact 22px Optical Starfield Reasoning Effort Slider */}
          {enabledEndpoints.length > 0 ? (
            <div
              data-testid="model-selector-effort-section"
              className="mt-1 shrink-0 border-t border-zenshi-border px-1.5 pt-1.5 pb-1"
            >
              <div className="mb-1 flex items-center justify-between gap-2 px-0.5">
                <span className="text-[11px] font-medium text-zenshi-fg-secondary">
                  {t("composer.thinking")}
                </span>
                <span
                  key={activeEffortDisplay}
                  data-testid="model-selector-effort-active-label"
                  className={`zenshi-effort-val-rise inline-flex items-center gap-1 text-[11px] font-semibold ${
                    isEffortLocked || isOff
                      ? "text-zenshi-muted"
                      : "text-zenshi-primary"
                  }`}
                >
                  {isEffortLocked ? (
                    <Lock className="h-3 w-3" aria-hidden="true" />
                  ) : null}
                  <span>{activeEffortDisplay}</span>
                </span>
              </div>

              <div
                ref={sliderTrackRef}
                role="slider"
                tabIndex={isEffortLocked ? -1 : 0}
                aria-label={t("composer.thinking")}
                aria-valuemin={0}
                aria-valuemax={LAST_EFFORT}
                aria-disabled={isEffortLocked}
                aria-valuenow={targetIdx}
                aria-valuetext={activeEffortDisplay}
                data-testid="model-effort-slider-track"
                data-energy={isOff || isEffortLocked ? "none" : energyAttr}
                data-locked={isEffortLocked ? "true" : "false"}
                onKeyDown={(ev) => {
                  if (isEffortLocked || dragPointer.current !== null) return;
                  let index = targetIdx;
                  if (ev.key === "Home") index = 0;
                  else if (ev.key === "End") index = LAST_EFFORT;
                  else if (ev.key === "ArrowRight" || ev.key === "ArrowUp") index = Math.min(LAST_EFFORT, index + 1);
                  else if (ev.key === "ArrowLeft" || ev.key === "ArrowDown") index = Math.max(0, index - 1);
                  else return;
                  ev.preventDefault();
                  ev.stopPropagation();
                  applyEffortChange(EFFORT_STEPS[index]!);
                }}
                onPointerDown={(ev) => {
                  if (isEffortLocked || ev.button !== 0 || dragPointer.current !== null) return;
                  ev.preventDefault();
                  ev.currentTarget.focus({ preventScroll: true });
                  ev.currentTarget.setPointerCapture(ev.pointerId);
                  dragPointer.current = ev.pointerId;
                  setDrag(readPointer(ev.clientX));
                }}
                onPointerMove={(ev) => {
                  if (dragPointer.current === ev.pointerId) setDrag(readPointer(ev.clientX));
                }}
                onPointerUp={(ev) => finishSliderDrag(ev.pointerId, ev.clientX)}
                onPointerCancel={(ev) => finishSliderDrag(ev.pointerId)}
                onLostPointerCapture={(ev) => finishSliderDrag(ev.pointerId)}
                className="zenshi-effort-track"
              >
                {/* Optical Gradient Fill + Sweeping Specular Ribbon */}
                <div
                  data-off={isOff || isEffortLocked ? "true" : "false"}
                  className="zenshi-effort-fill"
                  style={{ width: visualPct === 1 ? "100%" : knobPosCss, borderRadius: visualPct === 1 ? 11 : undefined }}
                >
                  {!isOff && !isEffortLocked && !isClaudeSelected ? (
                    <div className="zenshi-effort-sheen" aria-hidden="true" />
                  ) : null}
                </div>

                {/* 22 Golden-Ratio Drifting Star Particles */}
                {!isOff && !isEffortLocked && !isClaudeSelected ? (
                  <div
                    className="zenshi-effort-stars"
                    style={{
                      width: knobPosCss,
                      opacity: Number((0.55 + 0.45 * visualPct).toFixed(2)),
                    }}
                    aria-hidden="true"
                  >
                    {STAR_PARTICLES.map((sp) => (
                      <span
                        key={sp.id}
                        className="zenshi-effort-star"
                        style={{
                          top: `${sp.yPct}%`,
                          animationDuration: `${sp.durationSec}s`,
                          animationDelay: `${sp.delaySec}s`,
                        }}
                      >
                        <span
                          className="zenshi-effort-star-dot"
                          style={{
                            opacity: sp.brightness,
                            transform: `scale(${sp.brightness})`,
                          }}
                        />
                      </span>
                    ))}
                  </div>
                ) : null}

                {/* Subtle 3px Detent Tick Dots + Accessible Step Click Targets */}
                <div className="absolute inset-0 flex" aria-hidden="false">
                  {EFFORT_STEPS.map((lv, idx) => {
                    const stepPct = idx / (EFFORT_STEPS.length - 1);
                    const tickPos = positionCss(stepPct);
                    const reached = idx <= targetIdx && !isOff && !isEffortLocked;
                    return (
                      <button
                        key={lv}
                        type="button"
                        tabIndex={-1}
                        disabled={isEffortLocked}
                        data-testid={`model-selector-effort-${lv}`}
                        aria-label={effortLabelFor(lv)}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          // Pointer selection uses the measured track, including the last 11px cap.
                          if (!isEffortLocked && ev.detail === 0) applyEffortChange(lv);
                        }}
                        className="h-full flex-1 bg-transparent"
                      >
                        <span
                          aria-hidden="true"
                          data-on={reached ? "true" : "false"}
                          className="zenshi-effort-tick"
                          style={{ left: tickPos }}
                        />
                      </button>
                    );
                  })}
                </div>

                {/* Compact 22x22px Pure White Tactile Knob (or 18x24px Notched Fader Cap) */}
                <div
                  aria-hidden="true"
                  data-fader={isClaudeSelected ? "claude" : "orb"}
                  className="zenshi-effort-knob"
                  style={{ left: knobPosCss }}
                >
                  {isClaudeSelected ? (
                    <span className="zenshi-effort-knob-notch" />
                  ) : null}
                </div>
              </div>

              {/* Protocol-Adaptive Persistent Reasoning Mode Toggle */}
              {onChangePersistentReasoning && !isEffortLocked ? (
                <div
                  title={
                    isZh
                      ? "Responses API 自动注入 background + persistent (24h) + clock；DeepSeek 等模型自动拉满深度推理并完整回传多轮思维链。"
                      : "Responses API injects background + persistent (24h) + clock; DeepSeek and other models run max reasoning with preserved multi-turn traces."
                  }
                  className="mt-1.5 flex items-center justify-between gap-2 px-0.5"
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-zenshi-fg-secondary">
                    <InfinityIcon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        persistentReasoning ? "text-zenshi-primary" : "text-zenshi-muted"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      {isZh ? "持续推理" : "Persistent"}
                    </span>
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={persistentReasoning}
                    aria-label={isZh ? "持续推理模式" : "Persistent reasoning mode"}
                    data-testid="model-selector-persistent-toggle"
                    onClick={(ev) => {
                      const next = !persistentReasoning;
                      onChangePersistentReasoning(next);
                      if (next) {
                        const r = ev.currentTarget.getBoundingClientRect();
                        triggerMaxEffortInhaleWave({
                          clientX: r.left + r.width / 2,
                          clientY: r.top + r.height / 2,
                        });
                      }
                    }}
                    className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full px-0.5 transition-colors duration-150 motion-reduce:transition-none ${
                      persistentReasoning
                        ? "bg-zenshi-primary"
                        : "bg-[var(--zenshi-switch-off-bg)]"
                    }`}
                  >
                    <span
                      className={`inline-block h-3 w-3 rounded-full bg-zenshi-card transition-transform duration-150 motion-reduce:transition-none ${
                        persistentReasoning ? "translate-x-3" : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Footer Actions: View Usage & Manage Models */}
          <div className="mt-1 flex shrink-0 flex-col gap-px border-t border-zenshi-border pt-1">
            {onOpenUsageSettings ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenUsageSettings();
                }}
                className="flex h-7 items-center justify-between rounded-md pl-1.5 pr-2 text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <BarChart3 className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <span className="truncate">{t("composer.viewUsage")}</span>
                </span>
                <ChevronRight className="h-3 w-3 shrink-0 text-zenshi-muted" aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenRoutingSettings();
              }}
              className="flex h-7 items-center justify-between rounded-md pl-1.5 pr-2 text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                <span className="truncate">{t("composer.manageModels")}</span>
              </span>
              <ChevronRight className="h-3 w-3 shrink-0 text-zenshi-muted" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
