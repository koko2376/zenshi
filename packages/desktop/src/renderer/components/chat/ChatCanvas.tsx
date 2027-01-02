import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Copy,
  ExternalLink,
  Eye,
  FileCode2,
  FileDiff,
  FileSpreadsheet,
  FileText,
  GitBranch,
  GitFork,
  Globe,
  Image as ImageIcon,
  Info,
  KeyRound,
  Layers,
  MoreHorizontal,
  Paperclip,
  Pencil,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Terminal,
  Undo2,
  Wrench,
  X,
} from "lucide-react";
import type {
  AppIconId,
  ApprovalDecisionType,
  ArtifactSummary,
  ChatMessageItem,
  ChatTurnSegment,
  ConversationAttachment,
  ConversationWidthPreset,
  PendingQuestionRequest,
  PendingToolApprovalItem,
  QueuedTurnItem,
  ResolvedTheme,
  SessionCompactionStatus,
  SessionDetail,
  ToolCallBlock,
} from "../../../shared/contracts.js";
import { mountArtifactMenu } from "./artifact-menu.js";
import { prepareToolOutput } from "./tool-output.js";
import { TurnErrorNoticeCard } from "./TurnErrorNoticeCard.js";
import { PeerActivity } from "./PeerActivity.js";
import { peerTimeline, type PeerMailbox } from "../../lib/peer-messages.js";
import { copyTextToClipboard } from "../../lib/clipboard.js";
import { parseMarkdownTable, parseTableHeader } from "../../lib/markdown-table.js";
import { formatLocalizedRelativeTime, useI18n } from "../../lib/i18n.js";
import { formatShortcut } from "../../lib/shortcuts.js";
import {
  redactForStreamerMode,
  shouldBlurInlineCode,
  splitLocalBlurSegments,
} from "../../lib/streamer-redact.js";

function renderStreamerBlurText(
  text: string,
  streamerMode: boolean,
  streamerTerms?: readonly string[],
): React.ReactNode {
  if (!streamerMode || !text) return text;
  const segments = splitLocalBlurSegments(text, true, streamerTerms);
  if (segments.length === 1 && segments[0]?.kind === "text") return text;
  return segments.map((seg, idx) =>
    seg.kind === "blur" ? (
      <span key={idx} className="zenshi-streamer-blur" data-testid="streamer-blur-span">
        {seg.value}
      </span>
    ) : (
      <Fragment key={idx}>{seg.value}</Fragment>
    ),
  );
}
import { tokenizeCodeLine } from "../../lib/syntax-highlight.js";
import { InlineAgentEmbed, MermaidDiagramPreview } from "../aux-pane/ArtifactsTab.js";
import { AgentPulseMatrix, ZenshiInkMark } from "../chrome/TitleBar.js";

export interface ChatCanvasProps {
  readonly session: SessionDetail | null;
  readonly compactionStatus?: SessionCompactionStatus | null;
  readonly onDismissCompactionStatus?: () => void;
  readonly peerMailbox?: PeerMailbox;
  readonly onJumpSession?: (sessionId: string) => void;
  readonly userName?: string;
  readonly projectName?: string;
  readonly gitBranch?: string;
  readonly conversationWidth: ConversationWidthPreset;
  readonly resolvedTheme?: ResolvedTheme;
  readonly appIcon?: AppIconId;
  readonly hasLiveEndpoint?: boolean;
  readonly onConfigureEndpoints?: () => void;
  readonly pendingApprovals?: readonly PendingToolApprovalItem[];
  readonly onRespondApproval?: (requestId: string, decision: ApprovalDecisionType) => void;
  readonly pendingQuestions?: readonly PendingQuestionRequest[];
  readonly onRespondQuestion?: (
    requestId: string,
    answers: Readonly<Record<string, readonly string[]>>,
  ) => void;
  readonly savedScrollTop: number;
  readonly scrollToBottomNonce?: number;
  readonly onScrollPositionChange: (sessionId: string, scrollTop: number) => void;
  readonly onForkMessage: (messageId: string) => void;
  readonly onRevertMessage?: (messageId: string) => void;
  readonly onRetryMessage?: (messageId: string) => void;
  readonly onContinueTurn?: () => void;
  readonly onEditMessage?: (messageId: string, newContent: string) => void;
  readonly onOpenArtifact: (artifact: ArtifactSummary) => void;
  readonly onOpenChangesPane?: () => void;
  readonly onOpenAuxTab?: (tab: "subagents" | "swarm") => void;
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onReadWorkspaceFile?: (filePath: string) => Promise<string | null>;
  readonly onCancelQueued: (turnId: string) => void;
  readonly onReorderQueued: (orderedIds: readonly string[]) => void;
  readonly onPromoteQueued?: (turnId: string) => void;
  readonly onQuickPrompt: (prompt: string) => void;
  readonly streamChoreography?: boolean;
  readonly keepWorkCollapsed?: boolean;
  readonly reducedMotion?: boolean;
  readonly mascotActive?: boolean;
  readonly streamerMode?: boolean;
  readonly streamerTerms?: readonly string[];
  readonly streamerBlurOutputs?: boolean;
  readonly reconnectingNotice?: {
    readonly attempt: number;
    readonly maxAttempts: number;
    readonly infinite?: boolean;
    readonly statusCode?: number;
    readonly errorCode?: string;
    readonly reason?: string;
    readonly retryDelayMs?: number;
    readonly receivedAt?: number;
  } | null;
  readonly onQuoteSelection?: (excerpt: string) => void;
  readonly onAskBtwSelection?: (excerpt: string) => void;
}

// Persist manual expand/collapse choices across conversation switches so a collapsed
// failed command never springs back open when revisiting a session.
const toolExpandOverrides = new Map<string, boolean>();
const expandedWorkSummaries = new Set<string>();

function formatReconnectingReason(reason: string | undefined): string | null {
  if (!reason) return null;
  const cleaned = reason
    .trim()
    .replace(/^transient_retry_\d*[:_-]?/i, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ");
  if (!cleaned) return null;
  return cleaned;
}

export const ReconnectingStatusLine = memo(function ReconnectingStatusLine({
  notice,
  reducedMotion = false,
}: {
  readonly notice: {
    readonly attempt: number;
    readonly maxAttempts: number;
    readonly infinite?: boolean;
    readonly statusCode?: number;
    readonly errorCode?: string;
    readonly reason?: string;
    readonly retryDelayMs?: number;
    readonly receivedAt?: number;
  };
  readonly reducedMotion?: boolean;
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const computeRemainingSec = (): number => {
    if (!notice.retryDelayMs || notice.retryDelayMs <= 0) return 0;
    const elapsed = Math.max(0, Date.now() - (notice.receivedAt ?? Date.now()));
    return Math.max(0, Math.ceil((notice.retryDelayMs - elapsed) / 1000));
  };
  const [remainingSec, setRemainingSec] = useState<number>(computeRemainingSec);

  useEffect(() => {
    setRemainingSec(computeRemainingSec());
    if (!notice.retryDelayMs || notice.retryDelayMs <= 0) return;
    const id = window.setInterval(() => {
      setRemainingSec(computeRemainingSec());
    }, 500);
    return () => window.clearInterval(id);
  }, [notice.attempt, notice.retryDelayMs, notice.receivedAt]);

  const isInfinite = notice.infinite === true || notice.maxAttempts <= 0;
  const attemptLabel = isInfinite
    ? isZh
      ? `第 ${notice.attempt} 次 (∞)`
      : `#${notice.attempt} (∞)`
    : isZh
      ? `第 ${notice.attempt}/${notice.maxAttempts} 次`
      : `${notice.attempt}/${notice.maxAttempts}`;
  const cleanedErrorCode = notice.errorCode?.trim().replace(/[\r\n]+/g, " ") || null;
  const cleanedReason = formatReconnectingReason(notice.reason);
  const showReason =
    cleanedReason !== null &&
    cleanedReason.toLowerCase() !== (cleanedErrorCode?.toLowerCase() ?? "") &&
    cleanedReason.toLowerCase() !== (notice.statusCode ? `http ${notice.statusCode}` : "");
  const shortReason = showReason
    ? cleanedReason.length > 60
      ? `${cleanedReason.slice(0, 59)}…`
      : cleanedReason
    : null;
  const detailTokens = [
    notice.statusCode ? `HTTP ${notice.statusCode}` : null,
    cleanedErrorCode,
    shortReason,
  ].filter((v): v is string => Boolean(v));
  const reasonPart = detailTokens.length > 0 ? detailTokens.join(" ") : null;
  const headline = /\bTTFT_TIMEOUT\b/i.test(cleanedErrorCode || cleanedReason || "")
    ? (isZh ? "等待首个响应超时" : "First response timed out")
    : (isZh ? "服务繁忙" : "Service busy");
  const fullTooltip = [
    headline,
    notice.statusCode ? `HTTP ${notice.statusCode}` : null,
    cleanedErrorCode,
    cleanedReason,
    attemptLabel,
  ]
    .filter((v): v is string => Boolean(v))
    .join(" · ");
  const timingPart =
    remainingSec > 0
      ? isZh
        ? `${remainingSec}s 后重试`
        : `retrying in ${remainingSec}s`
      : isZh
        ? "正在重连"
        : "reconnecting";

  return (
    <div
      data-testid="reconnecting-status-banner"
      role="status"
      aria-live="polite"
      title={fullTooltip}
      className="mt-2.5 flex items-center gap-2 text-[13px] leading-5 text-zenshi-muted"
    >
      <RefreshCw
        className={`h-3.5 w-3.5 shrink-0 text-zenshi-muted ${
          reducedMotion ? "" : "animate-spin"
        }`}
        aria-hidden="true"
      />
      <span className="truncate tabular-nums">
        {headline}
        {reasonPart ? ` · ${reasonPart}` : ""}
        {` · ${timingPart}`}
        {` · ${attemptLabel}`}
      </span>
    </div>
  );
});

export const CodeBlockView = memo(function CodeBlockView({
  code,
  language,
  showStreamingCaret = false,
  streamerMode = false,
  streamerTerms,
  streamerBlurOutputs = false,
}: {
  readonly code: string;
  readonly language?: string;
  readonly showStreamingCaret?: boolean;
  readonly streamerMode?: boolean;
  readonly streamerTerms?: readonly string[];
  readonly streamerBlurOutputs?: boolean;
}) {
  const { t, locale } = useI18n();
  const [copied, setCopied] = useState(false);
  const [folded, setFolded] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lines = useMemo(() => code.replace(/\n$/, "").split("\n"), [code]);
  const isPlainListingLang =
    !language?.trim() ||
    /^(?:text|txt|plain|plaintext|log|tree|list|output|stdout)$/i.test(language.trim());
  const blurWholeListingLines = useMemo(() => {
    if (!streamerMode || !isPlainListingLang) return false;
    return lines.some((l) => splitLocalBlurSegments(l, true, streamerTerms).some((s) => s.kind === "blur"));
  }, [streamerMode, isPlainListingLang, lines, streamerTerms]);
  const canFold = lines.length >= 20;
  const visibleLines = folded && canFold ? lines.slice(0, 12) : lines;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = () => {
    void copyTextToClipboard(code).then((ok) => {
      if (!ok) return;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      setCopied(true);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1400);
    });
  };

  return (
    <div
      data-testid="code-block-wrapper"
      className="my-3 overflow-clip rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)]"
    >
      <div
        data-testid="code-block-header"
        className="sticky top-8 z-[21] flex items-center justify-between border-b border-zenshi-border bg-zenshi-card px-3.5 py-1.5 text-[11px] text-zenshi-muted shadow-sm"
      >
        <span className="font-mono">{language?.trim() || "text"}</span>
        <div className="flex items-center gap-1">
          {canFold ? (
            <button
              type="button"
              onClick={() => setFolded((v) => !v)}
              className="inline-flex h-6 items-center gap-1 rounded-md px-2 tabular-nums text-[11px] text-zenshi-muted outline-none transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
            >
              {folded ? (
                <ChevronRight className="h-3 w-3" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3 w-3" aria-hidden="true" />
              )}
              <span>
                {folded
                  ? t("chat.expandLines", { count: lines.length })
                  : t("chat.foldLines", { count: lines.length })}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-zenshi-muted outline-none transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-zenshi-success" aria-hidden="true" />
                <span>{t("chat.copied")}</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" aria-hidden="true" />
                <span>{t("chat.copy")}</span>
              </>
            )}
          </button>
        </div>
      </div>
      <pre
        className={`overflow-x-auto px-3.5 py-3 font-mono text-[12.5px] leading-[1.6] ${
          streamerMode && streamerBlurOutputs ? "zenshi-streamer-blur !block" : ""
        }`}
        data-testid={streamerMode && streamerBlurOutputs ? "streamer-blur-block" : undefined}
      >
        <code>
          {visibleLines.map((line, idx) => {
            const isTailLine = showStreamingCaret && idx === visibleLines.length - 1;
            const blurWholeLine =
              blurWholeListingLines && line.trim().length > 0 && /^[^\r\n]+?\s+-\s+.+$/.test(line);
            const blurSegments =
              streamerMode && !blurWholeLine
                ? splitLocalBlurSegments(line, true, streamerTerms)
                : null;
            const hasBlur =
              blurSegments !== null && blurSegments.some((s) => s.kind === "blur");
            return (
              <div key={idx} className="whitespace-pre">
                {blurWholeLine ? (
                  <span className="zenshi-streamer-blur" data-testid="streamer-blur-span">
                    {line}
                  </span>
                ) : hasBlur && blurSegments
                  ? blurSegments.map((seg, sIdx) =>
                      seg.kind === "blur" ? (
                        <span
                          key={sIdx}
                          className="zenshi-streamer-blur"
                          data-testid="streamer-blur-span"
                        >
                          {seg.value}
                        </span>
                      ) : (
                        <Fragment key={sIdx}>
                          {tokenizeCodeLine(seg.value).map((tok, tIdx) => (
                            <span key={tIdx} style={{ color: tok.colorVar }}>
                              {tok.text}
                            </span>
                          ))}
                        </Fragment>
                      ),
                    )
                  : tokenizeCodeLine(line).map((tok, tIdx) => (
                      <span key={tIdx} style={{ color: tok.colorVar }}>
                        {tok.text}
                      </span>
                    ))}
                {isTailLine ? (
                  <span
                    aria-hidden="true"
                    data-testid="zenshi-streaming-caret"
                    className="zenshi-stream-caret"
                  />
                ) : line.length === 0 ? (
                  "\n"
                ) : null}
              </div>
            );
          })}
        </code>
      </pre>
    </div>
  );
});

// ---------------------------------------------------------------------------
// Safe Inline & Rich GFM Block Markdown Renderer (Tables, Alerts, File Chips, Embeds)
// ---------------------------------------------------------------------------

export function parseWorkspaceLinkTarget(
  rawHref: string,
): { readonly filePath: string; readonly line?: number } | null {
  const trimmed = rawHref.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed)) {
    return null;
  }

  let working = trimmed;
  if (/^file:\/\//i.test(working)) {
    working = working.replace(/^file:\/\/\/?/i, "");
    if (!/^[A-Za-z]:[\\/]/.test(working) && !working.startsWith("/")) {
      working = `/${working}`;
    }
    try {
      working = decodeURIComponent(working);
    } catch {
      // Keep raw decoded path
    }
  }

  let line: number | undefined;
  const hashMatch = /^(.+?)#L(\d+)(?:-L?\d+)?$/i.exec(working);
  if (hashMatch && hashMatch[1]) {
    working = hashMatch[1];
    line = Number.parseInt(hashMatch[2]!, 10);
  } else {
    const colonMatch = /^(.+?):(\d+)(?::\d+)?$/.exec(working);
    if (colonMatch && colonMatch[1] && !/^[A-Za-z]$/.test(colonMatch[1])) {
      working = colonMatch[1];
      line = Number.parseInt(colonMatch[2]!, 10);
    }
  }

  const cleanPath = working.trim();
  if (!cleanPath) return null;
  return {
    filePath: cleanPath,
    ...(line !== undefined && Number.isFinite(line) && line > 0 ? { line } : {}),
  };
}

const INLINE_CODE_FILE_REF_RE =
  /^([A-Za-z0-9_./\\-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|css|html|py|rs|go|java|kt|c|cpp|h|hpp|yml|yaml|toml|sh|ps1|ipynb))(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)?$/i;

const INLINE_IMAGE_EXT_RE = /\.(?:png|apng|webp|gif|jpe?g|bmp|svg|avif|ico)(?:$|[?#])/i;
const INLINE_VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|ogv)(?:$|[?#])/i;

export interface ResolvedInlineMediaTarget {
  readonly mediaKind: "image" | "video";
  readonly url: string;
  readonly filePath?: string;
}

export function resolveInlineMediaTarget(
  rawSrc: string,
  sessionCwd?: string,
): ResolvedInlineMediaTarget | null {
  const withoutTitle = rawSrc
    .trim()
    .replace(/\s+(?:"[^"]*"|'[^']*')$/, "")
    .trim();
  const trimmed = withoutTitle.replace(/^<|>$/g, "").trim();
  if (!trimmed) return null;

  if (/^data:image\//i.test(trimmed)) {
    return { mediaKind: "image", url: trimmed };
  }
  if (/^https?:\/\//i.test(trimmed)) {
    if (INLINE_VIDEO_EXT_RE.test(trimmed)) {
      return { mediaKind: "video", url: trimmed };
    }
    return { mediaKind: "image", url: trimmed };
  }
  if (/^zenshi-media:\/\//i.test(trimmed)) {
    const isVid = INLINE_VIDEO_EXT_RE.test(trimmed);
    return { mediaKind: isVid ? "video" : "image", url: trimmed };
  }

  let normalized = trimmed.split(/[?#]/)[0] ?? "";
  if (/^file:\/\//i.test(normalized)) {
    normalized = normalized.replace(/^file:\/\/\/?/i, "");
    if (!/^[A-Za-z]:[\\/]/.test(normalized) && !normalized.startsWith("/")) {
      normalized = `/${normalized}`;
    }
  }
  try {
    normalized = decodeURIComponent(normalized);
  } catch {
    // Keep raw path when already unencoded
  }

  const mediaKind: "image" | "video" | null = INLINE_VIDEO_EXT_RE.test(normalized)
    ? "video"
    : INLINE_IMAGE_EXT_RE.test(normalized)
      ? "image"
      : null;
  if (!mediaKind) return null;

  let absPath = normalized;
  const isAbs = /^[A-Za-z]:[\\/]/.test(absPath) || absPath.startsWith("/");
  if (!isAbs) {
    const base = sessionCwd?.trim();
    if (!base || base === ".") return null;
    const useWinSep = base.includes("\\");
    const sep = useWinSep ? "\\" : "/";
    const baseParts = base.replace(/[\\/]+$/, "").split(/[\\/]+/);
    const relParts = absPath.replace(/^[./\\]+/, (m) => (m.startsWith("..") ? m : "")).split(/[\\/]+/);
    const minDepth = /^[A-Za-z]:$/.test(baseParts[0] ?? "") ? 1 : base.startsWith("/") ? 1 : 0;
    const resolvedParts = [...baseParts];
    for (const part of relParts) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (resolvedParts.length > minDepth) {
          resolvedParts.pop();
        }
      } else {
        resolvedParts.push(part);
      }
    }
    absPath = resolvedParts.join(sep);
  } else if (/^[A-Za-z]:\\/.test(absPath)) {
    absPath = absPath.replace(/\//g, "\\");
  }

  return {
    mediaKind,
    url: `zenshi-media://local/file?path=${encodeURIComponent(absPath)}`,
    filePath: absPath,
  };
}

interface InlineLinkHandlers {
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly sessionCwd?: string;
  readonly streamerMode?: boolean;
  readonly streamerTerms?: readonly string[];
}

function renderInlineMarkdown(
  text: string,
  handlers?: InlineLinkHandlers,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern =
    /(<br\s*\/?>|`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|!\[([^\]]*)\]\(([^)\r\n]+)\)|\[([^\]]+)\]\(([^)\r\n]+)\))/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  if (handlers?.streamerMode) {
    const terms = handlers.streamerTerms;
    const pushText = (raw: string) => {
      nodes.push(<Fragment key={key++}>{renderStreamerBlurText(raw, true, terms)}</Fragment>);
    };
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > lastIndex) {
        pushText(text.slice(lastIndex, match.index));
      }
      const token = match[0];
      if (/^<br\s*\/?>$/i.test(token)) {
        nodes.push(<br key={key++} />);
      } else if (token.startsWith("`") && token.endsWith("`")) {
        const inner = token.slice(1, -1);
        const blurWhole = shouldBlurInlineCode(inner, terms);
        nodes.push(
          <code key={key++} className="zenshi-inline-code">
            {blurWhole ? (
              <span className="zenshi-streamer-blur" data-testid="streamer-blur-span">
                {inner}
              </span>
            ) : (
              renderStreamerBlurText(inner, true, terms)
            )}
          </code>,
        );
      } else if (token.startsWith("**") && token.endsWith("**")) {
        nodes.push(
          <strong key={key++} className="font-semibold text-zenshi-fg">
            {renderStreamerBlurText(token.slice(2, -2), true, terms)}
          </strong>,
        );
      } else if (token.startsWith("*") && token.endsWith("*")) {
        nodes.push(
          <em key={key++} className="italic">
            {renderStreamerBlurText(token.slice(1, -1), true, terms)}
          </em>,
        );
      } else if (match[2] !== undefined && match[3]) {
        const alt = match[2];
        const src = match[3];
        const media = resolveInlineMediaTarget(src, handlers.sessionCwd);
        if (media && media.mediaKind === "image") {
          nodes.push(
            <img
              key={key++}
              src={media.url}
              alt={alt}
              loading="lazy"
              className="zenshi-streamer-blur my-2 max-h-80 max-w-full rounded-md border border-zenshi-border object-contain"
            />,
          );
        } else if (media && media.mediaKind === "video") {
          nodes.push(
            <video
              key={key++}
              src={media.url}
              controls
              playsInline
              preload="metadata"
              className="zenshi-streamer-blur my-2 block max-h-[420px] w-full rounded-md border border-zenshi-border bg-zenshi-bg object-contain"
            />,
          );
        } else {
          pushText(alt || src);
        }
      } else {
        const label = match[4] ?? token;
        const href = match[5] ?? "#";
        nodes.push(
          <a
            key={key++}
            href={href}
            className="zenshi-file-link"
            onClick={(e) => {
              e.preventDefault();
              handlers.onOpenExternalUrl?.(href);
            }}
          >
            {renderStreamerBlurText(label, true, terms)}
          </a>,
        );
      }
      lastIndex = match.index + token.length;
    }
    if (lastIndex < text.length) {
      pushText(text.slice(lastIndex));
    }
    return nodes;
  }

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(<Fragment key={key++}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const token = match[0];
    if (/^<br\s*\/?>$/i.test(token)) {
      nodes.push(<br key={key++} />);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      const inner = token.slice(1, -1);
      const codeRef = INLINE_CODE_FILE_REF_RE.exec(inner.trim());
      if (
        codeRef &&
        handlers?.onOpenWorkspaceFile &&
        (inner.includes("/") || inner.includes("\\") || codeRef[2] || codeRef[3])
      ) {
        const refPath = codeRef[1]!;
        const refLine = codeRef[2]
          ? Number.parseInt(codeRef[2], 10)
          : codeRef[3]
            ? Number.parseInt(codeRef[3], 10)
            : undefined;
        nodes.push(
          <button
            key={key++}
            type="button"
            onClick={() => handlers.onOpenWorkspaceFile?.(refPath, refLine)}
            title={inner}
            className="zenshi-file-link"
          >
            {inner}
          </button>,
        );
      } else {
        nodes.push(
          <code key={key++} className="zenshi-inline-code">
            {inner}
          </code>,
        );
      }
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={key++} className="font-semibold text-zenshi-fg">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (match[2] !== undefined && match[3]) {
      const alt = match[2];
      const src = match[3];
      const media = resolveInlineMediaTarget(src, handlers?.sessionCwd);
      if (media && media.mediaKind === "image") {
        nodes.push(
          <img
            key={key++}
            src={media.url}
            alt={alt}
            loading="lazy"
            className="my-2 block max-h-[420px] max-w-full rounded-md border border-zenshi-border object-contain"
          />,
        );
      } else if (media && media.mediaKind === "video") {
        nodes.push(
          <video
            key={key++}
            src={media.url}
            controls
            playsInline
            preload="metadata"
            className="my-2 block max-h-[420px] w-full rounded-md border border-zenshi-border bg-zenshi-bg object-contain"
          />,
        );
      } else {
        nodes.push(
          <button
            key={key++}
            type="button"
            onClick={() => handlers?.onOpenWorkspaceFile?.(src)}
            title={src}
            className="zenshi-file-link"
          >
            {alt || src}
          </button>,
        );
      }
    } else if (match[4] && match[5]) {
      const label = match[4];
      const href = match[5];
      const isHttp = /^https?:\/\//i.test(href);
      const wsTarget = !isHttp ? parseWorkspaceLinkTarget(href) : null;
      nodes.push(
        wsTarget ? (
          <button
            key={key++}
            type="button"
            onClick={() => handlers?.onOpenWorkspaceFile?.(wsTarget.filePath, wsTarget.line)}
            title={href}
            className="zenshi-file-link"
          >
            {label}
          </button>
        ) : (
          <a
            key={key++}
            href={href}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              if (isHttp && handlers?.onOpenExternalUrl) {
                e.preventDefault();
                handlers.onOpenExternalUrl(href);
              }
            }}
            className="zenshi-file-link"
          >
            {label}
          </a>
        ),
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={key++}>{text.slice(lastIndex)}</Fragment>);
  }
  return nodes;
}

export type AlertKind = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

export type MarkdownBlock =
  | { readonly kind: "code"; readonly language: string; readonly code: string }
  | { readonly kind: "mermaid"; readonly title?: string; readonly code: string }
  | { readonly kind: "media"; readonly alt: string; readonly src: string }
  | {
      readonly kind: "embed";
      readonly title?: string;
      readonly html: string;
      readonly srcPath?: string;
    }
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "alert"; readonly alertKind: AlertKind; readonly text: string }
  | {
      readonly kind: "table";
      readonly headers: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly string[] }
  | { readonly kind: "quote"; readonly text: string }
  | { readonly kind: "hr" }
  | { readonly kind: "paragraph"; readonly text: string };

export function parseMarkdownBlocks(markdown: string): readonly MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = markdown.split(/\r?\n/);
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Inline `<agent-embed ...>` or `<zenshi-artifact ...>` block
    if (trimmed.startsWith("<agent-embed") || trimmed.startsWith("<zenshi-artifact")) {
      const isArtifactTag = trimmed.startsWith("<zenshi-artifact");
      const closeTag = isArtifactTag ? "</zenshi-artifact>" : "</agent-embed>";
      const titleMatch = /title="([^"]+)"/i.exec(trimmed);
      const srcMatch = /src="([^"]+)"/i.exec(trimmed);
      const typeMatch = /type="([^"]+)"/i.exec(trimmed);
      const selfClosing = trimmed.endsWith("/>");
      const htmlLines: string[] = [];

      if (selfClosing) {
        i += 1;
      } else if (trimmed.includes(closeTag)) {
        const inner = trimmed
          .replace(/^<(?:agent-embed|zenshi-artifact)[^>]*>/i, "")
          .replace(new RegExp(`${closeTag}$`, "i"), "");
        if (inner.trim()) htmlLines.push(inner);
        i += 1;
      } else {
        i += 1;
        while (
          i < lines.length &&
          !(lines[i] ?? "").trim().toLowerCase().startsWith(closeTag)
        ) {
          htmlLines.push(lines[i] ?? "");
          i += 1;
        }
        if (i < lines.length) i += 1;
      }

      const bodyText = htmlLines.join("\n");
      const parsedSrc = srcMatch?.[1] ? parseWorkspaceLinkTarget(srcMatch[1]) : null;
      const artKind = (typeMatch?.[1] ?? "html").toLowerCase();

      if (artKind === "mermaid" && bodyText.trim()) {
        blocks.push({
          kind: "mermaid",
          ...(titleMatch?.[1] ? { title: titleMatch[1] } : {}),
          code: bodyText,
        });
      } else if (bodyText.trim().length > 0 || parsedSrc?.filePath) {
        blocks.push({
          kind: "embed",
          ...(titleMatch?.[1] ? { title: titleMatch[1] } : {}),
          html: bodyText,
          ...(parsedSrc?.filePath ? { srcPath: parsedSrc.filePath } : {}),
        });
      }
      continue;
    }

    // Fenced code block (`html-widget` / `zenshi-widget` -> inline widget; `mermaid` -> diagram)
    const fenceMatch = /^```([a-zA-Z0-9_+-]*)/.exec(trimmed);
    if (fenceMatch) {
      const language = fenceMatch[1] ?? "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      const body = codeLines.join("\n");
      if (language === "html-widget" || language === "zenshi-widget") {
        blocks.push({ kind: "embed", html: body });
      } else if (language.toLowerCase() === "mermaid") {
        blocks.push({ kind: "mermaid", code: body });
      } else {
        blocks.push({ kind: "code", language, code: body });
      }
      continue;
    }

    // Horizontal Rule (`---`, `***`, `___`)
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }

    // Standalone Markdown image (`![alt](src)`) or standalone local video link (`[label](path.mp4)`)
    const standaloneImgMatch = /^!\[([^\]]*)\]\(([^)\r\n]+)\)$/.exec(trimmed);
    if (standaloneImgMatch && standaloneImgMatch[2]) {
      blocks.push({
        kind: "media",
        alt: standaloneImgMatch[1] ?? "",
        src: standaloneImgMatch[2].trim(),
      });
      i += 1;
      continue;
    }
    const standaloneVideoLinkMatch =
      /^(?:\*\*)?\[([^\]]+)\]\(([^)\r\n]+\.(?:mp4|webm|mov|m4v|ogv)(?:[?#][^)\r\n>]*)?>?)\)(?:\*\*)?$/i.exec(
        trimmed,
      );
    if (standaloneVideoLinkMatch && standaloneVideoLinkMatch[2]) {
      blocks.push({
        kind: "media",
        alt: standaloneVideoLinkMatch[1] ?? "",
        src: standaloneVideoLinkMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        kind: "heading",
        level: headingMatch[1]!.length,
        text: headingMatch[2]!,
      });
      i += 1;
      continue;
    }

    // GFM Table (`| A | B |` followed by `| --- | --- |`)
    const table = parseMarkdownTable(lines, i);
    if (table) {
      blocks.push({ kind: "table", headers: table.headers, rows: table.rows });
      i = table.next;
      continue;
    }

    // GitHub Alert (`> [!NOTE] ...`) or standard Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      const firstQuote = quoteLines[0] ?? "";
      const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(firstQuote);
      if (alertMatch) {
        const alertKind = alertMatch[1]!.toUpperCase() as AlertKind;
        const restFirst = alertMatch[2]?.trim() ?? "";
        const bodyLines = restFirst
          ? [restFirst, ...quoteLines.slice(1)]
          : quoteLines.slice(1);
        blocks.push({
          kind: "alert",
          alertKind,
          text: bodyLines.filter((l) => l.length > 0).join(" "),
        });
      } else {
        blocks.push({ kind: "quote", text: quoteLines.join(" ") });
      }
      continue;
    }

    // Unordered or ordered list
    const unorderedMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    const orderedMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (unorderedMatch || orderedMatch) {
      const ordered = Boolean(orderedMatch);
      const items: string[] = [];
      while (i < lines.length) {
        const cur = (lines[i] ?? "").trim();
        const m = ordered ? /^\d+\.\s+(.+)$/.exec(cur) : /^[-*]\s+(.+)$/.exec(cur);
        if (!m) break;
        items.push(m[1]!);
        i += 1;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = (lines[i] ?? "").trim();
      if (
        !cur ||
        cur.startsWith("```") ||
        cur.startsWith("<agent-embed") ||
        cur.startsWith("<zenshi-artifact") ||
        /^!\[[^\]]*\]\([^)\r\n]+\)$/.test(cur) ||
        /^(?:\*\*)?\[[^\]]+\]\([^)\r\n]+\.(?:mp4|webm|mov|m4v|ogv)(?:[?#][^)\r\n]*)?\)(?:\*\*)?$/i.test(
          cur,
        ) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(cur) ||
        /^#{1,4}\s+/.test(cur) ||
        cur.startsWith(">") ||
        /^[-*]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        parseTableHeader(cur, lines[i + 1])
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    blocks.push({ kind: "paragraph", text: paraLines.join(" ") });
  }

  return blocks;
}

function LazySrcAgentEmbed({
  embedId,
  title,
  initialHtml,
  srcPath,
  resolvedTheme,
  onReadWorkspaceFile,
  onOpenArtifact,
}: {
  readonly embedId: string;
  readonly title?: string;
  readonly initialHtml: string;
  readonly srcPath?: string;
  readonly resolvedTheme: ResolvedTheme;
  readonly onReadWorkspaceFile?: (filePath: string) => Promise<string | null>;
  readonly onOpenArtifact: (artifact: ArtifactSummary) => void;
}) {
  const [loadedHtml, setLoadedHtml] = useState<string>(initialHtml);

  useEffect(() => {
    if (initialHtml.trim().length > 0 || !srcPath || !onReadWorkspaceFile) {
      setLoadedHtml(initialHtml);
      return;
    }
    let cancelled = false;
    void onReadWorkspaceFile(srcPath)
      .then((res) => {
        if (!cancelled && res) {
          setLoadedHtml(res);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [initialHtml, srcPath, onReadWorkspaceFile]);

  const effectiveHtml = loadedHtml.trim()
    ? loadedHtml
    : `<div class="p-3 text-xs text-muted font-mono">${srcPath ?? "Loading widget…"}</div>`;

  return (
    <InlineAgentEmbed
      embedId={embedId}
      {...(title ? { title } : srcPath ? { title: srcPath.split(/[\\/]/).pop() ?? srcPath } : {})}
      htmlContent={effectiveHtml}
      resolvedTheme={resolvedTheme}
      onExpandToAux={() =>
        onOpenArtifact({
          id: `art-${embedId}`,
          title: title ?? srcPath?.split(/[\\/]/).pop() ?? "Interactive Widget",
          kind: "html",
          ...(srcPath ? { path: srcPath } : {}),
          content: effectiveHtml,
          updatedAt: Date.now(),
        })
      }
    />
  );
}

export function healStreamingMarkdown(markdown: string, isStreaming: boolean): string {
  if (!isStreaming || !markdown) return markdown;
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  for (const raw of lines) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
    }
  }
  if (inFence) {
    return `${markdown}\n\`\`\``;
  }

  if (lines.length >= 2) {
    const tail = (lines[lines.length - 1] ?? "").trim();
    const prev = (lines[lines.length - 2] ?? "").trim();
    if (
      prev.includes("|") &&
      tail.startsWith("|") &&
      /^[\s|:-]+$/.test(tail) &&
      !parseTableHeader(prev, tail)
    ) {
      lines.pop();
    }
  }

  if (lines.length > 0) {
    let last = lines[lines.length - 1] ?? "";
    const backticks = (last.match(/`/g) ?? []).length;
    if (backticks % 2 === 1 && !last.trim().startsWith("```")) {
      last = `${last}\``;
    } else {
      const boldMarkers = (last.match(/\*\*/g) ?? []).length;
      if (boldMarkers % 2 === 1) {
        last = `${last}**`;
      }
    }
    lines[lines.length - 1] = last;
  }
  return lines.join("\n");
}

const MarkdownBody = memo(function MarkdownBody({
  content,
  messageId,
  resolvedTheme,
  sessionCwd,
  showStreamingCaret = false,
  streamerMode = false,
  streamerTerms,
  streamerBlurOutputs = false,
  onOpenArtifact,
  onOpenWorkspaceFile,
  onOpenExternalUrl,
  onReadWorkspaceFile,
  onInspectAttachment,
}: {
  readonly content: string;
  readonly messageId: string;
  readonly resolvedTheme: ResolvedTheme;
  readonly sessionCwd?: string;
  readonly showStreamingCaret?: boolean;
  readonly streamerMode?: boolean;
  readonly streamerTerms?: readonly string[];
  readonly streamerBlurOutputs?: boolean;
  readonly onOpenArtifact: (artifact: ArtifactSummary) => void;
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onReadWorkspaceFile?: (filePath: string) => Promise<string | null>;
  readonly onInspectAttachment?: (att: ConversationAttachment) => void;
}) {
  const healed = useMemo(
    () => healStreamingMarkdown(content, showStreamingCaret),
    [content, showStreamingCaret],
  );
  const blocks = useMemo(() => parseMarkdownBlocks(healed), [healed]);
  const linkHandlers = useMemo<InlineLinkHandlers>(
    () => ({
      ...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {}),
      ...(onOpenExternalUrl ? { onOpenExternalUrl } : {}),
      ...(sessionCwd ? { sessionCwd } : {}),
      ...(streamerMode ? { streamerMode: true } : {}),
      ...(streamerMode && streamerTerms ? { streamerTerms } : {}),
    }),
    [onOpenWorkspaceFile, onOpenExternalUrl, sessionCwd, streamerMode, streamerTerms],
  );
  const inlineCaret = (isLast: boolean) =>
    showStreamingCaret && isLast ? (
      <span
        aria-hidden="true"
        data-testid="zenshi-streaming-caret"
        className="zenshi-stream-caret"
      />
    ) : null;

  return (
    <div className="zenshi-prose space-y-3 text-sm leading-[1.68] text-zenshi-fg">
      {blocks.map((block, idx) => {
        const isLastBlock = idx === blocks.length - 1;
        switch (block.kind) {
          case "hr":
            return <hr key={idx} className="my-4 border-0 border-t border-zenshi-border" />;
          case "code":
            return (
              <CodeBlockView
                key={idx}
                code={block.code}
                language={block.language}
                showStreamingCaret={showStreamingCaret && isLastBlock}
                streamerMode={streamerMode}
                streamerBlurOutputs={streamerBlurOutputs}
                {...(streamerTerms ? { streamerTerms } : {})}
              />
            );
          case "mermaid":
            return <MermaidDiagramPreview key={idx} source={block.code} compact={true} />;
          case "media": {
            const media = resolveInlineMediaTarget(block.src, sessionCwd);
            if (!media) {
              const fallbackTarget = parseWorkspaceLinkTarget(block.src);
              return (
                <p key={idx} className="m-0">
                  {fallbackTarget && onOpenWorkspaceFile ? (
                    <button
                      type="button"
                      onClick={() => onOpenWorkspaceFile(fallbackTarget.filePath, fallbackTarget.line)}
                      className="zenshi-file-link"
                    >
                      {block.alt || block.src}
                    </button>
                  ) : (
                    <span>{block.alt || block.src}</span>
                  )}
                </p>
              );
            }
            const fileName =
              media.filePath?.split(/[\\/]/).pop() || block.alt || block.src;
            if (media.mediaKind === "video") {
              return (
                <figure
                  key={idx}
                  data-testid="chat-inline-video"
                  className="my-2 overflow-hidden rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)]"
                >
                  <video
                    src={media.url}
                    controls
                    playsInline
                    preload="metadata"
                    className={`block max-h-[460px] w-full bg-zenshi-bg object-contain ${
                      streamerMode ? "zenshi-streamer-blur" : ""
                    }`}
                  />
                  <figcaption className="flex items-center justify-between gap-2 border-t border-zenshi-border px-3 py-1.5 text-[11px] text-zenshi-muted">
                    <span className="min-w-0 truncate">{block.alt || fileName}</span>
                    {media.filePath && onOpenWorkspaceFile ? (
                      <button
                        type="button"
                        onClick={() => onOpenWorkspaceFile(media.filePath!)}
                        className="shrink-0 text-zenshi-fg-secondary transition-colors hover:text-zenshi-fg"
                      >
                        {fileName}
                      </button>
                    ) : null}
                  </figcaption>
                </figure>
              );
            }
            return (
              <figure
                key={idx}
                data-testid="chat-inline-image"
                className="my-2 overflow-hidden rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)]"
              >
                <div className="flex justify-center p-2">
                  <img
                    src={media.url}
                    alt={block.alt || fileName}
                    loading="lazy"
                    onClick={() => {
                      if (!onInspectAttachment) return;
                      onInspectAttachment({
                        id: `${messageId}-img-${idx}`,
                        kind: "image",
                        name: block.alt || fileName,
                        ...(media.filePath ? { path: media.filePath } : {}),
                        previewDataUrl: media.url,
                      });
                    }}
                    className={`max-h-[480px] max-w-full cursor-zoom-in rounded-md object-contain ${
                      streamerMode ? "zenshi-streamer-blur" : ""
                    }`}
                  />
                </div>
                {block.alt || (media.filePath && onOpenWorkspaceFile) ? (
                  <figcaption className="flex items-center justify-between gap-2 border-t border-zenshi-border px-3 py-1.5 text-[11px] text-zenshi-muted">
                    <span className="min-w-0 truncate">{block.alt || fileName}</span>
                    {media.filePath && onOpenWorkspaceFile ? (
                      <button
                        type="button"
                        onClick={() => onOpenWorkspaceFile(media.filePath!)}
                        className="shrink-0 text-zenshi-fg-secondary transition-colors hover:text-zenshi-fg"
                      >
                        {fileName}
                      </button>
                    ) : null}
                  </figcaption>
                ) : null}
              </figure>
            );
          }
          case "embed": {
            const embedId = `${messageId}-embed-${idx}`;
            return (
              <LazySrcAgentEmbed
                key={idx}
                embedId={embedId}
                {...(block.title ? { title: block.title } : {})}
                initialHtml={block.html}
                {...(block.srcPath ? { srcPath: block.srcPath } : {})}
                resolvedTheme={resolvedTheme}
                {...(onReadWorkspaceFile ? { onReadWorkspaceFile } : {})}
                onOpenArtifact={onOpenArtifact}
              />
            );
          }
          case "heading":
            if (block.level === 1) {
              return (
                <h1 key={idx} className="mt-6 mb-2 font-display text-[19px] font-semibold leading-snug text-zenshi-fg">
                  {renderInlineMarkdown(block.text, linkHandlers)}
                  {inlineCaret(isLastBlock)}
                </h1>
              );
            }
            if (block.level === 2) {
              return (
                <h2 key={idx} className="mt-5 mb-1.5 font-display text-[16px] font-semibold leading-snug text-zenshi-fg">
                  {renderInlineMarkdown(block.text, linkHandlers)}
                  {inlineCaret(isLastBlock)}
                </h2>
              );
            }
            if (block.level === 3) {
              return (
                <h3 key={idx} className="mt-4 mb-1 font-display text-[14.5px] font-semibold leading-snug text-zenshi-fg">
                  {renderInlineMarkdown(block.text, linkHandlers)}
                  {inlineCaret(isLastBlock)}
                </h3>
              );
            }
            return (
              <h4 key={idx} className="mt-3 mb-1 font-display text-[14px] font-medium leading-snug text-zenshi-fg">
                {renderInlineMarkdown(block.text, linkHandlers)}
                {inlineCaret(isLastBlock)}
              </h4>
            );
          case "alert": {
            const isWarn = block.alertKind === "WARNING" || block.alertKind === "CAUTION";
            const isDanger = block.alertKind === "CAUTION";
            const isTip = block.alertKind === "TIP";
            const isImportant = block.alertKind === "IMPORTANT";
            const AlertIcon = isDanger ? ShieldAlert : isWarn ? AlertTriangle : Info;
            const iconColorClass = isDanger
              ? "text-zenshi-danger"
              : isWarn
                ? "text-zenshi-warning"
                : isTip
                  ? "text-zenshi-success"
                  : isImportant
                    ? "text-zenshi-primary"
                    : "text-zenshi-muted";
            return (
              <div
                key={idx}
                className="flex items-start gap-2 rounded-xl border border-zenshi-border-strong bg-zenshi-card px-3.5 py-2.5 text-xs text-zenshi-fg"
                style={{ boxShadow: "var(--zenshi-shadow-sm)" }}
              >
                <AlertIcon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${iconColorClass}`} aria-hidden="true" />
                <div className="min-w-0 flex-1 text-zenshi-fg-secondary">
                  {renderInlineMarkdown(block.text, linkHandlers)}
                </div>
              </div>
            );
          }
          case "table":
            return (
              <div
                key={idx}
                className="my-3 overflow-x-auto rounded-xl border border-zenshi-border bg-zenshi-card"
              >
                <table className="w-full border-collapse text-left text-[13px] leading-relaxed">
                  <thead>
                    <tr className="border-b border-zenshi-border bg-[var(--zenshi-fill-subtle)]">
                      {block.headers.map((header, hIdx) => (
                        <th key={hIdx} className="px-3.5 py-2 align-top text-xs font-medium text-zenshi-fg">
                          {renderInlineMarkdown(header, linkHandlers)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zenshi-border tabular-nums">
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="transition-colors duration-100 hover:bg-[var(--zenshi-fill-subtle)] motion-reduce:transition-none">
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-3.5 py-2.5 align-top text-zenshi-fg">
                            {renderInlineMarkdown(cell, linkHandlers)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "quote":
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-zenshi-border-strong pl-3.5 text-[13.5px] text-zenshi-muted"
              >
                {renderInlineMarkdown(block.text, linkHandlers)}
                {inlineCaret(isLastBlock)}
              </blockquote>
            );
          case "list":
            return block.ordered ? (
              <ol key={idx} className="list-decimal space-y-1.5 pl-5">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>
                    {renderInlineMarkdown(item, linkHandlers)}
                    {inlineCaret(isLastBlock && itemIdx === block.items.length - 1)}
                  </li>
                ))}
              </ol>
            ) : (
              <ul key={idx} className="list-disc space-y-1.5 pl-5">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>
                    {renderInlineMarkdown(item, linkHandlers)}
                    {inlineCaret(isLastBlock && itemIdx === block.items.length - 1)}
                  </li>
                ))}
              </ul>
            );
          case "paragraph":
            return (
              <p key={idx}>
                {renderInlineMarkdown(block.text, linkHandlers)}
                {inlineCaret(isLastBlock)}
              </p>
            );
        }
      })}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Inline Diff Hunk Viewer
// ---------------------------------------------------------------------------

interface ParsedDiffRow {
  readonly kind: "hunk" | "add" | "del" | "context";
  readonly oldLine: string;
  readonly newLine: string;
  readonly text: string;
}

export function parseUnifiedDiffRows(diffText: string): readonly ParsedDiffRow[] {
  const rows: ParsedDiffRow[] = [];
  let oldNum = 1;
  let newNum = 1;

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith("@@")) {
      const match = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rawLine);
      if (match) {
        oldNum = Number.parseInt(match[1]!, 10);
        newNum = Number.parseInt(match[2]!, 10);
      }
      rows.push({ kind: "hunk", oldLine: "", newLine: "", text: rawLine });
    } else if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      rows.push({ kind: "add", oldLine: "", newLine: String(newNum++), text: rawLine });
    } else if (rawLine.startsWith("-") && !rawLine.startsWith("---")) {
      rows.push({ kind: "del", oldLine: String(oldNum++), newLine: "", text: rawLine });
    } else if (!rawLine.startsWith("---") && !rawLine.startsWith("+++")) {
      rows.push({
        kind: "context",
        oldLine: String(oldNum++),
        newLine: String(newNum++),
        text: rawLine,
      });
    }
  }
  return rows;
}

export function InlineDiffView({
  diff,
  borderless = false,
}: {
  readonly diff: string;
  readonly borderless?: boolean;
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const rows = useMemo(() => parseUnifiedDiffRows(diff), [diff]);
  const [expandedFolds, setExpandedFolds] = useState<Readonly<Record<number, boolean>>>({});

  const displayChunks = useMemo(() => {
    const out: Array<
      | { readonly type: "row"; readonly row: ParsedDiffRow; readonly index: number }
      | {
          readonly type: "fold";
          readonly foldId: number;
          readonly rows: readonly ParsedDiffRow[];
          readonly startIndex: number;
        }
    > = [];

    let i = 0;
    while (i < rows.length) {
      if (rows[i]?.kind !== "context") {
        out.push({ type: "row", row: rows[i]!, index: i });
        i += 1;
        continue;
      }
      let end = i;
      while (end < rows.length && rows[end]?.kind === "context") {
        end += 1;
      }
      const runLen = end - i;
      if (runLen > 8) {
        for (let k = i; k < i + 3; k += 1) {
          out.push({ type: "row", row: rows[k]!, index: k });
        }
        out.push({
          type: "fold",
          foldId: i + 3,
          rows: rows.slice(i + 3, end - 3),
          startIndex: i + 3,
        });
        for (let k = end - 3; k < end; k += 1) {
          out.push({ type: "row", row: rows[k]!, index: k });
        }
      } else {
        for (let k = i; k < end; k += 1) {
          out.push({ type: "row", row: rows[k]!, index: k });
        }
      }
      i = end;
    }
    return out;
  }, [rows]);

  const renderDiffRow = (row: ParsedDiffRow, idx: number) => {
    const codeBody =
      row.kind === "add" || row.kind === "del"
        ? row.text.slice(1)
        : row.kind === "context" && row.text.startsWith(" ")
          ? row.text.slice(1)
          : row.text;

    const style =
      row.kind === "add"
        ? { backgroundColor: "var(--zenshi-diff-add-bg)" }
        : row.kind === "del"
          ? { backgroundColor: "var(--zenshi-diff-del-bg)" }
          : row.kind === "hunk"
            ? {
                backgroundColor: "var(--zenshi-fill-subtle)",
                color: "var(--zenshi-muted)",
              }
            : undefined;

    const singleLineNum =
      row.kind === "del" ? row.oldLine : row.kind === "add" ? row.newLine : row.newLine || row.oldLine;
    const marker =
      row.kind === "add" ? "+" : row.kind === "del" ? "-" : row.kind === "hunk" ? "" : " ";
    const markerColor =
      row.kind === "add"
        ? "var(--zenshi-diff-add-text)"
        : row.kind === "del"
          ? "var(--zenshi-diff-del-text)"
          : "var(--zenshi-muted)";

    return (
      <div key={idx} className="flex leading-5" style={style}>
        <span className="w-10 shrink-0 select-none pr-2 text-right tabular-nums text-[11px] text-zenshi-muted">
          {singleLineNum}
        </span>
        <span
          className="w-4 shrink-0 select-none text-center font-semibold"
          style={{ color: markerColor }}
        >
          {marker}
        </span>
        <span className="whitespace-pre pr-3">
          {row.kind === "hunk"
            ? row.text
            : tokenizeCodeLine(codeBody).map((tok, tIdx) => (
                <span key={tIdx} style={{ color: tok.colorVar }}>
                  {tok.text}
                </span>
              ))}
        </span>
      </div>
    );
  };

  return (
    <div
      className={`max-h-96 overflow-auto bg-zenshi-bg font-mono text-xs ${
        borderless ? "" : "mt-2 rounded-md border border-zenshi-border"
      }`}
      data-testid="inline-diff-viewer"
    >
      {displayChunks.map((chunk) => {
        if (chunk.type === "row") {
          return renderDiffRow(chunk.row, chunk.index);
        }
        if (expandedFolds[chunk.foldId]) {
          return chunk.rows.map((r, offset) => renderDiffRow(r, chunk.startIndex + offset));
        }
        return (
          <button
            key={`fold-${chunk.foldId}`}
            type="button"
            onClick={() =>
              setExpandedFolds((prev) => ({ ...prev, [chunk.foldId]: true }))
            }
            className="flex h-6 w-full items-center gap-1.5 border-y border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-3 text-left font-sans text-[11px] text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
          >
            <ChevronsUpDown className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>
              {isZh
                ? `展开 ${chunk.rows.length} 行未改动代码`
                : `Expand ${chunk.rows.length} unchanged lines`}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Collapsible Thinking, ToolCard, Progress Strip, Approval Card & ArtifactCard
// ---------------------------------------------------------------------------

function estimateFrozenThinkingSeconds(
  thinking: string | undefined,
  thinkingDurationMs?: number,
): number {
  if (thinkingDurationMs !== undefined && Number.isFinite(thinkingDurationMs)) {
    return Math.max(1, Math.round(thinkingDurationMs / 1000));
  }
  const chars = (thinking ?? "").trim().length;
  if (chars === 0) return 1;
  return Math.max(1, Math.min(90, Math.round(chars / 160)));
}

const THINKING_PHASE_VERBS_INITIAL_ZH = ["正在构思", "正在拆解任务", "正在检索上下文"] as const;
const THINKING_PHASE_VERBS_POST_TOOL_ZH = ["正在分析执行结果", "正在推演下一步", "正在核对改动"] as const;
const THINKING_PHASE_VERBS_INITIAL_EN = ["Synthesizing", "Analyzing request", "Inspecting context"] as const;
const THINKING_PHASE_VERBS_POST_TOOL_EN = ["Analyzing tool output", "Planning next step", "Verifying state"] as const;

function renderThoughtBodyWithInlineCode(
  raw: string,
  streamerMode = false,
  streamerTerms?: readonly string[],
): React.ReactNode[] {
  const tokens = raw.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  return tokens.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 3) {
      const inner = part.slice(1, -1);
      return (
        <code key={idx} className="zenshi-inline-code">
          {streamerMode && shouldBlurInlineCode(inner, streamerTerms) ? (
            <span className="zenshi-streamer-blur" data-testid="streamer-blur-span">
              {inner}
            </span>
          ) : (
            renderStreamerBlurText(inner, streamerMode, streamerTerms)
          )}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length >= 5) {
      const inner = part.slice(2, -2);
      return (
        <strong key={idx} className="font-medium text-zenshi-fg-secondary">
          {renderStreamerBlurText(inner, streamerMode, streamerTerms)}
        </strong>
      );
    }
    return <Fragment key={idx}>{renderStreamerBlurText(part, streamerMode, streamerTerms)}</Fragment>;
  });
}

function formatThinkingDurationSeconds(
  durationMs: number | undefined,
  fallbackSec: number,
): string | number {
  if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0) {
    const sec = durationMs / 1000;
    if (sec < 10) {
      const fixed = Math.max(1, sec).toFixed(1);
      return fixed.endsWith(".0") ? Math.round(Number(fixed)) : fixed;
    }
    return Math.round(sec);
  }
  return Math.max(1, fallbackSec);
}

/**
 * Coalesce fragmented prose/thinking segments within a contiguous run (no tool/compaction
 * boundary between them) so interleaved reasoning chunks never shred a single answer into
 * broken paragraphs or repeat micro-duration thinking headers.
 */
export function coalesceSegmentRun(segments: readonly ChatTurnSegment[]): readonly ChatTurnSegment[] {
  if (segments.length <= 1) return segments;
  type ThinkingSeg = Extract<ChatTurnSegment, { readonly kind: "thinking" }>;
  type TextSeg = Extract<ChatTurnSegment, { readonly kind: "text" }>;
  const out: ChatTurnSegment[] = [];
  let pendingThinking: ThinkingSeg[] = [];
  let pendingTexts: TextSeg[] = [];
  let pendingTools: { id: string; toolCallIds: string[] } | null = null;
  let absorbedToolsThinking: ThinkingSeg[] = [];
  let afterToolsThinking: ThinkingSeg[] = [];

  const emitThinkingBatch = (batch: readonly ThinkingSeg[]): void => {
    if (batch.length === 0) return;
    const nonEmptyBodies = batch
      .map((s) => s.thinking.trim())
      .filter((s) => s.length > 0);
    const anyLive = batch.some((s) => s.durationMs === undefined);
    const firstThink = batch[0]!;
    const totalDurationMs = anyLive
      ? undefined
      : batch.reduce((sum, s) => sum + (s.durationMs ?? 0), 0);
    if (nonEmptyBodies.length === 0 && !anyLive) return;

    const prev = out[out.length - 1];
    if (prev && prev.kind === "thinking") {
      const mergedBody = [prev.thinking.trim(), ...nonEmptyBodies].filter((s) => s.length > 0).join("\n\n");
      const mergedLive = prev.durationMs === undefined || anyLive;
      const mergedDur = mergedLive ? undefined : (prev.durationMs ?? 0) + (totalDurationMs ?? 0);
      out[out.length - 1] = {
        id: prev.id,
        kind: "thinking",
        thinking: mergedBody,
        startedAt: prev.startedAt,
        ...(mergedDur !== undefined && mergedDur > 0 ? { durationMs: mergedDur } : {}),
      };
      return;
    }

    out.push({
      id: firstThink.id,
      kind: "thinking",
      thinking: nonEmptyBodies.join("\n\n"),
      startedAt: firstThink.startedAt,
      ...(totalDurationMs !== undefined && totalDurationMs > 0
        ? { durationMs: totalDurationMs }
        : {}),
    });
  };

  const flushTextRun = (): void => {
    if (pendingThinking.length > 0) {
      emitThinkingBatch(pendingThinking);
      pendingThinking = [];
    }
    if (pendingTexts.length > 0) {
      const mergedText = pendingTexts.map((s) => s.content).join("");
      if (mergedText.length > 0) {
        out.push({
          id: pendingTexts[0]!.id,
          kind: "text",
          content: mergedText,
        });
      }
      pendingTexts = [];
    }
  };

  const flushToolsRun = (): void => {
    if (!pendingTools) return;
    if (absorbedToolsThinking.length > 0) {
      emitThinkingBatch(absorbedToolsThinking);
      absorbedToolsThinking = [];
    }
    out.push({
      id: pendingTools.id,
      kind: "tools",
      toolCallIds: pendingTools.toolCallIds,
    });
    pendingTools = null;
    if (afterToolsThinking.length > 0) {
      pendingThinking.push(...afterToolsThinking);
      afterToolsThinking = [];
    }
  };

  for (const seg of segments) {
    if (seg.kind === "thinking") {
      if (pendingTools) {
        afterToolsThinking.push(seg);
      } else {
        pendingThinking.push(seg);
      }
    } else if (seg.kind === "text") {
      if (pendingTools) {
        if (seg.content.trim().length === 0) {
          continue;
        }
        flushToolsRun();
      }
      pendingTexts.push(seg);
    } else if (seg.kind === "tools") {
      if (pendingTools) {
        if (afterToolsThinking.length > 0) {
          absorbedToolsThinking.push(...afterToolsThinking);
          afterToolsThinking = [];
        }
        const seen = new Set(pendingTools.toolCallIds);
        for (const id of seg.toolCallIds) {
          if (!seen.has(id)) {
            seen.add(id);
            pendingTools.toolCallIds.push(id);
          }
        }
      } else {
        flushTextRun();
        pendingTools = {
          id: seg.id,
          toolCallIds: [...seg.toolCallIds],
        };
      }
    } else {
      flushToolsRun();
      flushTextRun();
      out.push(seg);
    }
  }
  flushToolsRun();
  flushTextRun();
  return out;
}

/**
 * Partition assistant turn segments into collapsible work steps and visible answer prose.
 * The last action separates intermediate narration from the answer. Thinking interleaved
 * with the answer must never cause that prose to be folded or split.
 */
export function partitionTurnSegments(
  resolvedSegments: readonly ChatTurnSegment[],
  options: {
    readonly isActiveStreaming: boolean;
    readonly hasRunningWorkTool: boolean;
    readonly keepWorkCollapsed?: boolean;
    readonly hasVisibleTool?: (toolCallId: string) => boolean;
  },
): {
  readonly workSegments: readonly ChatTurnSegment[];
  readonly tailSegments: readonly ChatTurnSegment[];
  readonly hasActionStep: boolean;
} {
  let lastActionIdx = -1;
  for (let i = resolvedSegments.length - 1; i >= 0; i -= 1) {
    const seg = resolvedSegments[i]!;
    if (seg.kind === "compaction" && !(options.keepWorkCollapsed && seg.status === "error")) {
      lastActionIdx = i;
      break;
    }
    if (seg.kind === "tools") {
      const hasTool = seg.toolCallIds.some((id) =>
        options.hasVisibleTool ? options.hasVisibleTool(id) : true,
      );
      if (hasTool) {
        lastActionIdx = i;
        break;
      }
    }
  }

  if (options.keepWorkCollapsed) {
    const work: ChatTurnSegment[] = [];
    const tail: ChatTurnSegment[] = [];
    resolvedSegments.forEach((seg, index) => {
      if ((seg.kind === "text" && index > lastActionIdx) ||
          (seg.kind === "compaction" && seg.status === "error")) {
        tail.push(seg);
      } else {
        work.push(seg);
      }
    });
    return {
      workSegments: coalesceSegmentRun(work),
      tailSegments: coalesceSegmentRun(tail),
      hasActionStep: lastActionIdx !== -1,
    };
  }

  if (lastActionIdx === -1) {
    return {
      workSegments: [],
      tailSegments: coalesceSegmentRun(resolvedSegments),
      hasActionStep: false,
    };
  }

  // While streaming, keep the outer timeline ungrouped so mid-turn narration never
  // flashes into view and then vanishes into a collapsed summary when the next tool starts.
  // Individual thinking blocks and tool groups remain collapsed in place, and once the turn
  // finishes, everything up through the last action step collapses once into `Worked for`.
  if (options.isActiveStreaming) {
    return {
      workSegments: [],
      tailSegments: coalesceSegmentRun(resolvedSegments),
      hasActionStep: true,
    };
  }

  return {
    workSegments: coalesceSegmentRun(resolvedSegments.slice(0, lastActionIdx + 1)),
    tailSegments: coalesceSegmentRun(resolvedSegments.slice(lastActionIdx + 1)),
    hasActionStep: true,
  };
}

export function extractLatestThinkingHeadline(raw: string): string | null {
  if (!raw.trim()) return null;
  const lines = raw
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/^[-*#>0-9.)\s]+/, "")
        .replace(/^\*+|\*+$/g, "")
        .trim(),
    )
    .filter((l) => l.length >= 4);
  const tail = lines.at(-1);
  if (!tail) return null;
  return tail.length > 76 ? `${tail.slice(0, 75)}…` : tail;
}

function shortenTargetForActivity(verb: string, rawTarget: string): string {
  const clean = rawTarget.trim().replace(/\s+/g, " ");
  if (!clean) return "";
  if (verb === "Read" || verb === "Edit" || verb === "Write") {
    const parts = clean.split(/[/\\]+/).filter(Boolean);
    const base = parts.at(-1) ?? clean;
    return base.length > 32 ? `${base.slice(0, 31)}…` : base;
  }
  if (verb === "Bash") {
    return clean.length > 28 ? `${clean.slice(0, 27)}…` : clean;
  }
  return clean.length > 32 ? `${clean.slice(0, 31)}…` : clean;
}

function formatCompactToolActivity(tc: ToolCallBlock, isZh: boolean): string | null {
  const { verb, target, summary } = formatToolCallHeading(tc);
  if (summary && summary.trim().length > 0) {
    const trimmed = summary.trim();
    return trimmed.length > 36 ? `${trimmed.slice(0, 35)}…` : trimmed;
  }
  const isRunning = tc.status === "running";
  const short = shortenTargetForActivity(verb, target);
  if (isZh) {
    const action =
      verb === "Read"
        ? isRunning ? "正在读取" : "已读取"
        : verb === "Edit"
          ? isRunning ? "正在编辑" : "已编辑"
          : verb === "Write"
            ? isRunning ? "正在写入" : "已写入"
            : verb === "Bash"
              ? isRunning ? "正在运行" : "已运行"
              : verb === "Grep" || verb === "Glob"
                ? isRunning ? "正在检索" : "已检索"
                : verb === "WebSearch" || verb === "Fetch"
                  ? isRunning ? "正在查询" : "已查询"
                  : formatHumanToolVerb(verb, isRunning, true);
    return short ? `${action} ${short}` : action;
  }
  const action =
    verb === "Read"
      ? isRunning ? "Reading" : "Read"
      : verb === "Edit"
        ? isRunning ? "Editing" : "Edited"
        : verb === "Write"
          ? isRunning ? "Writing" : "Wrote"
          : verb === "Bash"
            ? isRunning ? "Running" : "Ran"
            : verb === "Grep" || verb === "Glob"
              ? isRunning ? "Searching" : "Searched"
              : verb === "WebSearch" || verb === "Fetch"
                ? isRunning ? "Checking" : "Checked"
                : formatHumanToolVerb(verb, isRunning, false);
  return short ? `${action} ${short}` : action;
}

function stripThinkingPhrase(raw: string): string {
  return raw
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^[-*#>0-9.)\s]+/, "")
    .replace(/^\*+|\*+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function firstConciseClause(text: string, maxLen = 40): string {
  const cleaned = stripThinkingPhrase(text);
  if (!cleaned) return "";
  const clause = (cleaned.split(/[。；;！？]/)[0] ?? cleaned).trim();
  if (clause.length < 3) return "";
  return clause.length > maxLen ? `${clause.slice(0, maxLen - 1)}…` : clause;
}

/**
 * Pure zero-LLM extractor for live thinking activity summary (#104).
 * Priority 1: active or recent tool call labels (reusing `toolSummary` when present).
 * Priority 2: short topic/action phrases parsed directly from live `thinking` text.
 * Returns `null` only when neither `tools` nor `thinking` contains usable signal.
 */
export function extractLiveActivitySummary(
  thinking: string,
  tools: readonly ToolCallBlock[] | undefined,
  isZh: boolean,
): string | null {
  const visibleTools = (tools ?? []).filter((tc) => !isStepOrFocusToolName(tc.name));
  if (visibleTools.length > 0) {
    const running = visibleTools.filter((tc) => tc.status === "running");
    const candidates = (running.length > 0 ? running : visibleTools).slice(-6);
    const unique: string[] = [];
    for (let i = candidates.length - 1; i >= 0 && unique.length < 3; i -= 1) {
      const label = formatCompactToolActivity(candidates[i]!, isZh);
      if (label && !unique.includes(label)) {
        unique.push(label);
      }
    }
    if (unique.length > 0) {
      return unique.reverse().join(" · ");
    }
  }

  const trimmed = thinking.trim();
  if (!trimmed) return null;

  const boldMatches = Array.from(trimmed.matchAll(/\*\*([^*\n]{3,64})\*\*/g))
    .map((m) => firstConciseClause(m[1] ?? "", 40))
    .filter((s) => s.length >= 3);
  if (boldMatches.length > 0) {
    const unique: string[] = [];
    for (let i = boldMatches.length - 1; i >= 0 && unique.length < 3; i -= 1) {
      const item = boldMatches[i]!;
      if (!unique.includes(item)) unique.push(item);
    }
    if (unique.length > 0) {
      return unique.reverse().join(" · ");
    }
  }

  const linePhrases = trimmed
    .split(/\r?\n+/)
    .map((line) => firstConciseClause(line, 40))
    .filter((s) => s.length >= 3);
  if (linePhrases.length > 0) {
    const unique: string[] = [];
    for (let i = linePhrases.length - 1; i >= 0 && unique.length < 3; i -= 1) {
      const item = linePhrases[i]!;
      if (!unique.includes(item)) unique.push(item);
    }
    if (unique.length > 0) {
      return unique.reverse().join(" · ");
    }
  }

  return null;
}

export function ThinkingDisclosure({
  thinking,
  tools,
  isLive,
  startedAt,
  thinkingDurationMs,
  phaseHint = "initial",
  streamerMode = false,
  streamerTerms,
}: {
  readonly thinking: string;
  readonly tools?: readonly ToolCallBlock[] | undefined;
  readonly isLive: boolean;
  readonly startedAt: number;
  readonly thinkingDurationMs?: number;
  readonly phaseHint?: "initial" | "post-tool";
  readonly streamerMode?: boolean;
  readonly streamerTerms?: readonly string[];
}) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const safeThinking = redactForStreamerMode(thinking ?? "", streamerMode);
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const liveOriginRef = useRef<number>(
    isLive ? Math.max(startedAt, Date.now() - 120_000) : startedAt,
  );
  const [liveElapsedMs, setLiveElapsedMs] = useState(() =>
    isLive
      ? Math.max(400, Date.now() - liveOriginRef.current)
      : (thinkingDurationMs ?? estimateFrozenThinkingSeconds(safeThinking) * 1000),
  );

  useEffect(() => {
    if (!isLive) {
      if (thinkingDurationMs !== undefined) {
        setLiveElapsedMs(thinkingDurationMs);
      }
      return;
    }
    const tick = () => {
      setLiveElapsedMs(Math.max(400, Date.now() - liveOriginRef.current));
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [isLive, thinkingDurationMs]);

  const hasThoughtBody = safeThinking.trim().length > 0;
  // Default collapsed both while streaming and after completion; click expands inline on demand.
  const expanded = userExpanded ?? false;

  const shownSec = Math.max(1, Math.round(liveElapsedMs / 1000));
  const verbPool = isZh
    ? phaseHint === "post-tool"
      ? THINKING_PHASE_VERBS_POST_TOOL_ZH
      : THINKING_PHASE_VERBS_INITIAL_ZH
    : phaseHint === "post-tool"
      ? THINKING_PHASE_VERBS_POST_TOOL_EN
      : THINKING_PHASE_VERBS_INITIAL_EN;
  const phaseVerb = verbPool[Math.floor(liveElapsedMs / 3200) % verbPool.length]!;
  const liveActivitySummary = useMemo(
    () =>
      isLive
        ? redactForStreamerMode(
            extractLiveActivitySummary(safeThinking, tools, isZh) ?? "",
            streamerMode,
          ) || null
        : null,
    [isLive, safeThinking, tools, isZh, streamerMode],
  );

  const labelText = isLive
    ? isZh
      ? `已思考 ${shownSec}s`
      : `Thinking for ${shownSec}s…`
    : t("chat.thoughtDuration", {
        seconds: formatThinkingDurationSeconds(thinkingDurationMs, shownSec),
      });
  const liveActivityLine = liveActivitySummary ?? `${phaseVerb}…`;

  return (
    <div className="mb-1" data-testid="thinking-disclosure">
      <button
        type="button"
        disabled={!hasThoughtBody}
        onClick={() => setUserExpanded((prev) => !(prev ?? expanded))}
        aria-expanded={hasThoughtBody ? expanded : undefined}
        data-testid="thinking-collapsible-trigger"
        className="group/think -ml-1.5 inline-flex min-h-7 max-w-full flex-col items-start rounded-md px-1.5 py-0.5 text-left text-xs text-zenshi-muted outline-none transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:hover:bg-transparent motion-reduce:transition-none"
      >
        <span className="inline-flex max-w-full items-center gap-1.5">
          {isLive ? (
            <span className="zenshi-shimmer-text truncate tabular-nums">
              <span className="shimmer-text-mask">
                <span className="shimmer-text-track">{labelText}</span>
              </span>
            </span>
          ) : (
            <span className="truncate tabular-nums">{labelText}</span>
          )}

          {hasThoughtBody ? (
            expanded ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-50 transition-opacity duration-150 group-hover/think:opacity-90" aria-hidden="true" />
            )
          ) : null}
        </span>

        {isLive ? (
          <span
            data-testid="thinking-live-activity"
            className="mt-0.5 block w-full truncate pl-0.5 text-[11px] italic text-zenshi-muted/80"
          >
            └ {liveActivityLine}
          </span>
        ) : null}
      </button>

      {hasThoughtBody ? (
        <div
          className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
            expanded ? "mt-1 grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
          }`}
        >
          <div className="min-h-0 overflow-hidden">
            <div
              data-testid="thinking-collapsible-content"
              className="ml-1 max-h-64 overflow-y-auto border-l border-zenshi-border py-1 pl-3 whitespace-pre-wrap text-xs leading-relaxed text-zenshi-muted"
            >
              {renderThoughtBodyWithInlineCode(safeThinking, streamerMode, streamerTerms)}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const CANCELLED_TOOL_OUTPUT_RE =
  /^(?:Tool execution cancelled by abort signal\.|\[aborted after \d+ms\]|Aborted\.|Interrupted before tool completion\.|\[Request interrupted by user[^\]]*\]|Skipped due to (?:abort|cancel|steering))/i;

function isCancelledToolCall(toolCall: ToolCallBlock): boolean {
  if (toolCall.status === "cancelled") return true;
  if (toolCall.status === "error" && toolCall.output) {
    return CANCELLED_TOOL_OUTPUT_RE.test(toolCall.output.trim());
  }
  return false;
}

function isRealToolError(toolCall: ToolCallBlock): boolean {
  return toolCall.status === "error" && !isCancelledToolCall(toolCall);
}

/**
 * Strip leading Windows UTF-8 console boilerplate (`chcp 65001`, `[Console]::OutputEncoding`, etc.)
 * from single-line collapsed command headings so users immediately see the actual command being run.
 * Full raw command text remains untouched when expanded.
 */
function stripLeadingShellEncodingBoilerplate(command: string): string {
  let rest = command.trim();
  const boilerplatePrefixRe =
    /^(?:(?:chcp\s+65001(?:\s*(?:>\s*\$?null|\|\s*Out-Null|>\s*nul(?:\s*2>&1)?))?)|(?:\[Console\]::(?:Input|Output)Encoding\s*=\s*[^;&\r\n]+)|(?:\$OutputEncoding\s*=\s*[^;&\r\n]+)|(?:\$ErrorActionPreference\s*=\s*['"][^'"]+['"]))\s*(?:;|&&|\s+)\s*/i;
  for (let i = 0; i < 6; i += 1) {
    const next = rest.replace(boilerplatePrefixRe, "").trim();
    if (next === rest) break;
    rest = next;
  }
  return rest.length > 0 ? rest : command.trim();
}

export function formatToolCallHeading(toolCall: ToolCallBlock): {
  readonly verb: string;
  readonly target: string;
  readonly summary?: string;
} {
  const rawName = toolCall.name.trim();
  const lower = rawName.toLowerCase();
  const verb =
    lower === "read" || lower === "read_file"
      ? "Read"
      : lower === "edit" || lower === "edit_file"
        ? "Edit"
        : lower === "write" || lower === "write_file"
          ? "Write"
          : lower === "bash" || lower === "run_command" || lower === "terminal"
            ? "Bash"
            : lower === "grep" || lower === "grep_search" || lower === "search"
              ? "Grep"
              : lower === "glob" || lower === "find" || lower === "find_by_name"
                ? "Glob"
                : lower === "web_search" || lower === "exa_search"
                  ? "WebSearch"
                  : lower === "web_fetch"
                    ? "Fetch"
                    : lower.includes("subagent") || lower === "task"
                      ? "Subagent"
                      : lower.includes("swarm")
                        ? "Swarm"
                        : rawName;

  // Prefer clean structured primary argument from argsJson so commands/paths never show raw `command=... cwd=...`
  try {
    const parsed = JSON.parse(toolCall.argsJson) as Record<string, unknown>;
    const rawSummary =
      typeof parsed["toolSummary"] === "string" && parsed["toolSummary"].trim().length > 0
        ? parsed["toolSummary"].trim()
        : typeof parsed["toolAction"] === "string" && parsed["toolAction"].trim().length > 0
          ? parsed["toolAction"].trim()
          : undefined;
    for (const k of [
      "command",
      "CommandLine",
      "path",
      "filePath",
      "file_path",
      "Path",
      "pattern",
      "query",
      "url",
      "Role",
      "prompt",
    ]) {
      const val = parsed[k];
      if (typeof val === "string" && val.trim().length > 0) {
        const clean = val.trim().replace(/\s+/g, " ");
        if (k === "command" || k === "CommandLine") {
          return {
            verb,
            target: stripLeadingShellEncodingBoilerplate(clean),
            ...(rawSummary ? { summary: rawSummary } : {}),
          };
        }
        return {
          verb,
          target: clean,
          ...(rawSummary ? { summary: rawSummary } : {}),
        };
      }
    }
    if (rawSummary) {
      return { verb, target: "", summary: rawSummary };
    }
  } catch {
    // Fall back to argsSummary when argsJson is partial or unavailable
  }

  if (toolCall.argsSummary && toolCall.argsSummary.trim().length > 0) {
    const trimmed = toolCall.argsSummary.trim();
    if (verb === "Bash") {
      const cleaned = stripLeadingShellEncodingBoilerplate(
        trimmed
          .replace(/^command=/i, "")
          .replace(/\s+cwd=\S+.*$/i, "")
          .trim(),
      );
      return { verb, target: cleaned || trimmed };
    }
    return { verb, target: trimmed };
  }
  return { verb, target: "" };
}

function countDiffChanges(diff?: string): { readonly adds: number; readonly dels: number } | null {
  if (!diff) return null;
  let adds = 0;
  let dels = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++")) adds += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) dels += 1;
  }
  return adds > 0 || dels > 0 ? { adds, dels } : null;
}

function extractToolFilePath(toolCall: ToolCallBlock): string | null {
  try {
    const parsed = JSON.parse(toolCall.argsJson) as Record<string, unknown>;
    for (const k of ["path", "filePath", "Path", "file_path", "target"]) {
      const v = parsed[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
  } catch {
    // Fallback to argsSummary
  }
  const sum = toolCall.argsSummary.trim();
  if (sum && !sum.startsWith("$") && /[./\\]/.test(sum)) {
    return sum.split(/\s+/)[0] ?? null;
  }
  return null;
}

function isExplorationToolVerb(verb: string): boolean {
  return (
    verb === "Read" ||
    verb === "Grep" ||
    verb === "Glob" ||
    verb === "WebSearch" ||
    verb === "Fetch"
  );
}

function isFileMutationTool(toolCall: ToolCallBlock, verb: string): boolean {
  return Boolean(toolCall.diff) || verb === "Edit" || verb === "Write";
}

function buildSemanticExplorationLabel(
  calls: readonly ToolCallBlock[],
  isZh: boolean,
): string {
  let reads = 0;
  let searches = 0;
  let webs = 0;
  for (const tc of calls) {
    const { verb } = formatToolCallHeading(tc);
    if (verb === "Read") reads += 1;
    else if (verb === "Grep" || verb === "Glob") searches += 1;
    else if (verb === "WebSearch" || verb === "Fetch") webs += 1;
  }
  const parts: string[] = [];
  if (isZh) {
    if (reads > 0) parts.push(`已读取 ${reads} 个文件`);
    if (searches > 0) parts.push(`检索 ${searches} 处`);
    if (webs > 0) parts.push(`联网查询 ${webs} 次`);
    return parts.length > 0 ? parts.join(" · ") : `已完成 ${calls.length} 步探索`;
  }
  if (reads > 0) parts.push(`Read ${reads} file${reads > 1 ? "s" : ""}`);
  if (searches > 0) parts.push(`Searched ${searches} pattern${searches > 1 ? "s" : ""}`);
  if (webs > 0) parts.push(`Fetched ${webs} source${webs > 1 ? "s" : ""}`);
  return parts.length > 0 ? parts.join(" · ") : `Completed ${calls.length} steps`;
}

const StudioFileDiffCard = memo(function StudioFileDiffCard({
  toolCall,
  onOpenWorkspaceFile,
}: {
  readonly toolCall: ToolCallBlock;
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
}) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const overrideKey = `diff:${toolCall.id}`;
  const isRealErrorCall = isRealToolError(toolCall);
  const [expanded, setExpanded] = useState<boolean>(() =>
    toolExpandOverrides.has(overrideKey)
      ? Boolean(toolExpandOverrides.get(overrideKey))
      : false,
  );
  const [copiedPatch, setCopiedPatch] = useState(false);
  const copyPatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { verb, target, summary } = useMemo(() => formatToolCallHeading(toolCall), [toolCall]);
  const filePath = useMemo(() => extractToolFilePath(toolCall) ?? target, [target, toolCall]);
  const diffStats = useMemo(() => countDiffChanges(toolCall.diff), [toolCall.diff]);
  const isNewFile = verb === "Write" && (!diffStats || diffStats.dels === 0);

  useEffect(() => {
    return () => {
      if (copyPatchTimerRef.current) clearTimeout(copyPatchTimerRef.current);
    };
  }, []);

  return (
    <div
      data-testid="studio-file-diff-card"
      className="my-1 overflow-hidden rounded-xl border border-zenshi-border bg-zenshi-card"
    >
      <div
        onClick={() =>
          setExpanded((v) => {
            const next = !v;
            toolExpandOverrides.set(overrideKey, next);
            return next;
          })
        }
        className={`flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-xs transition-colors duration-150 motion-reduce:transition-none ${
          expanded
            ? "border-b border-zenshi-border bg-[var(--zenshi-fill-subtle)] hover:bg-[var(--zenshi-hover)]"
            : "bg-zenshi-card hover:bg-[var(--zenshi-fill-subtle)]"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {toolCall.status === "running" ? (
            <AgentPulseMatrix className="text-zenshi-fg-secondary" />
          ) : isRealErrorCall ? (
            <span className="h-2 w-2 shrink-0 rounded-full bg-zenshi-danger" />
          ) : (
            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
          )}

          {filePath && onOpenWorkspaceFile ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenWorkspaceFile(filePath);
              }}
              className="truncate font-mono font-medium text-zenshi-fg transition-colors duration-150 hover:text-zenshi-primary motion-reduce:transition-none"
            >
              {filePath}
            </button>
          ) : (
            <span className="truncate font-mono font-medium text-zenshi-fg">
              {filePath || verb}
            </span>
          )}

          {diffStats ? (
            <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
              {diffStats.adds > 0 ? (
                <span className="text-zenshi-success">+{diffStats.adds}</span>
              ) : null}
              {diffStats.dels > 0 ? (
                <span className="text-zenshi-danger">-{diffStats.dels}</span>
              ) : null}
            </span>
          ) : null}

          {isNewFile ? (
            <span className="shrink-0 font-mono text-[11px] font-medium text-zenshi-success">
              {isZh ? "新建" : "NEW"}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {toolCall.diff ? (
            <button
              type="button"
              aria-label={t("chat.copy")}
              title={t("chat.copy")}
              onClick={(e) => {
                e.stopPropagation();
                if (!toolCall.diff) return;
                void copyTextToClipboard(toolCall.diff).then((ok) => {
                  if (!ok) return;
                  if (copyPatchTimerRef.current) clearTimeout(copyPatchTimerRef.current);
                  setCopiedPatch(true);
                  copyPatchTimerRef.current = setTimeout(() => {
                    copyPatchTimerRef.current = null;
                    setCopiedPatch(false);
                  }, 1200);
                });
              }}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              {copiedPatch ? (
                <Check className="h-3 w-3 text-zenshi-success" aria-hidden="true" />
              ) : (
                <Copy className="h-3 w-3" aria-hidden="true" />
              )}
            </button>
          ) : null}

          {filePath && onOpenWorkspaceFile ? (
            <button
              type="button"
              aria-label={isZh ? "在编辑器中打开" : "Open in editor"}
              title={isZh ? "在编辑器中打开" : "Open in editor"}
              onClick={(e) => {
                e.stopPropagation();
                onOpenWorkspaceFile(filePath);
              }}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}

          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? "Collapse diff" : "Expand diff"}
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
          >
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {expanded ? (
        toolCall.diff ? (
          <InlineDiffView diff={toolCall.diff} borderless={true} />
        ) : toolCall.output ? (
          <pre className="max-h-48 overflow-auto bg-zenshi-bg px-3 py-2 font-mono text-[11px] text-zenshi-fg-secondary">
            {toolCall.output}
          </pre>
        ) : null
      ) : null}
    </div>
  );
});

function ExplorationGroupBar({
  calls,
  onOpenWorkspaceFile,
}: {
  readonly calls: readonly ToolCallBlock[];
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const hasError = calls.some(isRealToolError);
  const allCancelled = calls.length > 0 && calls.every(isCancelledToolCall);
  const running = calls.find((c) => c.status === "running");
  const groupOverrideKey = `exp:${calls[0]?.id ?? "group"}`;
  const [open, setOpen] = useState<boolean>(() =>
    toolExpandOverrides.has(groupOverrideKey)
      ? Boolean(toolExpandOverrides.get(groupOverrideKey))
      : false,
  );

  const fileChips = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ readonly fullPath: string; readonly basename: string }> = [];
    for (const tc of calls) {
      const fp = extractToolFilePath(tc);
      if (!fp) continue;
      const base = fp.split(/[\\/]/).pop() ?? fp;
      if (seen.has(base)) continue;
      seen.add(base);
      list.push({ fullPath: fp, basename: base });
      if (list.length >= 4) break;
    }
    return list;
  }, [calls]);

  if (calls.length === 1 && !hasError) {
    return <ToolCallCard toolCall={calls[0]!} {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})} />;
  }

  const runningHead = running ? formatToolCallHeading(running) : null;
  const label =
    running && runningHead
      ? isZh
        ? `正在执行 ${runningHead.verb} ${runningHead.target}`
        : `Running ${runningHead.verb} ${runningHead.target}`
      : buildSemanticExplorationLabel(calls, isZh);

  return (
    <div className="my-0.5" data-testid="semantic-exploration-group">
      <div className="flex flex-wrap items-center gap-1.5 py-0.5 text-xs">
        <button
          type="button"
          onClick={() =>
            setOpen((v) => {
              const next = !v;
              toolExpandOverrides.set(groupOverrideKey, next);
              return next;
            })
          }
          aria-expanded={open}
          className="group/exp -ml-1.5 inline-flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-left text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
        >
          {hasError ? (
            <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-zenshi-danger" />
          ) : null}
          {running ? (
            <span className="zenshi-shimmer-text truncate">
              <span className="shimmer-text-mask">
                <span className="shimmer-text-track">{label}</span>
              </span>
            </span>
          ) : (
            <span>
              {label}
              {allCancelled ? (isZh ? " · 已停止" : " · Stopped") : ""}
            </span>
          )}
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-55 transition-opacity duration-150 group-hover/exp:opacity-90" aria-hidden="true" />
          )}
        </button>

        {!running &&
          fileChips.map((chip) =>
            onOpenWorkspaceFile ? (
              <button
                key={chip.fullPath}
                type="button"
                onClick={() => onOpenWorkspaceFile(chip.fullPath)}
                title={chip.fullPath}
                className="zenshi-file-link font-mono text-[11px]"
              >
                {chip.basename}
              </button>
            ) : (
              <span
                key={chip.fullPath}
                className="font-mono text-[11px] text-zenshi-muted"
              >
                {chip.basename}
              </span>
            ),
          )}
      </div>

      {open ? (
        <div className="ml-2.5 mt-0.5 border-l border-zenshi-border pl-2.5">
          {calls.map((tc) => (
            <ToolCallCard
              key={tc.id}
              toolCall={tc}
              {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function classifyToolGroupCategory(
  tc: ToolCallBlock,
): "explore" | "command" | "edit" | "other" {
  const { verb } = formatToolCallHeading(tc);
  if (isFileMutationTool(tc, verb)) return "edit";
  if (isExplorationToolVerb(verb)) return "explore";
  const lower = tc.name.trim().toLowerCase();
  if (
    lower === "bash" ||
    lower === "run_command" ||
    lower === "shell" ||
    lower === "exec" ||
    verb === "Run"
  ) {
    return "command";
  }
  return "other";
}

function buildToolGroupSummaryLabel(
  calls: readonly ToolCallBlock[],
  isZh: boolean,
): string {
  const runningCall = [...calls].reverse().find((c) => c.status === "running");
  if (runningCall) {
    const cat = classifyToolGroupCategory(runningCall);
    if (cat === "explore") return isZh ? "正在探索文件…" : "Exploring files…";
    if (cat === "command") return isZh ? "正在执行命令…" : "Running command…";
    if (cat === "edit") return isZh ? "正在编辑文件…" : "Editing file…";
    const { verb } = formatToolCallHeading(runningCall);
    return `${formatHumanToolVerb(verb, true, isZh)}…`;
  }

  const seen = new Set<"explore" | "command" | "edit" | "other">();
  const counts: Record<"explore" | "command" | "edit" | "other", number> = {
    explore: 0,
    command: 0,
    edit: 0,
    other: 0,
  };
  for (const c of calls) {
    const cat = classifyToolGroupCategory(c);
    seen.add(cat);
    counts[cat] += 1;
  }

  const parts: string[] = [];
  if (seen.has("explore")) {
    parts.push(isZh ? "探索文件" : counts.explore > 1 ? "explored files" : "explored file");
  }
  if (seen.has("command")) {
    parts.push(isZh ? "执行命令" : counts.command > 1 ? "ran commands" : "ran command");
  }
  if (seen.has("edit")) {
    parts.push(isZh ? "编辑文件" : counts.edit > 1 ? "edited files" : "edited file");
  }
  if (seen.has("other") && parts.length === 0) {
    if (calls.length === 1) {
      const { verb } = formatToolCallHeading(calls[0]!);
      parts.push(formatHumanToolVerb(verb, false, isZh));
    } else {
      parts.push(isZh ? `已调用 ${calls.length} 个工具` : `used ${calls.length} tools`);
    }
  }

  const joined = isZh ? parts.join("、") : parts.join(", ");
  if (!joined) return isZh ? "已完成工具调用" : "Completed tools";
  return isZh
    ? (parts[0]?.startsWith("已") ? joined : `已${joined}`)
    : `${joined.charAt(0).toUpperCase()}${joined.slice(1)}`;
}

const ToolGroupCollapsible = memo(function ToolGroupCollapsible({
  calls,
  sessionWorking = false,
  streamerMode = false,
  streamerTerms,
  streamerBlurOutputs = false,
  onOpenWorkspaceFile,
  onOpenAuxTab,
}: {
  readonly calls: readonly ToolCallBlock[];
  readonly sessionWorking?: boolean;
  readonly streamerMode?: boolean;
  readonly streamerTerms?: readonly string[];
  readonly streamerBlurOutputs?: boolean;
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
  readonly onOpenAuxTab?: (tab: "subagents" | "swarm") => void;
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const overrideKey = `group:${calls[0]?.id ?? "unknown"}`;
  const [expanded, setExpanded] = useState<boolean>(() =>
    toolExpandOverrides.has(overrideKey)
      ? Boolean(toolExpandOverrides.get(overrideKey))
      : false,
  );
  const hasRunning = calls.some((c) => c.status === "running");
  const errorCount = calls.filter(isRealToolError).length;
  const totalMs = useMemo(
    () => calls.reduce((sum, c) => sum + (c.durationMs ?? 0), 0),
    [calls],
  );
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());
  const firstStartedAt = useMemo(
    () => Math.min(...calls.map((c) => c.startedAt || Date.now())),
    [calls],
  );

  useEffect(() => {
    if (!hasRunning) return;
    const timer = setInterval(() => setLiveNowMs(Date.now()), 500);
    return () => clearInterval(timer);
  }, [hasRunning]);

  const elapsedMs = hasRunning ? Math.max(0, liveNowMs - firstStartedAt) : totalMs;
  const label = buildToolGroupSummaryLabel(calls, isZh);

  return (
    <div className="my-0.5" data-testid="tool-group-collapsible">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() =>
          setExpanded((v) => {
            const next = !v;
            toolExpandOverrides.set(overrideKey, next);
            return next;
          })
        }
        className="group/tg -ml-1.5 inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-md px-1.5 text-left text-xs text-zenshi-muted outline-none transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zenshi-primary/40 motion-reduce:transition-none"
      >
        {errorCount > 0 ? (
          <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-zenshi-danger" />
        ) : null}
        {hasRunning ? (
          <span className="zenshi-shimmer-text truncate">
            <span className="shimmer-text-mask">
              <span className="shimmer-text-track">{label}</span>
            </span>
          </span>
        ) : (
          <span className="truncate">{label}</span>
        )}
        {errorCount > 0 ? (
          <span className="shrink-0 tabular-nums text-zenshi-danger">
            {isZh ? `${errorCount} 异常` : `${errorCount} err`}
          </span>
        ) : null}
        {hasRunning && elapsedMs > 0 ? (
          <span
            data-testid="tool-group-elapsed"
            className="shrink-0 tabular-nums opacity-65"
          >
            {formatWorkedDuration(elapsedMs, isZh)}
          </span>
        ) : null}
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-50 transition-opacity duration-150 group-hover/tg:opacity-90" aria-hidden="true" />
        )}
      </button>

      {expanded ? (
        <div className="ml-2 mt-1 space-y-1 border-l border-zenshi-border pl-3">
          {calls.map((tc) => {
            const { verb } = formatToolCallHeading(tc);
            if (isFileMutationTool(tc, verb) && !(sessionWorking && tc.status === "running")) {
              return (
                <StudioFileDiffCard
                  key={tc.id}
                  toolCall={tc}
                  {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})}
                />
              );
            }
            return (
              <ToolCallCard
                key={tc.id}
                toolCall={tc}
                sessionWorking={sessionWorking}
                streamerMode={streamerMode}
                streamerBlurOutputs={streamerBlurOutputs}
                {...(streamerTerms ? { streamerTerms } : {})}
                {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})}
                {...(onOpenAuxTab ? { onOpenAuxTab } : {})}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
});

function ToolCallsSection({
  toolCalls,
  sessionWorking = false,
  streamerMode = false,
  streamerTerms,
  streamerBlurOutputs = false,
  onOpenWorkspaceFile,
  onOpenAuxTab,
}: {
  readonly toolCalls: readonly ToolCallBlock[];
  readonly sessionWorking?: boolean;
  readonly streamerMode?: boolean;
  readonly streamerTerms?: readonly string[];
  readonly streamerBlurOutputs?: boolean;
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
  readonly onOpenAuxTab?: (tab: "subagents" | "swarm") => void;
}) {
  const visibleCalls = useMemo(
    () => toolCalls.filter((tc) => !isStepOrFocusToolName(tc.name)),
    [toolCalls],
  );

  if (visibleCalls.length === 0) return null;

  // Only a single standalone terminal command, subagent card, or swarm card renders ungrouped;
  // any 1+ non-terminal tool(s) or 2+ commands collapse into ONE summary row.
  const isSingleCommand =
    visibleCalls.length === 1 && classifyToolGroupCategory(visibleCalls[0]!) === "command";
  const singleLower = visibleCalls.length === 1 ? visibleCalls[0]!.name.trim().toLowerCase() : "";
  const isSingleOrchestration =
    visibleCalls.length === 1 &&
    (singleLower === "invoke_subagent" ||
      singleLower === "subagent" ||
      singleLower.includes("swarm"));

  if (!isSingleCommand && !isSingleOrchestration) {
    return (
      <ToolGroupCollapsible
        calls={visibleCalls}
        sessionWorking={sessionWorking}
        streamerMode={streamerMode}
        streamerBlurOutputs={streamerBlurOutputs}
        {...(streamerTerms ? { streamerTerms } : {})}
        {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})}
        {...(onOpenAuxTab ? { onOpenAuxTab } : {})}
      />
    );
  }

  const single = visibleCalls[0]!;
  return (
    <div className="space-y-1">
      <ToolCallCard
        key={single.id}
        toolCall={single}
        sessionWorking={sessionWorking}
        streamerMode={streamerMode}
        streamerBlurOutputs={streamerBlurOutputs}
        {...(streamerTerms ? { streamerTerms } : {})}
        {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})}
        {...(onOpenAuxTab ? { onOpenAuxTab } : {})}
      />
    </div>
  );
}

const HUMAN_PARAM_LABELS_ZH: Readonly<Record<string, string>> = {
  path: "路径",
  file_path: "路径",
  filePath: "路径",
  notebook_path: "笔记本",
  offset: "起始行",
  limit: "最大行数",
  pages: "页码范围",
  pattern: "匹配模式",
  query: "查询词",
  url: "链接",
  command: "命令",
  oldText: "原文本",
  old_string: "原文本",
  newText: "新文本",
  new_string: "新文本",
  replaceAll: "全部替换",
  role: "角色",
  Role: "角色",
  typeName: "子智能体类型",
  prompt: "任务说明",
};

const HUMAN_PARAM_LABELS_EN: Readonly<Record<string, string>> = {
  path: "Path",
  file_path: "Path",
  filePath: "Path",
  notebook_path: "Notebook",
  offset: "Start line",
  limit: "Max lines",
  pages: "Pages",
  pattern: "Pattern",
  query: "Query",
  url: "URL",
  command: "Command",
  oldText: "Old text",
  old_string: "Old text",
  newText: "New text",
  new_string: "New text",
  replaceAll: "Replace all",
  role: "Role",
  Role: "Role",
  typeName: "Agent type",
  prompt: "Prompt",
};

function formatHumanToolVerb(verb: string, isRunning: boolean, isZh: boolean): string {
  if (isZh) {
    switch (verb) {
      case "Read":
        return isRunning ? "正在读取" : "读取";
      case "Bash":
        return isRunning ? "正在执行命令" : "执行命令";
      case "Grep":
      case "Glob":
        return isRunning ? "正在检索" : "检索";
      case "WebSearch":
        return isRunning ? "正在联网搜索" : "联网搜索";
      case "Fetch":
        return isRunning ? "正在抓取网页" : "抓取网页";
      case "Subagent":
        return isRunning ? "正在运行子智能体" : "委托子智能体";
      case "Swarm":
        return isRunning ? "正在调度蜂群" : "调度蜂群";
      default:
        return verb;
    }
  }
  switch (verb) {
    case "Read":
      return isRunning ? "Reading" : "Read";
    case "Bash":
      return isRunning ? "Running command" : "Ran";
    case "Grep":
    case "Glob":
      return isRunning ? "Searching" : "Searched";
    case "WebSearch":
      return isRunning ? "Searching web" : "Searched web";
    case "Fetch":
      return isRunning ? "Fetching" : "Fetched";
    case "Subagent":
      return isRunning ? "Running subagent" : "Delegated";
    case "Swarm":
      return isRunning ? "Coordinating swarm" : "Swarm";
    default:
      return verb;
  }
}

interface ConsolidatedStepItem {
  readonly id: string;
  readonly content: string;
  readonly status: "pending" | "in_progress" | "done" | "skipped" | "failed";
}

interface ConsolidatedTurnPlan {
  readonly focus?: string;
  readonly steps: readonly ConsolidatedStepItem[];
}

function normalizeStepStatus(raw: unknown): ConsolidatedStepItem["status"] {
  if (raw === "in_progress") return "in_progress";
  if (raw === "done" || raw === "completed") return "done";
  if (raw === "skipped" || raw === "cancelled") return "skipped";
  if (raw === "failed") return "failed";
  return "pending";
}

function isStepOrFocusToolName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    lower === "update_steps" ||
    lower === "update_focus" ||
    lower === "todo_list" ||
    lower === "todowrite"
  );
}

/**
 * Fold ALL `update_steps`, `update_focus`, and `todo_list` tool calls inside an
 * assistant turn into ONE live checklist state (eliminating duplicate cards!).
 */
function extractConsolidatedTurnPlan(
  toolCalls: readonly ToolCallBlock[] | undefined,
): ConsolidatedTurnPlan | null {
  if (!toolCalls || toolCalls.length === 0) return null;
  let focus: string | undefined;
  let items: ConsolidatedStepItem[] = [];
  const itemById = new Map<string, number>();

  for (const tc of toolCalls) {
    const lower = tc.name.trim().toLowerCase();
    if (!isStepOrFocusToolName(lower)) continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(tc.argsJson) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (typeof parsed["focus"] === "string" && parsed["focus"].trim()) {
      focus = parsed["focus"].trim();
    }
    if (lower === "update_focus") continue;

    if (lower === "update_steps" && Array.isArray(parsed["steps"])) {
      items = [];
      itemById.clear();
      parsed["steps"].forEach((raw, idx) => {
        if (!raw || typeof raw !== "object") return;
        const rec = raw as Record<string, unknown>;
        const title = typeof rec["title"] === "string" ? rec["title"].trim() : "";
        if (!title) return;
        const id = String(idx + 1);
        itemById.set(id, items.length);
        items.push({ id, content: title, status: normalizeStepStatus(rec["status"]) });
      });
      continue;
    }

    if ((lower === "todo_list" || lower === "todowrite") && Array.isArray(parsed["todos"])) {
      const merge = parsed["merge"] === true;
      if (!merge) {
        items = [];
        itemById.clear();
      }
      parsed["todos"].forEach((raw, idx) => {
        if (!raw || typeof raw !== "object") return;
        const rec = raw as Record<string, unknown>;
        const id = typeof rec["id"] === "string" && rec["id"].trim() ? rec["id"].trim() : String(idx + 1);
        const content = typeof rec["content"] === "string" ? rec["content"].trim() : "";
        const status = normalizeStepStatus(rec["status"]);
        const existingIdx = itemById.get(id);
        if (existingIdx !== undefined && items[existingIdx]) {
          items[existingIdx] = {
            id,
            content: content || items[existingIdx]!.content,
            status,
          };
        } else if (content) {
          itemById.set(id, items.length);
          items.push({ id, content, status });
        }
      });
    }
  }

  if (items.length === 0 && !focus) return null;
  return { ...(focus ? { focus } : {}), steps: items };
}

function StepStatusIcon({
  status,
  isRunning,
}: {
  readonly status: ConsolidatedStepItem["status"];
  readonly isRunning: boolean;
}) {
  if (status === "done") {
    return (
      <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-zenshi-fg-secondary" aria-hidden="true">
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M5.4 8.2L7.2 10L10.8 6.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (status === "failed") {
    return (
      <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-zenshi-danger" aria-hidden="true">
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 5v3.6M8 11h.01" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  if (status === "skipped") {
    return (
      <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-zenshi-muted opacity-65" aria-hidden="true">
        <circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" strokeWidth="1.1" strokeDasharray="3.3 2.7" />
      </svg>
    );
  }
  if (status === "in_progress" && isRunning) {
    return (
      <AgentPulseMatrix
        className="h-3.5 w-3.5 text-zenshi-fg-secondary"
        testId="status-loading-spinner"
      />
    );
  }
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

function formatWorkedDuration(ms: number, isZh: boolean): string {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return isZh ? `${sec}s` : `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (mins < 60) return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

export const ConsolidatedStepsHeaderAndCard = memo(function ConsolidatedStepsHeaderAndCard({
  plan,
  isRunning,
  durationMs,
  leadingControl,
}: {
  readonly plan: ConsolidatedTurnPlan;
  readonly isRunning: boolean;
  readonly durationMs: number;
  readonly leadingControl?: React.ReactNode;
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [planOpen, setPlanOpen] = useState(isRunning);
  const planCardRef = useRef<HTMLDivElement | null>(null);
  const prevIsRunningRef = useRef(isRunning);

  useEffect(() => {
    if (prevIsRunningRef.current !== isRunning) {
      prevIsRunningRef.current = isRunning;
      setPlanOpen(isRunning);
    }
  }, [isRunning]);

  useEffect(() => {
    if (!planOpen) return;
    const timer = setTimeout(() => {
      const card = planCardRef.current;
      if (!card || typeof card.scrollIntoView !== "function") return;
      card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, 220);
    return () => clearTimeout(timer);
  }, [planOpen]);

  const skippedCount = plan.steps.filter((s) => s.status === "skipped").length;
  const failedCount = plan.steps.filter((s) => s.status === "failed").length;
  const doneCount = plan.steps.filter((s) => s.status === "done").length;
  const totalCount = Math.max(0, plan.steps.length - skippedCount);
  const ratio = totalCount > 0 ? Math.min(1, doneCount / totalCount) : 0;
  const circ = 28.274;

  const progressText = [
    totalCount > 0 ? `${doneCount}/${totalCount} steps` : "",
    failedCount > 0 ? (isZh ? `${failedCount} 失败` : `${failedCount} failed`) : "",
    skippedCount > 0 ? (isZh ? `${skippedCount} 跳过` : `${skippedCount} skipped`) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="my-1.5" data-testid="step-plan-wrapper">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-normal text-zenshi-muted">
        {leadingControl !== undefined ? (
          leadingControl
        ) : isRunning && plan.focus ? (
          <span className="zenshi-shimmer-text truncate">
            <span className="shimmer-text-mask">
              <span className="shimmer-text-track">{plan.focus}</span>
            </span>
          </span>
        ) : (
          <span className="shrink-0 tabular-nums">
            {isRunning
              ? isZh
                ? "正在执行…"
                : "Working…"
              : isZh
                ? `已工作 ${formatWorkedDuration(durationMs, isZh)}`
                : `Worked for ${formatWorkedDuration(durationMs, isZh)}`}
          </span>
        )}

        {plan.steps.length > 0 ? (
          <button
            type="button"
            data-testid="step-plan-chip"
            aria-expanded={planOpen}
            onClick={() => setPlanOpen((v) => !v)}
            className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md pl-1 pr-1.5 text-sm font-normal tabular-nums transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none ${
              planOpen
                ? "text-zenshi-fg-secondary"
                : "text-zenshi-muted hover:text-zenshi-fg-secondary"
            }`}
          >
            <svg viewBox="0 0 14 14" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
              <circle
                cx="7"
                cy="7"
                r="4.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeDasharray={`${(ratio * circ).toFixed(2)} ${circ}`}
                transform="rotate(-90 7 7)"
              />
            </svg>
            <span>{progressText}</span>
          </button>
        ) : null}
      </div>

      {plan.steps.length > 0 ? (
        <div
          className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
            planOpen ? "mt-1.5 grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
          }`}
        >
          <div className="min-h-0 overflow-hidden">
            <div
              ref={planCardRef}
              data-testid="step-plan"
              className="rounded-xl border border-zenshi-border bg-zenshi-card px-3 py-2"
            >
              <ol
                aria-label={
                  isZh
                    ? `计划，已完成 ${doneCount} 步，共 ${totalCount} 步`
                    : `Plan, ${doneCount} of ${totalCount} steps done`
                }
                className="m-0 flex list-none flex-col gap-2 p-0 text-xs"
              >
                {plan.steps.map((step) => (
                  <li
                    key={step.id}
                    data-testid="step-plan-item"
                    data-status={step.status}
                    className="flex min-w-0 items-center gap-2.5"
                  >
                    <StepStatusIcon status={step.status} isRunning={isRunning} />
                    <span
                      className={
                        step.status === "skipped"
                          ? "min-w-0 truncate text-zenshi-muted line-through"
                          : step.status === "done"
                            ? "min-w-0 truncate text-zenshi-muted"
                            : "min-w-0 truncate text-zenshi-fg"
                      }
                    >
                      {step.content}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
});

interface ParsedTodoChecklistPayload {
  readonly focus?: string;
  readonly todos: readonly {
    readonly id: string;
    readonly content: string;
    readonly status: "pending" | "in_progress" | "completed" | "cancelled";
  }[];
}

function parseTodoToolCall(toolCall: ToolCallBlock): ParsedTodoChecklistPayload | null {
  const lower = toolCall.name.trim().toLowerCase();
  if (lower !== "todo_list" && lower !== "todowrite") return null;
  try {
    const parsed = JSON.parse(toolCall.argsJson) as Record<string, unknown>;
    if (!Array.isArray(parsed["todos"])) return null;
    const todos = parsed["todos"]
      .filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null)
      .map((item, idx) => ({
        id: typeof item["id"] === "string" ? item["id"] : String(idx + 1),
        content: typeof item["content"] === "string" ? item["content"] : "",
        status: (
          item["status"] === "in_progress" ||
          item["status"] === "completed" ||
          item["status"] === "cancelled"
            ? item["status"]
            : "pending"
        ) as "pending" | "in_progress" | "completed" | "cancelled",
      }))
      .filter((item) => item.content.length > 0);
    if (todos.length === 0) return null;
    return {
      ...(typeof parsed["focus"] === "string" && parsed["focus"].trim()
        ? { focus: parsed["focus"].trim() }
        : {}),
      todos,
    };
  } catch {
    return null;
  }
}

const InlineTodoChecklistCard = memo(function InlineTodoChecklistCard({
  payload,
  isRunning,
}: {
  readonly payload: ParsedTodoChecklistPayload;
  readonly isRunning: boolean;
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [open, setOpen] = useState(false);
  const completedCount = payload.todos.filter((t) => t.status === "completed").length;
  const activeItem = payload.todos.find((t) => t.status === "in_progress");
  const headerLabel =
    activeItem?.content ??
    payload.focus ??
    (isZh ? "任务进度清单" : "Task checklist");

  return (
    <div
      data-testid="inline-todo-checklist"
      className="my-1.5 overflow-hidden rounded-xl border border-zenshi-border bg-zenshi-card"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-8 w-full items-center justify-between gap-2 bg-[var(--zenshi-fill-subtle)] px-3 py-1.5 text-left text-xs transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 rounded-md bg-zenshi-card px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-zenshi-fg-secondary">
            {completedCount}/{payload.todos.length}
          </span>
          {isRunning || activeItem ? (
            <span className="zenshi-shimmer-text truncate font-medium text-zenshi-fg">
              <span className="shimmer-text-mask">
                <span className="shimmer-text-track">{headerLabel}</span>
              </span>
            </span>
          ) : (
            <span className="truncate font-medium text-zenshi-fg">{headerLabel}</span>
          )}
        </span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
        )}
      </button>

      <div
        className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
        }`}
      >
        <div className="min-h-0 overflow-hidden">
          <ul className="divide-y divide-zenshi-border px-3 py-1.5 text-xs">
            {payload.todos.map((item) => {
              const isDone = item.status === "completed";
              const isActive = item.status === "in_progress";
              return (
                <li
                  key={item.id}
                  className="group/todo flex items-center gap-2 py-1"
                >
                  {isDone ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-zenshi-success" aria-hidden="true" />
                  ) : isActive ? (
                    <AgentPulseMatrix className="h-3.5 w-3.5 text-zenshi-fg-secondary" />
                  ) : (
                    <span className="h-2 w-2 shrink-0 rounded-full border border-zenshi-border-strong" />
                  )}
                  <span
                    className={
                      isDone
                        ? "text-zenshi-muted line-through transition-colors duration-150 group-hover/todo:text-zenshi-fg-secondary group-hover/todo:no-underline"
                        : isActive
                          ? "font-medium text-zenshi-fg"
                          : "text-zenshi-fg-secondary"
                    }
                  >
                    {item.content}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
});

function formatCompactWholeTok(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${Number.isInteger(k) ? k : k >= 10 ? Math.round(k) : k.toFixed(1)}k`;
  }
  return String(tokens);
}

export function formatCompactionDoneLabel(
  status: Pick<SessionCompactionStatus, "tokensBefore" | "tokensAfter">,
  isZh: boolean,
): string {
  const base = isZh ? "已压缩上下文" : "Context compacted";
  if (status.tokensAfter === undefined) return base;
  if (status.tokensBefore !== undefined && status.tokensBefore > 0) {
    return `${base} · ${formatCompactWholeTok(status.tokensBefore)} → ${formatCompactWholeTok(status.tokensAfter)} tokens`;
  }
  return status.tokensAfter > 0 ? `${base} · ${formatCompactWholeTok(status.tokensAfter)} tokens` : base;
}

function CompactionResult({ status, onDismiss }: {
  readonly status: SessionCompactionStatus;
  readonly onDismiss?: (() => void) | undefined;
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const text = status.phase === "done"
    ? formatCompactionDoneLabel(status, isZh)
    : status.phase === "skipped"
      ? isZh ? "无需压缩，当前上下文尚未达到压缩阈值" : "No compaction needed — context is below the threshold"
      : status.error || (isZh ? "上下文压缩失败" : "Context compaction failed");
  return (
    <div role="status" data-testid="compaction-timeline-result" data-phase={status.phase}
      className="my-1 flex items-center gap-2 text-xs text-zenshi-muted">
      <span className={status.phase === "error" ? "break-words text-zenshi-danger" : undefined}>{text}</span>
      {onDismiss ? (
        <button
          type="button"
          data-testid="compaction-status-dismiss"
          onClick={onDismiss}
          aria-label={isZh ? "关闭压缩状态提示" : "Dismiss compaction status"}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export const CompactionStepRow = memo(function CompactionStepRow({
  compaction,
}: {
  readonly compaction: {
    readonly status: "running" | "done" | "cancelled" | "error";
    readonly reason?: "manual" | "auto" | "overflow";
    readonly summary?: string;
    readonly tokensBefore?: number;
    readonly tokensAfter?: number;
    readonly summaryVersion?: number;
    readonly customInstructions?: string;
  };
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [expanded, setExpanded] = useState(false);

  if (compaction.status === "running") {
    const liveLabel = isZh ? "正在压缩上下文…" : "Compacting conversation context…";
    return (
      <div role="status" className="my-1" data-testid="compaction-timeline-row" data-status="running">
        <div className="-ml-1.5 inline-flex min-h-7 items-center gap-1.5 px-1.5 text-xs text-zenshi-muted">
          <span className="zenshi-shimmer-text">
            <span className="shimmer-text-mask">
              <span className="shimmer-text-track">{liveLabel}</span>
            </span>
          </span>
        </div>
      </div>
    );
  }

  if (compaction.status === "cancelled") {
    const canceledLabel = isZh ? "压缩已中止" : "Compaction canceled";
    return (
      <div className="my-1" data-testid="compaction-timeline-row" data-status="cancelled">
        <div className="-ml-1.5 inline-flex min-h-7 items-center gap-1.5 px-1.5 text-xs text-zenshi-muted">
          <span>{canceledLabel}</span>
        </div>
      </div>
    );
  }

  if (compaction.status === "error") {
    const errorLabel = isZh ? "压缩未完成" : "Compaction failed";
    return (
      <div className="my-1" data-testid="compaction-timeline-row" data-status="error">
        <div className="-ml-1.5 inline-flex min-h-7 items-center gap-1.5 px-1.5 text-xs text-zenshi-muted">
          <span>{errorLabel}</span>
        </div>
      </div>
    );
  }

  const savedTokens =
    compaction.tokensBefore !== undefined && compaction.tokensAfter !== undefined
      ? Math.max(0, compaction.tokensBefore - compaction.tokensAfter)
      : 0;
  const savedLabel =
    savedTokens >= 1000
      ? `${(savedTokens / 1000).toFixed(1)}k`
      : savedTokens > 0
        ? String(savedTokens)
        : null;
  const titleText = isZh
    ? `上下文已压缩${compaction.summaryVersion ? ` (v${compaction.summaryVersion})` : ""}${savedLabel ? ` · 节省 ${savedLabel} tokens` : ""}`
    : `Context compacted${compaction.summaryVersion ? ` (v${compaction.summaryVersion})` : ""}${savedLabel ? ` · saved ${savedLabel} tokens` : ""}`;
  const hasSummary = Boolean(compaction.summary && compaction.summary.trim().length > 0);

  return (
    <div className="my-3" data-testid="compaction-timeline-row">
      <div className="flex items-center gap-3">
        <div className="h-px flex-1 bg-zenshi-border" />
        <button
          type="button"
          disabled={!hasSummary}
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={hasSummary ? expanded : undefined}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-zenshi-border bg-zenshi-surface px-3 text-[11px] tabular-nums text-zenshi-muted transition-colors duration-150 hover:border-zenshi-border-strong hover:text-zenshi-fg disabled:hover:border-zenshi-border motion-reduce:transition-none"
        >
          <span>{titleText}</span>
          {hasSummary ? (
            expanded ? (
              <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
            )
          ) : null}
        </button>
        <div className="h-px flex-1 bg-zenshi-border" />
      </div>

      {hasSummary ? (
        <div
          className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
            expanded ? "mt-2 grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
          }`}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="max-h-96 overflow-y-auto rounded-xl border border-zenshi-border bg-zenshi-surface px-3.5 py-2.5 whitespace-pre-wrap text-xs leading-relaxed text-zenshi-fg-secondary">
              {compaction.summary}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
});

const ToolCallCard = memo(function ToolCallCard({
  toolCall,
  sessionWorking = false,
  streamerMode = false,
  streamerTerms,
  streamerBlurOutputs = false,
  onOpenWorkspaceFile,
  onOpenAuxTab,
}: {
  readonly toolCall: ToolCallBlock;
  readonly sessionWorking?: boolean;
  readonly streamerMode?: boolean;
  readonly streamerTerms?: readonly string[];
  readonly streamerBlurOutputs?: boolean;
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
  readonly onOpenAuxTab?: (tab: "subagents" | "swarm") => void;
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const overrideKey = `tool:${toolCall.id}`;
  const isCancelledCall = isCancelledToolCall(toolCall);
  const isRealErrorCall = isRealToolError(toolCall);
  // Default collapsed for all settled tools (including error and cancelled calls);
  // users click to inspect details and their choice is preserved across session switches.
  const [expanded, setExpanded] = useState<boolean>(() =>
    toolExpandOverrides.has(overrideKey)
      ? Boolean(toolExpandOverrides.get(overrideKey))
      : false,
  );
  const [showFullOutput, setShowFullOutput] = useState(false);
  const [showAllParams, setShowAllParams] = useState(false);
  const outputId = useId();
  const outputPreRef = useRef<HTMLPreElement | null>(null);
  const [liveMs, setLiveMs] = useState(() => Math.max(0, Date.now() - toolCall.startedAt));

  const todoPayload = useMemo(() => parseTodoToolCall(toolCall), [toolCall]);
  const lowerToolName = toolCall.name.trim().toLowerCase();
  const isHiddenStepTool = isStepOrFocusToolName(lowerToolName);
  const subagentMeta = useMemo(() => {
    if (lowerToolName !== "invoke_subagent" && lowerToolName !== "subagent") return null;
    try {
      const obj = JSON.parse(toolCall.argsJson) as Record<string, unknown>;
      return {
        role: typeof obj["role"] === "string" ? obj["role"] : typeof obj["Role"] === "string" ? obj["Role"] : "Subagent",
        typeName:
          typeof obj["typeName"] === "string"
            ? obj["typeName"]
            : typeof obj["TypeName"] === "string"
              ? obj["TypeName"]
              : "",
        prompt:
          typeof obj["prompt"] === "string"
            ? obj["prompt"]
            : typeof obj["Prompt"] === "string"
              ? obj["Prompt"]
              : "",
      };
    } catch {
      return { role: "Subagent", typeName: "", prompt: "" };
    }
  }, [lowerToolName, toolCall.argsJson]);

  useEffect(() => {
    if (toolCall.status !== "running" || !sessionWorking) return;
    const timer = setInterval(() => {
      setLiveMs(Math.max(0, Date.now() - toolCall.startedAt));
    }, 500);
    return () => clearInterval(timer);
  }, [toolCall.status, toolCall.startedAt, sessionWorking]);

  useEffect(() => {
    if (expanded && toolCall.status === "running" && outputPreRef.current) {
      outputPreRef.current.scrollTop = outputPreRef.current.scrollHeight;
    }
  }, [expanded, toolCall.status, toolCall.output]);

  const { verb, target, summary } = useMemo(() => formatToolCallHeading(toolCall), [toolCall]);
  const diffStats = useMemo(() => countDiffChanges(toolCall.diff), [toolCall.diff]);
  const targetFilePath = useMemo(() => extractToolFilePath(toolCall), [toolCall]);

  const parsedParamRows = useMemo(() => {
    try {
      const obj = JSON.parse(toolCall.argsJson) as Record<string, unknown>;
      const labelDict = isZh ? HUMAN_PARAM_LABELS_ZH : HUMAN_PARAM_LABELS_EN;
      return Object.entries(obj)
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .map(([k, v]) => ({
          key: k,
          label: labelDict[k] ?? k,
          value: typeof v === "string" ? v : JSON.stringify(v),
        }));
    } catch {
      return [];
    }
  }, [isZh, toolCall.argsJson]);

  const isRunning = toolCall.status === "running" && sessionWorking;
  const { text: output, preview } = useMemo(
    () => prepareToolOutput(expanded && !subagentMeta ? toolCall.output : undefined, { isRunning, isZh, streamerMode }),
    [expanded, subagentMeta, toolCall.output, isRunning, isZh, streamerMode],
  );

  if (isHiddenStepTool || todoPayload) {
    return null;
  }

  if (subagentMeta) {
    const runningSub = toolCall.status === "running";
    const errSub = toolCall.status === "error";
    return (
      <div
        data-testid="inline-subagent-card"
        className="my-1 rounded-xl border border-zenshi-border bg-zenshi-card px-3 py-2 text-xs"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {runningSub ? (
              <AgentPulseMatrix className="h-3.5 w-3.5 text-zenshi-fg-secondary" />
            ) : errSub ? (
              <span className="h-2 w-2 shrink-0 rounded-full bg-zenshi-danger" />
            ) : (
              <Check className="h-3.5 w-3.5 shrink-0 text-zenshi-success" aria-hidden="true" />
            )}
            <span className="truncate font-medium text-zenshi-fg">{subagentMeta.role}</span>
            {subagentMeta.typeName ? (
              <span className="shrink-0 rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-zenshi-muted">
                {subagentMeta.typeName}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {onOpenAuxTab ? (
              <button
                type="button"
                data-testid="open-subagents-hint-btn"
                onClick={() => onOpenAuxTab("subagents")}
                className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-zenshi-primary hover:bg-[var(--zenshi-hover)]"
              >
                <span>{isZh ? "查看子智能体" : "View subagents"}</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
            >
              <span>{runningSub ? (isZh ? "运行中" : "Running") : errSub ? (isZh ? "失败" : "Error") : isZh ? "已完成" : "Done"}</span>
              {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            </button>
          </div>
        </div>
        {expanded ? (
          <div className="mt-2 space-y-1.5 border-t border-zenshi-border pt-2 text-[11px] text-zenshi-fg-secondary">
            {subagentMeta.prompt ? (
              <div className="line-clamp-3 whitespace-pre-wrap">
                {renderStreamerBlurText(
                  redactForStreamerMode(subagentMeta.prompt, streamerMode),
                  streamerMode,
                  streamerTerms,
                )}
              </div>
            ) : null}
            {toolCall.output ? (
              <pre
                className={`max-h-40 overflow-auto rounded-md bg-zenshi-bg px-2.5 py-1.5 font-mono text-[11px] text-zenshi-fg-secondary ${
                  streamerMode && streamerBlurOutputs ? "zenshi-streamer-blur !block" : ""
                }`}
                data-testid={streamerMode && streamerBlurOutputs ? "streamer-blur-block" : undefined}
              >
                {streamerMode && streamerBlurOutputs
                  ? redactForStreamerMode(toolCall.output, true)
                  : renderStreamerBlurText(
                      redactForStreamerMode(toolCall.output, streamerMode),
                      streamerMode,
                      streamerTerms,
                    )}
              </pre>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  const isInterrupted = isCancelledCall || (toolCall.status === "running" && !sessionWorking);
  const humanVerb = formatHumanToolVerb(verb, isRunning, isZh);

  const durationLabel =
    !isRunning && toolCall.durationMs !== undefined && toolCall.durationMs > 0
      ? toolCall.durationMs >= 1000
        ? `${(toolCall.durationMs / 1000).toFixed(1)}s`
        : `${toolCall.durationMs}ms`
      : isRunning && liveMs >= 2000
        ? `${Math.round(liveMs / 1000)}s`
        : null;

  const redactedTarget = target ? redactForStreamerMode(target, streamerMode) : target;
  const redactedSummary = summary ? redactForStreamerMode(summary, streamerMode) : undefined;
  const isCommandRow = verb === "Bash";
  const commandStatusPrefix = isCommandRow
    ? isRealErrorCall
      ? isZh
        ? "异常"
        : "Errored"
      : isInterrupted
        ? isZh
          ? "已取消"
          : "Canceled"
        : undefined
    : undefined;

  const visibleParams = showAllParams ? parsedParamRows : parsedParamRows.slice(0, 4);
  const displayedOutput = preview && !showFullOutput ? preview.text : output;
  const blurOutput = streamerMode && streamerBlurOutputs;
  const outputBlock = displayedOutput ? (
    <>
      <pre
        id={outputId}
        ref={outputPreRef}
        className={`max-h-56 overflow-auto px-2.5 py-2 font-mono text-[11px] text-zenshi-fg-secondary ${
          blurOutput ? "zenshi-streamer-blur !block" : ""
        }`}
        data-testid={blurOutput ? "streamer-blur-block" : "tool-output"}
      >
        {blurOutput ? displayedOutput : renderStreamerBlurText(displayedOutput, streamerMode, streamerTerms)}
      </pre>
      {preview ? (
        <button
          type="button"
          data-testid="tool-output-toggle"
          aria-controls={outputId}
          aria-expanded={showFullOutput}
          onClick={() => setShowFullOutput((value) => !value)}
          className="w-full border-t border-zenshi-border px-2.5 py-1 text-left text-[11px] text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zenshi-primary/40"
        >
          {showFullOutput
            ? isZh ? "收起" : "Show less"
            : isZh
              ? `展开全部 ${preview.lineCount} 行${isCommandRow ? "终端输出" : "输出"}`
              : `Show all ${preview.lineCount} output lines`}
        </button>
      ) : null}
    </>
  ) : null;

  return (
    <div className="my-0.5" data-testid="tool-call-card">
      <div className="group/tool -ml-1.5 flex min-h-7 w-full items-center justify-between gap-2 rounded-md px-1.5 py-0.5 text-xs transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none">
        <button
          type="button"
          data-testid="tool-call-toggle"
          onClick={() =>
            setExpanded((v) => {
              const next = !v;
              toolExpandOverrides.set(overrideKey, next);
              return next;
            })
          }
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          {isRealErrorCall ? (
            <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-zenshi-danger" />
          ) : null}

          {isCommandRow ? (
            isRunning ? (
              <span className="zenshi-shimmer-text truncate">
                <span className="shimmer-text-mask">
                  <span className="shimmer-text-track">
                    {redactedSummary || redactedTarget || (isZh ? "正在执行命令…" : "Running command…")}
                  </span>
                </span>
              </span>
            ) : (
              <>
                {commandStatusPrefix ? (
                  <span className="shrink-0 text-zenshi-muted">{commandStatusPrefix}</span>
                ) : null}
                {redactedSummary ? (
                  <span className="truncate text-zenshi-muted">
                    {renderStreamerBlurText(redactedSummary, streamerMode, streamerTerms)}
                  </span>
                ) : redactedTarget ? (
                  <span className="truncate font-mono text-zenshi-muted">
                    {renderStreamerBlurText(redactedTarget, streamerMode, streamerTerms)}
                  </span>
                ) : (
                  <span className="shrink-0 text-zenshi-muted">{humanVerb}</span>
                )}
              </>
            )
          ) : isRunning ? (
            <span className="zenshi-shimmer-text truncate">
              <span className="shimmer-text-mask">
                <span className="shimmer-text-track">
                  {humanVerb}
                  {redactedTarget ? ` ${redactedTarget}` : "…"}
                </span>
              </span>
            </span>
          ) : (
            <>
              <span className="shrink-0 text-zenshi-muted">{humanVerb}</span>
              {redactedTarget ? (
                <span className="truncate font-mono text-zenshi-fg-secondary">
                  {renderStreamerBlurText(redactedTarget, streamerMode, streamerTerms)}
                </span>
              ) : null}
            </>
          )}

          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zenshi-muted opacity-50 transition-opacity duration-150 group-hover/tool:opacity-90" aria-hidden="true" />
          )}
        </button>

        <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
          {(verb === "Swarm" || verb === "Subagent") && onOpenAuxTab ? (
            <button
              type="button"
              data-testid={verb === "Swarm" ? "open-swarm-hint-btn" : "open-subagents-hint-btn"}
              onClick={() => onOpenAuxTab(verb === "Swarm" ? "swarm" : "subagents")}
              className="inline-flex h-6 items-center gap-1 rounded-md px-2 font-sans text-[11px] font-medium text-zenshi-primary transition-colors hover:bg-[var(--zenshi-hover)]"
            >
              <span>
                {verb === "Swarm"
                  ? isZh
                    ? "查看蜂群"
                    : "View swarm"
                  : isZh
                    ? "查看子智能体"
                    : "View subagents"}
              </span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
          {targetFilePath && onOpenWorkspaceFile ? (
            <button
              type="button"
              onClick={() => onOpenWorkspaceFile(targetFilePath)}
              aria-label={isZh ? "打开文件" : "Open file"}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted opacity-0 transition-opacity duration-150 group-hover/tool:opacity-100 focus-visible:opacity-100 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
          {diffStats ? (
            <span className="inline-flex items-center gap-1">
              {diffStats.adds > 0 ? (
                <span className="text-zenshi-success">+{diffStats.adds}</span>
              ) : null}
              {diffStats.dels > 0 ? (
                <span className="text-zenshi-danger">-{diffStats.dels}</span>
              ) : null}
            </span>
          ) : null}
          {isRealErrorCall ? (
            <span className="font-sans font-medium text-zenshi-danger">
              {isZh ? "异常" : "error"}
            </span>
          ) : isInterrupted ? (
            <span className="font-sans text-zenshi-muted">
              {isZh ? "已停止" : "Stopped"}
            </span>
          ) : null}
        </span>
      </div>

      {expanded ? (
        <div className="mt-1 ml-1 space-y-1.5 border-l border-zenshi-border pl-3 pb-1 text-xs">
          {verb === "Bash" && redactedTarget ? (
            <div className="rounded-md border border-zenshi-border bg-zenshi-surface">
              <div className="flex items-center justify-between border-b border-zenshi-border px-2.5 py-1 font-mono text-[11px] text-zenshi-fg-secondary">
                <span className="truncate">
                  {redactedTarget.startsWith("$") ? redactedTarget : `$ ${redactedTarget}`}
                </span>
                {durationLabel ? <span className="shrink-0 text-zenshi-muted">{durationLabel}</span> : null}
              </div>
              {outputBlock}
            </div>
          ) : (
            <>
              {!toolCall.diff && visibleParams.length > 0 ? (
                <div className="rounded-md border border-zenshi-border bg-zenshi-surface px-2.5 py-1.5 text-[11px]">
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                    {visibleParams.map((p) => (
                      <Fragment key={p.key}>
                        <dt className="text-zenshi-muted">{p.label}</dt>
                        <dd className="truncate font-mono text-zenshi-fg-secondary">
                          {renderStreamerBlurText(
                            redactForStreamerMode(p.value, streamerMode),
                            streamerMode,
                            streamerTerms,
                          )}
                        </dd>
                      </Fragment>
                    ))}
                  </dl>
                  {parsedParamRows.length > 4 && !showAllParams ? (
                    <button
                      type="button"
                      onClick={() => setShowAllParams(true)}
                      className="mt-1 text-[11px] text-zenshi-primary hover:underline"
                    >
                      {isZh
                        ? `显示全部 ${parsedParamRows.length} 项参数`
                        : `Show all ${parsedParamRows.length} parameters`}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {toolCall.diff ? <InlineDiffView diff={toolCall.diff} /> : null}
              {outputBlock ? (
                <div className="overflow-hidden rounded-md bg-zenshi-surface">{outputBlock}</div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
});

const ARTIFACT_STACK_DEFAULT_VISIBLE = 5;

const ARTIFACT_IMAGE_EXT_SET = new Set([
  "png",
  "apng",
  "webp",
  "gif",
  "jpg",
  "jpeg",
  "bmp",
  "svg",
  "avif",
  "ico",
]);
const ARTIFACT_DATA_EXT_SET = new Set([
  "json",
  "jsonl",
  "yaml",
  "yml",
  "toml",
  "xml",
  "csv",
  "tsv",
  "sql",
  "xlsx",
  "xls",
]);
const ARTIFACT_CODE_EXT_SET = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "rs",
  "go",
  "java",
  "kt",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "css",
  "scss",
  "less",
  "sh",
  "ps1",
  "bat",
  "rb",
  "php",
  "swift",
  "vue",
  "svelte",
]);

function extractArtifactExtension(artifact: ArtifactSummary): string | null {
  const candidates = [artifact.path, artifact.title];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const base = candidate.split(/[\\/]/).pop() ?? "";
    const dotIdx = base.lastIndexOf(".");
    if (dotIdx > 0 && dotIdx < base.length - 1) {
      const ext = base.slice(dotIdx + 1).toLowerCase().replace(/[^a-z0-9]/g, "");
      if (ext && ext.length <= 8) return ext;
    }
  }
  return null;
}

function getArtifactVisualMeta(artifact: ArtifactSummary, isZh: boolean) {
  const ext = extractArtifactExtension(artifact);
  const isHtml = artifact.kind === "html" || ext === "html" || ext === "htm";
  if (isHtml) {
    return {
      Icon: Globe,
      iconBoxClass: "bg-[var(--zenshi-accent-soft)] text-zenshi-primary",
      typeLabel: isZh ? "网页" : "HTML",
      ext,
      isHtml: true,
    };
  }
  if (artifact.kind === "mermaid" || ext === "mmd" || ext === "mermaid") {
    return {
      Icon: Layers,
      iconBoxClass: "bg-[var(--zenshi-accent-soft)] text-zenshi-primary",
      typeLabel: isZh ? "图表" : "Mermaid",
      ext,
      isHtml: false,
    };
  }
  if (artifact.kind === "diff" || ext === "diff" || ext === "patch") {
    return {
      Icon: FileDiff,
      iconBoxClass: "bg-[var(--zenshi-warning-soft)] text-zenshi-warning",
      typeLabel: isZh ? "差异" : "Diff",
      ext,
      isHtml: false,
    };
  }
  if (ext && ARTIFACT_IMAGE_EXT_SET.has(ext)) {
    return {
      Icon: ImageIcon,
      iconBoxClass: "bg-[var(--zenshi-success-soft)] text-zenshi-success",
      typeLabel: isZh ? "图片" : "Image",
      ext,
      isHtml: false,
    };
  }
  if (ext && ARTIFACT_DATA_EXT_SET.has(ext)) {
    return {
      Icon: FileSpreadsheet,
      iconBoxClass: "bg-[var(--zenshi-warning-soft)] text-zenshi-warning",
      typeLabel: isZh ? "数据" : "Data",
      ext,
      isHtml: false,
    };
  }
  if (artifact.kind === "code" || (ext && ARTIFACT_CODE_EXT_SET.has(ext))) {
    return {
      Icon: FileCode2,
      iconBoxClass: "bg-[var(--zenshi-fill-subtle)] text-zenshi-fg-secondary",
      typeLabel: isZh ? "代码" : "Code",
      ext,
      isHtml: false,
    };
  }
  return {
    Icon: FileText,
    iconBoxClass: "bg-[var(--zenshi-fill-subtle)] text-zenshi-fg-secondary",
    typeLabel: artifact.kind === "markdown" ? "Markdown" : isZh ? "文档" : "Document",
    ext,
    isHtml: false,
  };
}

function toLocalFileUrl(filePath: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(filePath)) return filePath;
  const normalized = filePath.replace(/\\/g, "/");
  if (/^[a-zA-Z]:\//.test(normalized)) {
    return `file:///${encodeURI(normalized)}`;
  }
  return `file://${normalized.startsWith("/") ? "" : "/"}${encodeURI(normalized)}`;
}

type ArtifactChanges = { readonly adds: number; readonly dels: number };

function artifactPathKey(path: string, cwd?: string) {
  const full = cwd && !/^(?:[a-z]:)?[\\/]/i.test(path) ? `${cwd}/${path}` : path;
  const normalized = full.replace(/\\/g, "/").replace(/\/\.\//g, "/").replace(/\/{2,}/g, "/");
  return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized;
}

// Match completed edits by path, never basename or line counts from source files.
function artifactChanges(artifacts: readonly ArtifactSummary[], calls?: readonly ToolCallBlock[], cwd?: string) {
  const byPath = new Map<string, ArtifactChanges>();
  for (const call of calls ?? []) {
    if (call.status !== "done" || !call.diff) continue;
    const path = extractToolFilePath(call);
    if (!path) continue;
    const stats = countDiffChanges(call.diff);
    if (!stats) continue;
    const key = artifactPathKey(path, cwd);
    const prev = byPath.get(key);
    byPath.set(key, { adds: (prev?.adds ?? 0) + stats.adds, dels: (prev?.dels ?? 0) + stats.dels });
  }
  const rows = new Map<string, ArtifactChanges>();
  let adds = 0;
  let dels = 0;
  for (const art of artifacts) {
    const stats = (art.path ? byPath.get(artifactPathKey(art.path, cwd)) : undefined) ??
      (art.kind === "diff" ? countDiffChanges(art.content) : null);
    if (!stats) continue;
    rows.set(art.id, stats);
    adds += stats.adds;
    dels += stats.dels;
  }
  return { rows, total: rows.size ? { adds, dels } : undefined };
}

function ArtifactStats({ stats }: { readonly stats?: ArtifactChanges }) {
  if (!stats) return null;
  return (
    <span className="inline-flex shrink-0 gap-1.5 font-mono text-[11px] zenshi-tabular">
      {stats.adds > 0 ? <span className="text-zenshi-success">+{stats.adds}</span> : null}
      {stats.dels > 0 ? <span className="text-zenshi-danger">-{stats.dels}</span> : null}
    </span>
  );
}

const resourceMenuItemClass = "flex min-h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none";

const ResourceCard = memo(function ResourceCard({
  artifact,
  stats,
  streamerMode,
  stacked = false,
  onOpen,
  onOpenWorkspaceFile,
  onOpenExternalUrl,
}: {
  readonly artifact: ArtifactSummary;
  readonly stats?: ArtifactChanges;
  readonly streamerMode?: boolean;
  readonly stacked?: boolean;
  readonly onOpen: (artifact: ArtifactSummary) => void;
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [menuFocus, setMenuFocus] = useState<"first" | "last" | null>(null);
  const menuOpen = menuFocus !== null;
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [copiedField, setCopiedField] = useState<"path" | "content" | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const meta = useMemo(() => getArtifactVisualMeta(artifact, isZh), [artifact, isZh]);
  const { Icon } = meta;
  const parts = streamerMode ? [] : (artifact.path || artifact.title).split(/[\\/]/);
  const name = streamerMode ? (isZh ? "文件" : "File") : parts.pop() || artifact.title;
  const parent = parts.pop();
  const label = parent ? `${parent}/${name}` : name;

  useLayoutEffect(() => {
    if (!menuFocus || !triggerRef.current || !menuRef.current) return;
    const unmount = mountArtifactMenu(triggerRef.current, menuRef.current, menuFocus, () => setMenuFocus(null));
    return () => {
      unmount();
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, [menuFocus]);

  const flashCopied = (field: "path" | "content", text: string) => {
    const menu = menuRef.current;
    void copyTextToClipboard(text).then((ok) => {
      if (!ok || !menu || menuRef.current !== menu) return;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      setCopiedField(field);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        if (menu.contains(document.activeElement)) triggerRef.current?.focus({ preventScroll: true });
        setMenuFocus(null);
      }, 900);
    });
  };

  return (
    <div
      data-testid={stacked ? "file-card-stack-row" : "resource-card"}
      className={`group/row relative flex min-h-9 w-full min-w-0 items-center gap-2 px-2.5 py-1 transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none ${
        stacked ? "last:rounded-xl last:rounded-t-none" : "rounded-xl border border-zenshi-border bg-zenshi-card hover:border-zenshi-border-strong"
      }`}
    >
      <button
        type="button"
        onClick={() => onOpen(artifact)}
        title={label}
        className="flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
      >
        <span
          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${meta.iconBoxClass}`}
          aria-hidden="true"
        >
          <Icon className="h-4 w-4" />
        </span>
        <span className="flex min-w-0 flex-1 items-baseline whitespace-nowrap text-[13px] leading-5">
          {parent ? <span className="max-w-[40%] truncate text-zenshi-muted">{parent}/</span> : null}
          <span className="truncate font-medium text-zenshi-fg">{name}</span>
        </span>
        <ArtifactStats stats={stats} />
      </button>

      <div className="relative flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={() => onOpen(artifact)}
          aria-label={isZh ? `打开 ${label}` : `Open ${label}`}
          title={`${isZh ? "预览" : "Preview"} · ${meta.typeLabel}`}
          className={`inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted outline-none transition-all duration-150 ease-out hover:bg-[var(--zenshi-fill-muted)] hover:text-zenshi-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
            menuOpen ? "opacity-100" : "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100"
          }`}
        >
          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          ref={triggerRef}
          id={`${menuId}-trigger`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? menuId : undefined}
          aria-label={isZh ? `${label} 更多操作` : `More actions for ${label}`}
          data-testid="resource-card-menu-btn"
          onClick={(e) => {
            e.stopPropagation();
            setCopiedField(null);
            setMenuFocus(menuOpen ? null : "first");
          }}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            e.stopPropagation();
            setCopiedField(null);
            setMenuFocus(e.key === "ArrowUp" ? "last" : "first");
          }}
          className={`inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted outline-none transition-all duration-150 ease-out hover:bg-[var(--zenshi-fill-muted)] hover:text-zenshi-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
            menuOpen ? "opacity-100 bg-[var(--zenshi-fill-muted)] text-zenshi-fg" : "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100"
          }`}
        >
          <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        {menuOpen ? (
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            popover="manual"
            aria-labelledby={`${menuId}-trigger`}
            data-testid="resource-card-menu"
            onClick={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
            className="zenshi-no-drag fixed inset-auto z-40 m-0 w-max overflow-y-auto overscroll-contain rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1 text-xs [overflow-wrap:anywhere] shadow-[var(--zenshi-shadow-md)]"
          >
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setMenuFocus(null);
                onOpen(artifact);
              }}
              className={resourceMenuItemClass}
            >
              <Eye className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
              <span>{isZh ? "预览" : "Preview"}</span>
            </button>

            {meta.isHtml ? (
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  setMenuFocus(null);
                  if (artifact.path && onOpenExternalUrl) {
                    onOpenExternalUrl(toLocalFileUrl(artifact.path));
                  } else {
                    onOpen(artifact);
                  }
                }}
                className={resourceMenuItemClass}
              >
                <ExternalLink className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                <span>{isZh ? "在浏览器中打开" : "Open in browser"}</span>
              </button>
            ) : null}

            {artifact.path && onOpenWorkspaceFile ? (
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  setMenuFocus(null);
                  onOpenWorkspaceFile(artifact.path!);
                }}
                className={resourceMenuItemClass}
              >
                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                <span>{isZh ? "在编辑器中查看源码" : "View source in editor"}</span>
              </button>
            ) : null}

            {artifact.path ? (
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => flashCopied("path", artifact.path!)}
                className={resourceMenuItemClass}
              >
                {copiedField === "path" ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-zenshi-success" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                )}
                <span>
                  {copiedField === "path"
                    ? isZh ? "已复制路径" : "Path copied"
                    : isZh ? "复制路径" : "Copy path"}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => flashCopied("content", artifact.content)}
              className={resourceMenuItemClass}
            >
              {copiedField === "content" ? (
                <Check className="h-3.5 w-3.5 shrink-0 text-zenshi-success" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
              )}
              <span>
                {copiedField === "content"
                  ? isZh ? "已复制内容" : "Content copied"
                  : isZh ? "复制内容" : "Copy content"}
              </span>
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
});

export const ArtifactCardStack = memo(function ArtifactCardStack({
  artifacts,
  toolCalls,
  sessionCwd,
  streamerMode = false,
  onOpen,
  onOpenWorkspaceFile,
  onOpenExternalUrl,
}: {
  readonly artifacts: readonly ArtifactSummary[];
  readonly toolCalls?: readonly ToolCallBlock[];
  readonly sessionCwd?: string;
  readonly streamerMode?: boolean;
  readonly onOpen: (artifact: ArtifactSummary) => void;
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const changes = useMemo(() => artifactChanges(artifacts, toolCalls, sessionCwd), [artifacts, toolCalls, sessionCwd]);

  if (artifacts.length === 0) return null;

  if (artifacts.length === 1) {
    return (
      <div className="w-full min-w-0 pt-2">
        <ResourceCard
          artifact={artifacts[0]!}
          streamerMode={streamerMode}
          stats={changes.total}
          onOpen={onOpen}
          {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})}
          {...(onOpenExternalUrl ? { onOpenExternalUrl } : {})}
        />
      </div>
    );
  }

  const overflowCount = Math.max(0, artifacts.length - ARTIFACT_STACK_DEFAULT_VISIBLE);
  const visibleArtifacts =
    expanded || overflowCount === 0
      ? artifacts
      : artifacts.slice(0, ARTIFACT_STACK_DEFAULT_VISIBLE);

  return (
    <div className="w-full min-w-0 pt-2">
      <div
        role="group"
        aria-label={isZh ? `文件 (${artifacts.length})` : `Files (${artifacts.length})`}
        data-testid="file-card-stack"
        className="w-full min-w-0 divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card"
      >
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((prev) => !prev)}
          className="flex h-8 w-full items-center gap-2 rounded-xl rounded-b-none px-3 text-xs font-medium text-zenshi-fg-secondary outline-none last:rounded-b-xl hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
        >
          <ChevronRight className={`h-3.5 w-3.5 ${collapsed ? "" : "rotate-90"}`} aria-hidden="true" />
          <span>{isZh ? `${artifacts.length} 个文件` : `${artifacts.length} files`}</span>
          <ArtifactStats stats={changes.total} />
        </button>
        {!collapsed && visibleArtifacts.map((art) => (
          <ResourceCard
            key={art.id}
            artifact={art}
            streamerMode={streamerMode}
            stats={changes.rows.get(art.id)}
            stacked={true}
            onOpen={onOpen}
            {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})}
            {...(onOpenExternalUrl ? { onOpenExternalUrl } : {})}
          />
        ))}
        {!collapsed && overflowCount > 0 ? (
          <button
            type="button"
            data-testid="file-card-stack-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="flex h-9 w-full items-center justify-center gap-1.5 rounded-xl rounded-t-none px-3 text-xs font-medium text-zenshi-muted outline-none transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
          >
            {expanded ? (
              <>
                <span>{isZh ? "收起" : "Show less"}</span>
                <ChevronDown className="h-3.5 w-3.5 rotate-180" aria-hidden="true" />
              </>
            ) : (
              <>
                <span>
                  {isZh ? `还有 ${overflowCount} 个文件` : `${overflowCount} more ${overflowCount === 1 ? "file" : "files"}`}
                </span>
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              </>
            )}
          </button>
        ) : null}
      </div>
    </div>
  );
});

export function PendingApprovalBanner({
  item,
  onRespond,
}: {
  readonly item: PendingToolApprovalItem;
  readonly onRespond: (requestId: string, decision: ApprovalDecisionType) => void;
}) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const parsedArgs = useMemo(() => {
    try {
      return JSON.parse(item.argsJson) as Record<string, unknown>;
    } catch {
      return null;
    }
  }, [item.argsJson]);

  const isExitPlanMode = item.toolName === "exit_plan_mode";
  const planSummaryText =
    isExitPlanMode && typeof parsedArgs?.["planSummary"] === "string"
      ? parsedArgs["planSummary"]
      : isExitPlanMode && typeof parsedArgs?.["plan"] === "string"
        ? parsedArgs["plan"]
        : null;
  const shellCommand =
    item.toolName === "bash" && typeof parsedArgs?.["command"] === "string"
      ? parsedArgs["command"]
      : null;
  const targetPath =
    typeof parsedArgs?.["path"] === "string" ? parsedArgs["path"] : null;

  if (isExitPlanMode && planSummaryText) {
    return (
      <div
        className="rounded-xl border border-zenshi-border-strong bg-zenshi-card p-3 text-xs"
        data-testid="plan-approval-card"
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-zenshi-fg">
            <FileText className="h-4 w-4 text-zenshi-primary" aria-hidden="true" />
            <span>{isZh ? "实施计划已就绪，请审批" : "Plan ready for review"}</span>
          </span>
        </div>
        <div className="max-h-72 overflow-y-auto border-y border-zenshi-border bg-zenshi-bg px-3 py-2.5 text-xs leading-relaxed text-zenshi-fg">
          <MarkdownBody
            content={planSummaryText}
            messageId={`plan-${item.requestId}`}
            resolvedTheme="light"
            onOpenArtifact={() => {}}
          />
        </div>
        <div className="mt-3 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => onRespond(item.requestId, "decline")}
            className="rounded-md border border-zenshi-border px-3 py-1.5 text-xs font-medium text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
          >
            {isZh ? "退回修改" : "Revise Plan"}
          </button>
          <button
            type="button"
            data-testid="plan-proceed-btn"
            onClick={() => onRespond(item.requestId, "accept")}
            className="rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors duration-150"
            style={{
              backgroundColor: "var(--zenshi-primary)",
              color: "var(--zenshi-primary-fg)",
            }}
          >
            {isZh ? "批准计划并继续执行" : "Proceed with Plan"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="rounded-2xl border border-zenshi-border-strong bg-zenshi-surface p-2.5 text-xs"
      data-testid="tool-approval-card"
    >
      {item.peerTask && (
        <div className="mb-1.5 truncate text-xs text-zenshi-fg-secondary" data-testid="peer-approval-recipient" data-privacy="sensitive">
          {isZh ? "执行会话" : "Receiving conversation"} · {item.peerTask.recipientTitle} · {item.sessionId.slice(-6)}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5 break-all font-semibold text-zenshi-fg">
          <ShieldAlert className="h-3.5 w-3.5 text-zenshi-warning" aria-hidden="true" />
          <span>{t("approval.required")}:</span>
          <span className="font-mono text-zenshi-primary">{item.toolName}</span>
          {targetPath ? (
            <span className="font-mono font-normal text-zenshi-fg-secondary">{targetPath}</span>
          ) : null}
        </span>
        <span className="truncate font-mono text-[11px] text-zenshi-muted">{item.cwd}</span>
      </div>

      {item.externalDesktopInput && (
        <p className="mt-2 text-xs leading-relaxed text-zenshi-warning">
          {isZh ? "此命令可能通过外部脚本控制鼠标或键盘。“立即停止”和 Esc 无法保证终止脚本。" : item.reason}
        </p>
      )}
      {item.previewDiff ? (
        <InlineDiffView diff={item.previewDiff} />
      ) : shellCommand ? (
        <pre className="mt-2 max-h-36 overflow-auto rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 py-2 font-mono text-xs text-zenshi-fg">
          {`$ ${shellCommand}`}
        </pre>
      ) : (
        <pre className="mt-2 max-h-32 overflow-auto rounded-md border border-zenshi-border bg-zenshi-bg p-2 font-mono text-[11px] text-zenshi-fg-secondary">
          {item.argsJson}
        </pre>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-zenshi-muted">
          {item.peerTask ? (isZh ? "仅本次操作" : "This operation only") : item.approvalScopeLabel
            ? `Covers: ${item.approvalScopeLabel}`
            : `Scope: ${item.toolName}`}
        </span>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => onRespond(item.requestId, "decline")}
            className="rounded-md border border-zenshi-border px-3 py-1 text-xs font-medium text-zenshi-danger transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-danger-soft)]"
          >
            {t("approval.decline")}
          </button>
          {!item.oneTimeOnly && <button
            type="button"
            onClick={() => onRespond(item.requestId, "acceptForSession")}
            className="rounded-md border border-zenshi-border px-3 py-1 text-xs font-medium text-zenshi-fg transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)]"
          >
            {item.approvalScopeLabel
              ? t("approval.allowScope", { scope: item.approvalScopeLabel })
              : t("approval.allowSession")}
          </button>}
          <button
            type="button"
            onClick={() => onRespond(item.requestId, "accept")}
            className="rounded-md px-3 py-1 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none"
            style={{
              backgroundColor: "var(--zenshi-primary)",
              color: "var(--zenshi-primary-fg)",
            }}
          >
            {item.peerTask ? (isZh ? "允许一次" : "Allow once") : t("approval.approve")}
          </button>
        </div>
      </div>
    </div>
  );
}

function PendingQuestionCard({
  item,
  onRespond,
}: {
  readonly item: PendingQuestionRequest;
  readonly onRespond: (
    requestId: string,
    answers: Readonly<Record<string, readonly string[]>>,
  ) => void;
}) {
  const { t, locale } = useI18n();
  const [selected, setSelected] = useState<Record<string, string[]>>(() => {
    const init: Record<string, string[]> = {};
    for (const q of item.questions) {
      if (q.options[0]) init[q.id] = [q.options[0]];
    }
    return init;
  });
  const [customNotes, setCustomNotes] = useState<Record<string, string>>({});
  const [writeInActive, setWriteInActive] = useState<Record<string, boolean>>({});

  const toggleOption = (qId: string, opt: string, multi: boolean): void => {
    if (!multi) {
      setWriteInActive((prev) => ({ ...prev, [qId]: false }));
      setSelected((prev) => ({ ...prev, [qId]: [opt] }));
      return;
    }
    setSelected((prev) => {
      const cur = prev[qId] ?? [];
      const next = cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt];
      return { ...prev, [qId]: next };
    });
  };

  const handleSubmit = (): void => {
    const finalAnswers: Record<string, readonly string[]> = {};
    for (const q of item.questions) {
      const isMulti = Boolean(q.multiSelect);
      const note = (customNotes[q.id] ?? "").trim();
      if (!isMulti && writeInActive[q.id] && note) {
        // Single-select write-in replaces preset radio selection cleanly
        finalAnswers[q.id] = [note];
      } else {
        const list = [...(selected[q.id] ?? [])];
        if (isMulti && note) list.push(note);
        finalAnswers[q.id] = list;
      }
    }
    onRespond(item.requestId, finalAnswers);
  };

  const parseRecommendedPrefix = (
    rawOpt: string,
  ): { readonly cleanLabel: string; readonly isRecommended: boolean } => {
    const match = /^\s*(?:\(Recommended\)|（推荐）|\[Recommended\])\s*/i.exec(rawOpt);
    if (!match) return { cleanLabel: rawOpt, isRecommended: false };
    return {
      cleanLabel: rawOpt.slice(match[0].length).trim() || rawOpt,
      isRecommended: true,
    };
  };

  return (
    <div
      className="rounded-2xl border border-zenshi-border-strong bg-zenshi-card p-2.5 text-xs"
      data-testid="structured-question-card"
    >
      <div className="divide-y divide-zenshi-border">
        {item.questions.map((q) => {
          const isMulti = Boolean(q.multiSelect);
          const picked = selected[q.id] ?? [];
          const isCustomSelected = Boolean(writeInActive[q.id]);
          const noteVal = customNotes[q.id] ?? "";

          return (
            <div key={q.id} className="py-2.5 first:pt-0 last:pb-0">
              <div className="mb-2 text-[13px] font-medium text-zenshi-fg">{q.question}</div>
              <div
                role={isMulti ? "group" : "radiogroup"}
                aria-label={q.question}
                className="flex flex-col gap-1"
              >
                {q.options.map((opt, idx) => {
                  const isActive =
                    (!isCustomSelected || isMulti) && picked.includes(opt);
                  const { cleanLabel, isRecommended } = parseRecommendedPrefix(opt);
                  const keyBadge = idx < 9 ? String(idx + 1) : String.fromCharCode(65 + idx - 9);

                  return (
                    <button
                      key={opt}
                      type="button"
                      role={isMulti ? "checkbox" : "radio"}
                      aria-checked={isActive}
                      onClick={() => toggleOption(q.id, opt, isMulti)}
                      className={`flex w-full items-center justify-between gap-2.5 rounded-md border px-2.5 py-2 text-left text-xs transition-colors duration-150 motion-reduce:transition-none ${
                        isActive
                          ? "border-zenshi-border-strong bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                          : "border-transparent bg-[var(--zenshi-fill-subtle)] text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-md bg-zenshi-card font-mono text-[11px] tabular-nums text-zenshi-muted">
                          {keyBadge}
                        </span>
                        <span className="break-words">{cleanLabel}</span>
                        {isRecommended ? (
                          <span className="shrink-0 rounded-full bg-zenshi-card px-1.5 py-0.5 text-[11px] text-zenshi-muted">
                            {t("question.recommended")}
                          </span>
                        ) : null}
                      </span>
                      {isActive ? (
                        <Check className="h-3.5 w-3.5 shrink-0 text-zenshi-fg" aria-hidden="true" />
                      ) : null}
                    </button>
                  );
                })}

                {/* Integrated Write-in Option Row (`__write_in__`) */}
                <div
                  data-testid="ask-question-writein"
                  className={`flex items-center gap-2 rounded-md border px-2.5 py-1.5 transition-colors duration-150 motion-reduce:transition-none ${
                    isCustomSelected
                      ? "border-zenshi-border-strong bg-[var(--zenshi-fill-muted)]"
                      : "border-zenshi-border bg-zenshi-bg"
                  }`}
                >
                  <input
                    type="text"
                    value={noteVal}
                    onFocus={() => {
                      if (!isMulti && noteVal.trim().length > 0) {
                        setWriteInActive((prev) => ({ ...prev, [q.id]: true }));
                      }
                    }}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCustomNotes((prev) => ({ ...prev, [q.id]: val }));
                      setWriteInActive((prev) => ({
                        ...prev,
                        [q.id]: val.trim().length > 0,
                      }));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        handleSubmit();
                      }
                    }}
                    placeholder={t("question.customPlaceholder")}
                    aria-label={t("question.customPlaceholder")}
                    className="zenshi-bare-input h-6 w-full bg-transparent text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-3 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => onRespond(item.requestId, {})}
          className="rounded-md border border-zenshi-border px-3 py-1 text-xs font-medium text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
        >
          {t("question.skip")}
        </button>
        <button
          type="button"
          onClick={handleSubmit}
          className="rounded-md bg-zenshi-primary px-3 py-1 text-xs font-medium text-zenshi-primary-fg transition-opacity duration-150 hover:opacity-90 motion-reduce:transition-none"
        >
          {t("question.submit")}
        </button>
      </div>
    </div>
  );
}

const ChatMessageRow = memo(function ChatMessageRow({
  sessionId,
  msg,
  isActiveStreaming,
  isLatestMessage,
  copied,
  resolvedTheme,
  sessionCwd,
  onCopy,
  onFork,
  onRevert,
  canRevert = true,
  onRetry,
  onContinueTurn,
  onConfigureEndpoints,
  onEdit,
  onOpenArtifact,
  onOpenChangesPane,
  onOpenAuxTab,
  onOpenWorkspaceFile,
  onOpenExternalUrl,
  onReadWorkspaceFile,
  onInspectAttachment,
  streamChoreography = true,
  keepWorkCollapsed = false,
  reducedMotion = false,
  streamerMode = false,
  streamerTerms,
  streamerBlurOutputs = false,
}: {
  readonly sessionId: string;
  readonly msg: ChatMessageItem;
  readonly isActiveStreaming: boolean;
  readonly isLatestMessage: boolean;
  readonly copied: boolean;
  readonly resolvedTheme: ResolvedTheme;
  readonly sessionCwd?: string;
  readonly onCopy: (msg: ChatMessageItem) => void;
  readonly onFork: (messageId: string) => void;
  readonly onRevert?: (messageId: string) => void;
  readonly canRevert?: boolean;
  readonly onRetry?: (messageId: string) => void;
  readonly onContinueTurn?: () => void;
  readonly onConfigureEndpoints?: () => void;
  readonly onEdit?: (messageId: string, newContent: string) => void;
  readonly onOpenArtifact: (artifact: ArtifactSummary) => void;
  readonly onOpenChangesPane?: () => void;
  readonly onOpenAuxTab?: (tab: "subagents" | "swarm") => void;
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onReadWorkspaceFile?: (filePath: string) => Promise<string | null>;
  readonly onInspectAttachment?: (att: ConversationAttachment) => void;
  readonly streamChoreography?: boolean;
  readonly keepWorkCollapsed?: boolean;
  readonly reducedMotion?: boolean;
  readonly streamerMode?: boolean;
  readonly streamerTerms?: readonly string[];
  readonly streamerBlurOutputs?: boolean;
}) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const isUser = msg.role === "user";
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(msg.content);
  const [userPromptExpanded, setUserPromptExpanded] = useState(false);
  const [userPromptNeedsClamp, setUserPromptNeedsClamp] = useState(false);
  const workSummaryKey = JSON.stringify([sessionId, msg.id]);
  const [workSummaryExpanded, setWorkSummaryExpanded] = useState<boolean>(() =>
    expandedWorkSummaries.has(workSummaryKey),
  );
  const [liveWorkNowMs, setLiveWorkNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!isActiveStreaming || isUser) return;
    setLiveWorkNowMs(Date.now());
    const id = setInterval(() => setLiveWorkNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isActiveStreaming, isUser]);
  const userTextRef = useRef<HTMLParagraphElement | null>(null);
  const streamProseRef = useRef<HTMLDivElement | null>(null);
  const prevStreamLenRef = useRef<number>(msg.content.length);

  useLayoutEffect(() => {
    if (!isUser || editing || !userTextRef.current) return;
    setUserPromptNeedsClamp(userTextRef.current.scrollHeight > 300);
  }, [isUser, editing, msg.content]);

  // Zero-Reflow W3C `CSS.highlights` 4-Step Streaming Token Ink Fade (`240ms`, 0 wrapper nodes)
  useEffect(() => {
    const cssAny = (typeof CSS !== "undefined" ? CSS : null) as
      | (typeof CSS & {
          highlights?: {
            set: (name: string, highlight: unknown) => void;
            delete: (name: string) => void;
          };
        })
      | null;
    const HighlightCtor = (
      typeof window !== "undefined"
        ? (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
        : undefined
    );

    if (
      !isActiveStreaming ||
      !streamChoreography ||
      reducedMotion ||
      !cssAny?.highlights ||
      !HighlightCtor ||
      !streamProseRef.current
    ) {
      prevStreamLenRef.current = msg.content.length;
      return;
    }

    const addedChars = msg.content.length - prevStreamLenRef.current;
    prevStreamLenRef.current = msg.content.length;
    if (addedChars <= 0) return;

    // Locate the tail text node inside the streaming prose container
    const walker = document.createTreeWalker(streamProseRef.current, NodeFilter.SHOW_TEXT);
    let lastText: Text | null = null;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if ((node.nodeValue ?? "").trim().length > 0) {
        lastText = node;
      }
    }
    if (!lastText || !lastText.nodeValue) return;

    const len = lastText.nodeValue.length;
    const sliceLen = Math.min(len, Math.max(1, addedChars));
    const range = document.createRange();
    try {
      range.setStart(lastText, Math.max(0, len - sliceLen));
      range.setEnd(lastText, len);
    } catch {
      return;
    }

    const buckets = [
      "zenshi-stream-0",
      "zenshi-stream-1",
      "zenshi-stream-2",
      "zenshi-stream-3",
    ] as const;
    let step = 0;
    cssAny.highlights.set(buckets[0], new HighlightCtor(range));
    const timer = setInterval(() => {
      cssAny.highlights?.delete(buckets[step]!);
      step += 1;
      if (step < buckets.length) {
        cssAny.highlights?.set(buckets[step]!, new HighlightCtor(range));
      } else {
        clearInterval(timer);
      }
    }, 60);

    return () => {
      clearInterval(timer);
      for (const b of buckets) {
        cssAny.highlights?.delete(b);
      }
    };
  }, [isActiveStreaming, streamChoreography, reducedMotion, msg.content]);

  if (msg.role === "system" && msg.compaction) {
    return msg.compaction.status === "running" ? null : <CompactionStepRow compaction={msg.compaction} />;
  }

  return (
    <article
      id={`zenshi-msg-${msg.id}`}
      data-message-role={msg.role}
      className={`group zenshi-arrive ${!isUser && !isActiveStreaming ? "zenshi-settled-turn" : ""}`}
      aria-label={isUser ? "User message" : "Assistant response"}
    >
      {isUser ? (
        <div className="flex flex-col items-end gap-1">
          <div
            data-testid="user-message-bubble"
            className={
              editing
                ? "w-full max-w-[92%] rounded-2xl border border-zenshi-border-strong bg-zenshi-card p-2.5 text-sm text-zenshi-fg shadow-[var(--zenshi-shadow-sm)]"
                : "max-w-[85%] rounded-2xl px-4 py-2.5 text-sm text-zenshi-fg"
            }
            style={editing ? undefined : { backgroundColor: "var(--zenshi-user-bubble-bg)" }}
          >
            {msg.attachments && msg.attachments.length > 0 ? (
              <div className="mb-2 flex flex-wrap gap-2">
                {msg.attachments.map((att) =>
                  att.kind === "image" && att.previewDataUrl ? (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() => onInspectAttachment?.(att)}
                      aria-label={att.name}
                      className="overflow-hidden rounded-md border border-zenshi-border transition-opacity duration-150 hover:opacity-90 motion-reduce:transition-none"
                    >
                      <img
                        src={att.previewDataUrl}
                        alt={att.name}
                        className="h-14 w-14 object-cover"
                      />
                    </button>
                  ) : (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() => {
                        if (att.path && !att.textContent && onOpenWorkspaceFile) {
                          onOpenWorkspaceFile(att.path);
                        } else {
                          onInspectAttachment?.(att);
                        }
                      }}
                      className="inline-flex min-h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-card px-2 py-0.5 text-[11px] text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      <Paperclip className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{att.name}</span>
                    </button>
                  ),
                )}
              </div>
            ) : null}
            {editing && onEdit ? (
              <form
                data-testid="user-message-edit-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const next = editDraft.trim();
                  if (next) {
                    onEdit(msg.id, next);
                    setEditing(false);
                  }
                }}
                className="space-y-2.5"
              >
                <textarea
                  value={editDraft}
                  onChange={(e) => setEditDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setEditing(false);
                    } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      const next = editDraft.trim();
                      if (next) {
                        onEdit(msg.id, next);
                        setEditing(false);
                      }
                    }
                  }}
                  rows={Math.min(10, Math.max(2, editDraft.split("\n").length + 1))}
                  aria-label={t("chat.edit")}
                  className="w-full resize-none rounded-md border-0 bg-transparent p-1 text-sm leading-relaxed text-zenshi-fg focus:outline-none focus-visible:ring-1 focus-visible:ring-zenshi-primary/40"
                  autoFocus
                />
                <div className="flex items-center justify-between gap-2 border-t border-zenshi-border pt-2 text-xs">
                  <span className="text-[11px] text-zenshi-muted">
                    {isZh
                      ? `Esc 取消 · ${formatShortcut("Mod+Enter")} 重发`
                      : `Esc cancel · ${formatShortcut("Mod+Enter")} resend`}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditing(false)}
                      className="inline-flex h-7 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-zenshi-fg-secondary transition-colors hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    >
                      {t("common.cancel")}
                    </button>
                    <button
                      type="submit"
                      disabled={!editDraft.trim()}
                      className="inline-flex h-7 items-center rounded-md bg-zenshi-fg px-3 font-medium text-zenshi-bg transition-opacity hover:opacity-90 disabled:opacity-40"
                    >
                      {isZh ? "保存并重发" : "Save & Send"}
                    </button>
                  </div>
                </div>
              </form>
            ) : (
              <div>
                <p
                  ref={userTextRef}
                  className={`whitespace-pre-wrap leading-relaxed ${
                    userPromptNeedsClamp && !userPromptExpanded
                      ? "zenshi-user-clamp-mask max-h-48 overflow-hidden"
                      : ""
                  }`}
                >
                  {renderStreamerBlurText(
                    redactForStreamerMode(msg.content, streamerMode),
                    streamerMode,
                    streamerTerms,
                  )}
                </p>
                {userPromptNeedsClamp ? (
                  <div className="mt-1.5 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setUserPromptExpanded((v) => !v)}
                      className="inline-flex h-6 items-center text-xs font-medium text-zenshi-primary outline-none hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                    >
                      {userPromptExpanded
                        ? isZh
                          ? "收起"
                          : "Show less"
                        : isZh
                          ? "展开全部"
                          : "Show more"}
                    </button>
                    {userPromptExpanded ? (
                      <button
                        type="button"
                        onClick={() => onCopy(msg)}
                        data-testid="expanded-user-message-copy"
                        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                      >
                        {copied ? (
                          <>
                            <Check className="h-3 w-3 text-zenshi-success" aria-hidden="true" />
                            <span>{t("chat.copied")}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" aria-hidden="true" />
                            <span>{t("chat.copy")}</span>
                          </>
                        )}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </div>
          {!editing ? (
            <div
              data-testid="user-message-actions"
              className="mt-0.5 flex h-6 items-center gap-0.5 pr-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none"
            >
              <span className="mr-1 tabular-nums text-[11px] text-zenshi-muted">
                {formatLocalizedRelativeTime(msg.createdAt, locale)}
              </span>
              <button
                type="button"
                onClick={() => onCopy(msg)}
                aria-label={copied ? t("chat.copied") : isZh ? "复制消息" : "Copy Message"}
                title={copied ? t("chat.copied") : isZh ? "复制消息" : "Copy Message"}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-zenshi-success" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
              {onRevert ? (
                <button
                  type="button"
                  data-testid="user-message-undo-btn"
                  disabled={!canRevert}
                  onClick={() => onRevert(msg.id)}
                  aria-label={
                    canRevert
                      ? isZh
                        ? "撤销到此处"
                        : "Undo to this point"
                      : isZh
                        ? "正在生成回复时无法撤销"
                        : "Cannot undo while streaming"
                  }
                  title={
                    canRevert
                      ? isZh
                        ? "撤销到此处"
                        : "Undo to this point"
                      : isZh
                        ? "正在生成回复时无法撤销"
                        : "Cannot undo while streaming"
                  }
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none"
                >
                  <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : (
                <>
                  {onEdit ? (
                    <button
                      type="button"
                      onClick={() => {
                        setEditDraft(msg.content);
                        setEditing(true);
                      }}
                      aria-label={t("chat.edit")}
                      title={t("chat.edit")}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onFork(msg.id)}
                    aria-label={t("chat.fork")}
                    title={t("chat.fork")}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                  >
                    <GitFork className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </>
              )}
            </div>
          ) : null}
        </div>
      ) : (
        <div ref={streamProseRef} className="relative space-y-2">
          {(() => {
            const toolById = new Map((msg.toolCalls ?? []).map((tc) => [tc.id, tc]));
            const resolvedSegments: readonly ChatTurnSegment[] =
              msg.segments && msg.segments.length > 0
                ? msg.segments
                : [
                    ...(msg.thinking
                      ? [
                          {
                            id: `${msg.id}-legacy-think`,
                            kind: "thinking" as const,
                            thinking: msg.thinking,
                            startedAt: msg.createdAt,
                            ...(msg.thinkingDurationMs !== undefined
                              ? { durationMs: msg.thinkingDurationMs }
                              : {}),
                          },
                        ]
                      : []),
                    ...(msg.toolCalls && msg.toolCalls.length > 0
                      ? [
                          {
                            id: `${msg.id}-legacy-tools`,
                            kind: "tools" as const,
                            toolCallIds: msg.toolCalls.map((tc) => tc.id),
                          },
                        ]
                      : []),
                    ...(msg.content
                      ? [
                          {
                            id: `${msg.id}-legacy-text`,
                            kind: "text" as const,
                            content: msg.content,
                          },
                        ]
                      : []),
                  ];

            const tailSeg = resolvedSegments[resolvedSegments.length - 1];
            const waitingInitialTTFT = isActiveStreaming && resolvedSegments.length === 0;
            const waitingPostToolThinking =
              isActiveStreaming &&
              tailSeg?.kind === "tools" &&
              tailSeg.toolCallIds.every((id) => {
                const st = toolById.get(id)?.status;
                return st === "done" || st === "error";
              });

            const consolidatedPlan = extractConsolidatedTurnPlan(msg.toolCalls);
            const totalTurnDurationMs =
              msg.toolCalls && msg.toolCalls.length > 0
                ? Math.max(
                    1000,
                    msg.toolCalls.reduce((sum, tc) => sum + (tc.durationMs ?? 0), 0) +
                      (msg.thinkingDurationMs ?? 0),
                  )
                : msg.thinkingDurationMs ?? 1000;

            const renderSegment = (
              seg: ChatTurnSegment,
              segIdx: number,
              isTailOfMessage: boolean,
              keyPrefix: string,
              hideFinishedThinking = false,
            ) => {
              if (seg.kind === "thinking") {
                const segIsLive =
                  isActiveStreaming && isTailOfMessage && seg.durationMs === undefined;
                if (hideFinishedThinking && !segIsLive) {
                  return null;
                }
                return (
                  <ThinkingDisclosure
                    key={seg.id}
                    thinking={seg.thinking ?? ""}
                    tools={msg.toolCalls}
                    isLive={segIsLive}
                    startedAt={seg.startedAt ?? msg.createdAt}
                    phaseHint={keyPrefix === "work" && segIdx > 0 ? "post-tool" : "initial"}
                    streamerMode={streamerMode}
                    {...(streamerTerms ? { streamerTerms } : {})}
                    {...(seg.durationMs !== undefined ? { thinkingDurationMs: seg.durationMs } : {})}
                  />
                );
              }
              if (seg.kind === "compaction") {
                return seg.status === "running" ? null : <CompactionStepRow key={seg.id} compaction={seg} />;
              }
              if (seg.kind === "tools") {
                const calls = (Array.isArray(seg.toolCallIds) ? seg.toolCallIds : [])
                  .map((id) => toolById.get(id))
                  .filter((c): c is ToolCallBlock => Boolean(c));
                if (calls.length === 0) return null;
                return (
                  <ToolCallsSection
                    key={seg.id}
                    toolCalls={calls}
                    sessionWorking={isActiveStreaming}
                    streamerMode={streamerMode}
                    streamerBlurOutputs={streamerBlurOutputs}
                    {...(streamerTerms ? { streamerTerms } : {})}
                    {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})}
                    {...(onOpenAuxTab ? { onOpenAuxTab } : {})}
                  />
                );
              }
              return seg.content ? (
                <MarkdownBody
                  key={seg.id}
                  content={redactForStreamerMode(seg.content, streamerMode)}
                  messageId={`${msg.id}-${keyPrefix}-${segIdx}`}
                  resolvedTheme={resolvedTheme}
                  {...(sessionCwd ? { sessionCwd } : {})}
                  streamerMode={streamerMode}
                  streamerBlurOutputs={streamerBlurOutputs}
                  {...(streamerTerms ? { streamerTerms } : {})}
                  showStreamingCaret={isActiveStreaming && isTailOfMessage && !reducedMotion}
                  onOpenArtifact={onOpenArtifact}
                  {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})}
                  {...(onOpenExternalUrl ? { onOpenExternalUrl } : {})}
                  {...(onReadWorkspaceFile ? { onReadWorkspaceFile } : {})}
                  {...(onInspectAttachment ? { onInspectAttachment } : {})}
                />
              ) : null;
            };

            const workToolCalls = (msg.toolCalls ?? []).filter((tc) => !isStepOrFocusToolName(tc.name));
            const hasRunningWorkTool = isActiveStreaming && workToolCalls.some((tc) => tc.status === "running");
            const { workSegments, tailSegments } = partitionTurnSegments(resolvedSegments, {
              isActiveStreaming,
              hasRunningWorkTool,
              keepWorkCollapsed,
              hasVisibleTool: (id) => {
                const tool = toolById.get(id);
                // A checklist update after the answer isn't a new action boundary.
                return !!tool && (!keepWorkCollapsed || !isStepOrFocusToolName(tool.name));
              },
            });
            const workErrorCount = workToolCalls.filter(isRealToolError).length;
            const shouldGroupWork = workSegments.length > 0;
            const effectiveDurationMs = isActiveStreaming
              ? Math.max(totalTurnDurationMs, Math.max(1000, liveWorkNowMs - msg.createdAt))
              : totalTurnDurationMs;
            const workDurationLabel = formatWorkedDuration(effectiveDurationMs, isZh);

            const workSummaryLabel = isActiveStreaming
              ? isZh ? `工作中 ${workDurationLabel}` : `Working ${workDurationLabel}`
              : isZh ? `已工作 ${workDurationLabel}` : `Worked for ${workDurationLabel}`;
            const workSummaryButton = shouldGroupWork ? (
              <button
                type="button"
                data-testid="worked-summary-toggle"
                onClick={() => {
                  if (workSummaryExpanded) expandedWorkSummaries.delete(workSummaryKey);
                  else expandedWorkSummaries.add(workSummaryKey);
                  setWorkSummaryExpanded(!workSummaryExpanded);
                }}
                aria-expanded={workSummaryExpanded}
                className="-ml-1.5 inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 text-sm font-normal text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
              >
                {workErrorCount > 0 ? (
                  <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-zenshi-danger" />
                ) : null}
                {isActiveStreaming && !workSummaryExpanded && !reducedMotion ? (
                  <span className="zenshi-shimmer-text tabular-nums">
                    <span className="shimmer-text-mask">
                      <span className="shimmer-text-track">{workSummaryLabel}</span>
                    </span>
                  </span>
                ) : (
                  <span className="tabular-nums">{workSummaryLabel}</span>
                )}
                {workErrorCount > 0 ? (
                  <span className="text-xs text-zenshi-danger tabular-nums">
                    {isZh ? `${workErrorCount} 异常` : `${workErrorCount} error${workErrorCount > 1 ? "s" : ""}`}
                  </span>
                ) : null}
                {workSummaryExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
                )}
              </button>
            ) : null;

            // While actively streaming, splice the live Steps card directly above the trailing
            // tool segment (ignoring any trailing live thinking) so it rides down with the active edge
            // instead of jumping below the tool group when a new thinking block starts.
            const inlinePlanSplitIdx = (() => {
              if (!consolidatedPlan || !isActiveStreaming || shouldGroupWork) return -1;
              let lastNonThinkingIdx = tailSegments.length - 1;
              while (
                lastNonThinkingIdx >= 0 &&
                tailSegments[lastNonThinkingIdx]?.kind === "thinking"
              ) {
                lastNonThinkingIdx -= 1;
              }
              return lastNonThinkingIdx >= 0 && tailSegments[lastNonThinkingIdx]?.kind === "tools"
                ? lastNonThinkingIdx
                : tailSegments.length;
            })();
            const hideTailFinishedThinking = isActiveStreaming || shouldGroupWork;

            return (
              <>
                {shouldGroupWork ? (
                  <div className="my-1" data-testid="worked-summary-group">
                    {consolidatedPlan && !keepWorkCollapsed ? (
                      <ConsolidatedStepsHeaderAndCard
                        plan={consolidatedPlan}
                        isRunning={isActiveStreaming}
                        durationMs={effectiveDurationMs}
                        leadingControl={workSummaryButton}
                      />
                    ) : workSummaryButton}
                    {workSummaryExpanded ? (
                      <div data-testid="worked-summary-details" className="ml-2 mt-1 space-y-1.5 border-l border-zenshi-border pl-3">
                        {consolidatedPlan && keepWorkCollapsed ? (
                          <ConsolidatedStepsHeaderAndCard
                            plan={consolidatedPlan}
                            isRunning={isActiveStreaming}
                            durationMs={effectiveDurationMs}
                            leadingControl={consolidatedPlan.focus ? (
                              <span className="truncate">
                                {renderStreamerBlurText(consolidatedPlan.focus, streamerMode, streamerTerms)}
                              </span>
                            ) : null}
                          />
                        ) : null}
                        {workSegments.map((seg, i) =>
                          renderSegment(seg, i, tailSegments.length === 0 && i === workSegments.length - 1, "work", false),
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : consolidatedPlan && !isActiveStreaming ? (
                  <ConsolidatedStepsHeaderAndCard
                    plan={consolidatedPlan}
                    isRunning={false}
                    durationMs={effectiveDurationMs}
                  />
                ) : null}

                {waitingInitialTTFT ? (
                  keepWorkCollapsed ? (
                    <span className="text-sm text-zenshi-muted tabular-nums">{workSummaryLabel}</span>
                  ) : (
                    <ThinkingDisclosure
                      thinking=""
                      tools={msg.toolCalls}
                      isLive={true}
                      startedAt={msg.createdAt}
                      phaseHint="initial"
                    />
                  )
                ) : null}

                {inlinePlanSplitIdx >= 0 && consolidatedPlan ? (
                  <>
                    {tailSegments.slice(0, inlinePlanSplitIdx).map((seg, i) =>
                      renderSegment(seg, i, i === tailSegments.length - 1, "tail", hideTailFinishedThinking),
                    )}
                    <ConsolidatedStepsHeaderAndCard
                      plan={consolidatedPlan}
                      isRunning={isActiveStreaming}
                      durationMs={effectiveDurationMs}
                    />
                    {tailSegments.slice(inlinePlanSplitIdx).map((seg, i) => {
                      const absIdx = inlinePlanSplitIdx + i;
                      return renderSegment(
                        seg,
                        absIdx,
                        absIdx === tailSegments.length - 1,
                        "tail",
                        hideTailFinishedThinking,
                      );
                    })}
                  </>
                ) : (
                  tailSegments.map((seg, i) =>
                    renderSegment(seg, i, i === tailSegments.length - 1, "tail", hideTailFinishedThinking),
                  )
                )}

                {waitingPostToolThinking && !hasRunningWorkTool && !shouldGroupWork ? (
                  <ThinkingDisclosure
                    thinking=""
                    tools={msg.toolCalls}
                    isLive={true}
                    startedAt={Date.now()}
                    phaseHint="post-tool"
                  />
                ) : null}
              </>
            );
          })()}

          {/* Structured turn error: full hairline card on latest turn, compact notice row on superseded turns */}
          {!isUser && !isActiveStreaming && msg.turnError ? (
            <TurnErrorNoticeCard
              notice={msg.turnError}
              isZh={isZh}
              isActiveCard={isLatestMessage}
              disabled={!canRevert}
              {...(onRetry ? { onRetry: () => onRetry(msg.id) } : {})}
              {...(onContinueTurn ? { onContinue: onContinueTurn } : {})}
              {...(onConfigureEndpoints ? { onConfigureModels: onConfigureEndpoints } : {})}
            />
          ) : null}

          {/* Defer inline artifact cards until turn completes so in-flight work stays uncluttered */}
          {!isActiveStreaming && msg.artifacts && msg.artifacts.length > 0 ? (
            <ArtifactCardStack
              artifacts={msg.artifacts}
              toolCalls={msg.toolCalls}
              sessionCwd={sessionCwd}
              streamerMode={streamerMode}
              onOpen={onOpenArtifact}
              {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})}
              {...(onOpenExternalUrl ? { onOpenExternalUrl } : {})}
            />
          ) : null}
        </div>
      )}

      {/* Clean Editorial Assistant Turn Footer Bar (`[📋] [↻] [⑂] [↑↓ 本轮变更] · model · 2m ago`) */}
      {!isUser && !isActiveStreaming ? (
        <div
          className={`mt-2 flex items-center gap-1 text-xs text-zenshi-muted ${
            isLatestMessage
              ? "justify-start"
              : "justify-start opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none"
          }`}
        >
          <button
            type="button"
            onClick={() => onCopy(msg)}
            aria-label={copied ? t("chat.copied") : t("chat.copy")}
            title={copied ? t("chat.copied") : t("chat.copy")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-zenshi-success" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          {isUser && onEdit ? (
            <button
              type="button"
              onClick={() => {
                setEditDraft(msg.content);
                setEditing(true);
              }}
              aria-label={t("chat.edit")}
              title={t("chat.edit")}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}

          {!isUser && onRetry ? (
            <button
              type="button"
              onClick={() => onRetry(msg.id)}
              aria-label={t("chat.retry")}
              title={t("chat.retry")}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => onFork(msg.id)}
            aria-label={t("chat.fork")}
            title={t("chat.fork")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
          >
            <GitFork className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {!isUser &&
          onOpenChangesPane &&
          (msg.toolCalls ?? []).some((tc) => {
            const { verb } = formatToolCallHeading(tc);
            return isFileMutationTool(tc, verb);
          }) ? (
            <button
              type="button"
              onClick={() => onOpenChangesPane()}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <FileDiff className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{locale.startsWith("zh") ? "本轮变更" : "Turn changes"}</span>
            </button>
          ) : null}

          {!isUser ? (
            <span
              className="ml-1 tabular-nums text-xs text-zenshi-muted"
              title={
                msg.usage
                  ? [msg.model, `${msg.usage.totalTokens.toLocaleString()} tokens`]
                      .filter(Boolean)
                      .join(" · ")
                  : msg.model
              }
            >
              {formatLocalizedRelativeTime(msg.createdAt, locale)}
            </span>
          ) : null}
        </div>
      ) : null}
    </article>
  );
});

export const FOLLOW_BOTTOM_THRESHOLD_PX = 70;
export const SCROLL_BOTTOM_BTN_THRESHOLD_PX = 100;

export interface ProgrammaticScrollTarget {
  readonly top: number;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly behavior?: "instant" | "smooth";
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (typeof el.closest === "function") {
    return Boolean(
      el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'),
    );
  }
  return false;
}

export function hasScrollableNestedAncestor(
  target: EventTarget | null,
  scroller: HTMLElement,
  deltaY: number,
): boolean {
  if (typeof HTMLElement === "undefined") return false;
  let cur = target instanceof HTMLElement ? target : null;
  while (cur && cur !== scroller) {
    if (cur.scrollHeight > cur.clientHeight + 1) {
      let scrollableOverflow = true;
      if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        const oy = window.getComputedStyle(cur).overflowY;
        scrollableOverflow = oy === "auto" || oy === "scroll" || oy === "overlay";
      }
      if (scrollableOverflow) {
        if (deltaY < 0 && cur.scrollTop > 0) return true;
        if (deltaY > 0 && cur.scrollTop + cur.clientHeight < cur.scrollHeight - 1) return true;
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

export function classifyWheelScrollIntent(params: {
  readonly ctrlKey: boolean;
  readonly deltaX: number;
  readonly deltaY: number;
  readonly target: EventTarget | null;
  readonly scroller: HTMLElement;
}): "ignore" | "detach" | "down" {
  const { ctrlKey, deltaX, deltaY, target, scroller } = params;
  if (ctrlKey) return "ignore";
  if (Math.abs(deltaY) <= Math.abs(deltaX)) return "ignore";
  if (hasScrollableNestedAncestor(target, scroller, deltaY)) return "ignore";
  if (deltaY < -2) return "detach";
  if (deltaY > 2) return "down";
  return "ignore";
}

export function shouldSuppressProgrammaticScroll(params: {
  readonly scrollTop: number;
  readonly target: ProgrammaticScrollTarget | null;
  readonly lastUserScrollIntentAt: number;
  readonly now: number;
  readonly currentlyFollowing: boolean;
}): "none" | "suppress" | "repin" {
  const { scrollTop, target, lastUserScrollIntentAt, now, currentlyFollowing } = params;
  if (!target || now > target.expiresAt) return "none";
  if (lastUserScrollIntentAt >= target.createdAt) return "none";
  if (target.behavior === "smooth" && scrollTop <= target.top + 2) return "suppress";
  if (Math.abs(scrollTop - target.top) <= 2) return "suppress";
  if (currentlyFollowing && scrollTop >= target.top - 2) return "repin";
  return "none";
}

export function computeScrollBottomButtonVisible(params: {
  readonly following: boolean;
  readonly distFromBottom: number;
  readonly messageCount: number;
}): boolean {
  return (
    !params.following &&
    params.distFromBottom > SCROLL_BOTTOM_BTN_THRESHOLD_PX &&
    params.messageCount > 0
  );
}

// ---------------------------------------------------------------------------
// Main ChatCanvas Component
// ---------------------------------------------------------------------------

const STARTER_PROMPTS: readonly string[] = [
  "Inspect the current repository architecture and summarize active modules.",
  "Review modified files for strict TypeScript and security regressions.",
  "/plan Design a minimal patch with unit test coverage.",
];

export function captureChatSelection(selection: Selection | null, container: HTMLElement | null) {
  if (!container || !selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;
  const rawText = selection.toString();
  if (!rawText) return null;
  const rect = range.getBoundingClientRect();
  if (!rect.width && !rect.height) return null;
  return { rawText, rect };
}

export function selectionExcerpt(rawText: string, action: "quote" | "ask"): string {
  const text = rawText.trim();
  const preview = action === "ask" ? text.replace(/\s+/g, " ") : text;
  const limit = action === "ask" ? 220 : 1200;
  return preview.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
}

export const ChatCanvas = memo(function ChatCanvas({
  session,
  compactionStatus,
  onDismissCompactionStatus,
  peerMailbox,
  onJumpSession,
  userName,
  conversationWidth,
  resolvedTheme = "light",
  appIcon = "portrait-light",
  hasLiveEndpoint = true,
  onConfigureEndpoints,
  pendingApprovals = [],
  onRespondApproval,
  pendingQuestions = [],
  onRespondQuestion,
  savedScrollTop,
  scrollToBottomNonce = 0,
  onScrollPositionChange,
  onForkMessage,
  onRevertMessage,
  onRetryMessage,
  onContinueTurn,
  onEditMessage,
  onOpenArtifact,
  onOpenChangesPane,
  onOpenAuxTab,
  onOpenWorkspaceFile,
  onOpenExternalUrl,
  onReadWorkspaceFile,
  onCancelQueued,
  onReorderQueued,
  onPromoteQueued,
  onQuickPrompt,
  streamChoreography = true,
  keepWorkCollapsed = false,
  reducedMotion = false,
  mascotActive = true,
  streamerMode = false,
  streamerTerms,
  streamerBlurOutputs = false,
  reconnectingNotice = null,
  onQuoteSelection,
  onAskBtwSelection,
}: ChatCanvasProps) {
  const { t, locale } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const lastSessionIdRef = useRef<string | null>(null);
  const stickToBottomRef = useRef(true);
  const programmaticScrollTargetRef = useRef<ProgrammaticScrollTarget | null>(null);
  const lastUserScrollIntentRef = useRef(0);
  const lastTouchYRef = useRef<number | null>(null);
  const [showScrollBottomBtn, setShowScrollBottomBtn] = useState(false);

  const setStickToBottom = useCallback((next: boolean) => {
    stickToBottomRef.current = next;
    const el = scrollRef.current;
    if (el) {
      el.style.overflowAnchor = next ? "none" : "auto";
    }
  }, []);

  const pinScrollToBottom = useCallback(
    (el: HTMLDivElement, behavior: "instant" | "smooth" = "instant") => {
      const top = Math.max(0, el.scrollHeight - el.clientHeight);
      const now = Date.now();
      programmaticScrollTargetRef.current = {
        top,
        createdAt: now,
        expiresAt: now + (behavior === "smooth" ? 650 : 220),
        behavior,
      };
      if (typeof el.scrollTo === "function") {
        try {
          el.scrollTo({ top, behavior: behavior as ScrollBehavior });
        } catch {
          el.scrollTop = top;
        }
      } else {
        el.scrollTop = top;
      }
    },
    [],
  );

  const pinScrollToBottomRef = useRef(pinScrollToBottom);
  pinScrollToBottomRef.current = pinScrollToBottom;
  const setStickToBottomRef = useRef(setStickToBottom);
  setStickToBottomRef.current = setStickToBottom;
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const copiedMsgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectionCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectionPill, setSelectionPill] = useState<{
    readonly rawText: string;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const [copiedSelection, setCopiedSelection] = useState<typeof selectionPill>(null);
  const selectionCopied = selectionPill !== null && copiedSelection === selectionPill;

  useEffect(() => {
    return () => {
      if (copiedMsgTimerRef.current) clearTimeout(copiedMsgTimerRef.current);
      if (selectionCopyTimerRef.current) clearTimeout(selectionCopyTimerRef.current);
    };
  }, []);

  const updateSelectionPill = useCallback(() => {
    if (typeof window === "undefined") return;
    const snapshot = captureChatSelection(window.getSelection(), scrollRef.current);
    if (!snapshot) {
      setSelectionPill(null);
      return;
    }
    const { rawText, rect } = snapshot;
    const x = Math.min(window.innerWidth - 220, Math.max(16, rect.left + rect.width / 2 - 96));
    const y = Math.max(48, rect.top - 40);
    setSelectionPill({ rawText, x, y });
  }, []);

  useEffect(() => {
    if (!selectionPill) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectionPill(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectionPill]);
  const [inspectedAttachment, setInspectedAttachment] = useState<ConversationAttachment | null>(
    null,
  );
  const [inspectedCopied, setInspectedCopied] = useState(false);
  const inspectedCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setInspectedCopied(false);
    return () => {
      if (inspectedCopyTimerRef.current) {
        clearTimeout(inspectedCopyTimerRef.current);
        inspectedCopyTimerRef.current = null;
      }
    };
  }, [inspectedAttachment]);
  const [greetingVariant] = useState<number>(() => {
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const stored = Number.parseInt(
          window.localStorage.getItem("zenshi.homeGreeting.next") ?? "0",
          10,
        );
        const current = Number.isInteger(stored) ? ((stored % 3) + 3) % 3 : 0;
        window.localStorage.setItem("zenshi.homeGreeting.next", String((current + 1) % 3));
        return current;
      }
    } catch {
      // Fallback to default greeting 0
    }
    return 0;
  });

  const columnMaxStyle =
    conversationWidth === "full"
      ? { maxWidth: "100%" }
      : conversationWidth === "920px"
        ? { maxWidth: "920px" }
        : { maxWidth: "var(--zenshi-col-max)" };

  // Jump immediately to the latest message whenever switching sessions
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const currentId = session?.summary.id ?? null;
    if (!el || currentId === lastSessionIdRef.current) return;
    lastSessionIdRef.current = currentId;
    setSelectionPill(null);
    setStickToBottom(true);
    setShowScrollBottomBtn(false);
    pinScrollToBottom(el);
    let rafId = 0;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      rafId = window.requestAnimationFrame(() => {
        if (scrollRef.current && stickToBottomRef.current) {
          pinScrollToBottom(scrollRef.current);
        }
      });
    }
    return () => {
      if (rafId && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [session?.summary.id, pinScrollToBottom, setStickToBottom]);
  void savedScrollTop;

  // Force-scroll to bottom immediately whenever the user submits a message (prompt, steer, or followUp)
  useLayoutEffect(() => {
    if (!scrollToBottomNonce || scrollToBottomNonce <= 0) return;
    const el = scrollRef.current;
    setStickToBottomRef.current(true);
    setShowScrollBottomBtn(false);
    if (!el) return;
    pinScrollToBottomRef.current(el);
    let raf1 = 0;
    let raf2 = 0;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      raf1 = window.requestAnimationFrame(() => {
        if (scrollRef.current) {
          pinScrollToBottomRef.current(scrollRef.current);
        }
        raf2 = window.requestAnimationFrame(() => {
          if (scrollRef.current) {
            pinScrollToBottomRef.current(scrollRef.current);
          }
        });
      });
    }
    return () => {
      if (raf1 && typeof window !== "undefined") window.cancelAnimationFrame(raf1);
      if (raf2 && typeof window !== "undefined") window.cancelAnimationFrame(raf2);
    };
  }, [scrollToBottomNonce]);

  // Auto-follow streaming output when user is near the bottom
  const lastMessage = session?.messages[session.messages.length - 1];
  // The session event and streamed segment may describe the same operation.
  // Keep live feedback outside collapsible work groups and leave settled rows in place.
  const lastSegment = lastMessage?.segments?.at(-1);
  const lastCompaction = lastMessage?.compaction ?? (lastSegment?.kind === "compaction" ? lastSegment : undefined);
  const compactionRunning = compactionStatus
    ? compactionStatus.phase === "running"
    : lastCompaction?.status === "running";
  const compactionResult = compactionStatus && (
    compactionStatus.phase === "skipped" ||
    (compactionStatus.phase === "error" && (compactionStatus.error ||
      (lastCompaction?.status !== "error" && compactionStatus.reason === "manual"))) ||
    (compactionStatus.phase === "done" && compactionStatus.reason === "manual" &&
      compactionStatus.recentlyCompacted && lastCompaction?.status !== "done" &&
      !session?.messages.some((message) => message.compaction?.status === "done" && message.compaction.reason === "manual"))
  ) ? compactionStatus : null;
  const lastContentLen = lastMessage?.content.length ?? 0;
  const lastThinkingLen = lastMessage?.thinking?.length ?? 0;
  const lastToolsLen = lastMessage?.toolCalls?.length ?? 0;
  const lastConsolidatedPlan = extractConsolidatedTurnPlan(lastMessage?.toolCalls);
  const lastPlanKey = lastConsolidatedPlan
    ? `${lastConsolidatedPlan.steps.length}:${lastConsolidatedPlan.steps.map((s) => s.status).join(",")}`
    : "";
  const messageCount = session?.messages.length ?? 0;
  const queuedCount = session?.queuedTurns.length ?? 0;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickToBottomRef.current) return;
    pinScrollToBottom(el);
  }, [
    session?.summary.id,
    messageCount,
    peerMailbox?.snapshot.messages.length,
    lastContentLen,
    compactionRunning,
    compactionResult,
    lastThinkingLen,
    lastToolsLen,
    lastPlanKey,
    queuedCount,
    pendingApprovals.length,
    pendingQuestions.length,
    pinScrollToBottom,
  ]);

  const syncScrollBottomIndicator = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !session) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distFromBottom <= FOLLOW_BOTTOM_THRESHOLD_PX;
    setStickToBottom(nearBottom);
    setShowScrollBottomBtn(
      computeScrollBottomButtonVisible({
        following: nearBottom,
        distFromBottom,
        messageCount: session.messages.length ?? 0,
      }),
    );
  }, [session, setStickToBottom]);

  // Keep following the bottom edge when transcript or viewport resizes while pinned.
  useEffect(() => {
    const scroller = scrollRef.current;
    const inner = contentRef.current;
    if (!scroller || typeof ResizeObserver === "undefined") return;
    scroller.style.overflowAnchor = stickToBottomRef.current ? "none" : "auto";
    const ro = new ResizeObserver(() => {
      if (stickToBottomRef.current) {
        pinScrollToBottom(scroller);
        setShowScrollBottomBtn(false);
        return;
      }
      const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      setShowScrollBottomBtn(
        computeScrollBottomButtonVisible({
          following: false,
          distFromBottom,
          messageCount,
        }),
      );
    });
    ro.observe(scroller);
    if (inner) ro.observe(inner);
    return () => ro.disconnect();
  }, [messageCount, pinScrollToBottom]);

  const handleScroll = () => {
    if (selectionPill) setSelectionPill(null);
    const el = scrollRef.current;
    if (!el || !session) return;
    const now = Date.now();
    const target = programmaticScrollTargetRef.current;
    if (target && now > target.expiresAt) {
      programmaticScrollTargetRef.current = null;
    }
    const suppressAction = shouldSuppressProgrammaticScroll({
      scrollTop: el.scrollTop,
      target: programmaticScrollTargetRef.current,
      lastUserScrollIntentAt: lastUserScrollIntentRef.current,
      now,
      currentlyFollowing: stickToBottomRef.current,
    });
    if (suppressAction === "repin") {
      pinScrollToBottom(el);
      setShowScrollBottomBtn(false);
      onScrollPositionChange(session.summary.id, el.scrollTop);
      return;
    }
    if (suppressAction === "suppress") {
      setShowScrollBottomBtn(false);
      onScrollPositionChange(session.summary.id, el.scrollTop);
      return;
    }
    syncScrollBottomIndicator();
    onScrollPositionChange(session.summary.id, el.scrollTop);
  };

  const handleCopyMessage = useMemo(
    () => (msg: ChatMessageItem) => {
      const textToCopy = msg.content.trim().length > 0
        ? msg.content
        : (msg.turnError?.rawMessage ?? "");
      if (!textToCopy) return;
      void copyTextToClipboard(textToCopy).then((ok) => {
        if (!ok) return;
        if (copiedMsgTimerRef.current) clearTimeout(copiedMsgTimerRef.current);
        setCopiedMsgId(msg.id);
        copiedMsgTimerRef.current = setTimeout(() => {
          copiedMsgTimerRef.current = null;
          setCopiedMsgId(null);
        }, 1200);
      });
    },
    [],
  );

  const moveQueued = (queuedTurns: readonly QueuedTurnItem[], turnId: string, dir: -1 | 1) => {
    const idx = queuedTurns.findIndex((q) => q.id === turnId);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= queuedTurns.length) return;
    const next = [...queuedTurns];
    const [item] = next.splice(idx, 1);
    if (!item) return;
    next.splice(target, 0, item);
    onReorderQueued(next.map((q) => q.id));
  };

  const messages = session?.messages ?? [];
  const timeline = useMemo(
    () => peerTimeline(messages, peerMailbox?.snapshot),
    [messages, peerMailbox?.snapshot],
  );
  const queuedTurns = session?.queuedTurns ?? [];
  const displayUserName = useMemo(() => {
    const cleaned = (userName ?? "").trim();
    if (!cleaned || /^\d+$/.test(cleaned)) return "";
    return cleaned.split(/\s+/)[0] ?? "";
  }, [userName]);

  const greetingHeading = useMemo(() => {
    if (greetingVariant === 1) {
      return displayUserName
        ? t("chat.greetingReturnNamed", { name: displayUserName })
        : t("chat.greetingReturnAnon");
    }
    if (greetingVariant === 2) {
      return displayUserName
        ? t("chat.greetingNextNamed", { name: displayUserName })
        : t("chat.greetingNextAnon");
    }
    return displayUserName
      ? t("chat.greetingNamed", { name: displayUserName })
      : t("chat.greetingAnon");
  }, [displayUserName, greetingVariant, t]);

  const starterItems = useMemo(
    () => [
      {
        id: "webapp",
        label: t("chat.starterInspect"),
        prompt: t("chat.starterInspect"),
        icon: "globe" as const,
      },
      {
        id: "feature",
        label: t("chat.starterReview"),
        prompt: t("chat.starterReview"),
        icon: "code" as const,
      },
      {
        id: "setup",
        label: t("chat.starterPlan"),
        prompt: t("chat.starterPlan"),
        icon: "brand" as const,
      },
    ],
    [t],
  );
  const [dismissedStarterIds, setDismissedStarterIds] = useState<readonly string[]>([]);
  const visibleStarterItems = useMemo(
    () => starterItems.filter((item) => !dismissedStarterIds.includes(item.id)),
    [starterItems, dismissedStarterIds],
  );

  const userTurnMessages = useMemo(
    () => messages.filter((m) => m.role === "user"),
    [messages],
  );

  return (
    <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent">
      {/* Right-Gutter Conversation Turn Tick Rail (`>= 3` user turns) — container-relative so opening AuxPane shifts it left */}
      {userTurnMessages.length >= 3 ? (
        <nav
          aria-label="Conversation turns"
          data-testid="conversation-toc"
          className="pointer-events-auto absolute right-3 top-1/3 z-20 hidden flex-col items-end gap-0.5 lg:flex"
        >
          {userTurnMessages.slice(-12).map((uMsg, tIdx) => (
            <button
              key={uMsg.id}
              type="button"
              title={uMsg.content.slice(0, 64)}
              aria-label={`Turn ${tIdx + 1}`}
              onClick={() => {
                const target = document.getElementById(`zenshi-msg-${uMsg.id}`);
                target?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center" });
              }}
              className="group flex h-6 w-6 items-center justify-end px-1 outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
            >
              <span className="h-0.5 w-2.5 rounded-full bg-zenshi-border-strong transition-all duration-150 ease-out group-hover:w-4 group-hover:bg-zenshi-primary motion-reduce:transition-none" />
            </button>
          ))}
        </nav>
      ) : null}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onMouseUp={() => setTimeout(updateSelectionPill, 20)}
        onKeyUp={updateSelectionPill}
        onKeyDown={(e) => {
          if (isEditableEventTarget(e.target)) return;
          if (e.key === "ArrowUp" || e.key === "PageUp" || e.key === "Home") {
            lastUserScrollIntentRef.current = Date.now();
            programmaticScrollTargetRef.current = null;
            setStickToBottom(false);
          } else if (e.key === "ArrowDown" || e.key === "PageDown" || e.key === "End") {
            lastUserScrollIntentRef.current = Date.now();
            programmaticScrollTargetRef.current = null;
          }
        }}
        onPointerDown={(e) => {
          const scroller = scrollRef.current;
          if (!scroller) return;
          const rect = scroller.getBoundingClientRect();
          const nearScrollbar = rect.width > 0 && rect.right - e.clientX <= 20;
          if (e.target === scroller || nearScrollbar) {
            lastUserScrollIntentRef.current = Date.now();
            programmaticScrollTargetRef.current = null;
          }
        }}
        onTouchStart={(e) => {
          lastTouchYRef.current = e.touches[0]?.clientY ?? null;
          lastUserScrollIntentRef.current = Date.now();
          programmaticScrollTargetRef.current = null;
        }}
        onTouchMove={(e) => {
          const currentY = e.touches[0]?.clientY ?? null;
          lastUserScrollIntentRef.current = Date.now();
          programmaticScrollTargetRef.current = null;
          if (currentY !== null && lastTouchYRef.current !== null && currentY - lastTouchYRef.current > 2) {
            setStickToBottom(false);
          }
          lastTouchYRef.current = currentY;
        }}
        onWheel={(e) => {
          const scroller = scrollRef.current;
          if (!scroller) return;
          const intent = classifyWheelScrollIntent({
            ctrlKey: e.ctrlKey,
            deltaX: e.deltaX,
            deltaY: e.deltaY,
            target: e.target,
            scroller,
          });
          if (intent === "detach") {
            lastUserScrollIntentRef.current = Date.now();
            programmaticScrollTargetRef.current = null;
            setStickToBottom(false);
          } else if (intent === "down") {
            lastUserScrollIntentRef.current = Date.now();
            programmaticScrollTargetRef.current = null;
          }
        }}
        style={{ overflowAnchor: stickToBottomRef.current ? "none" : "auto" }}
        className="relative flex min-h-0 flex-1 flex-col overflow-y-auto bg-transparent"
        data-chat-scroller=""
        data-testid="conversation-view"
      >
      {/* Floating Selection Quick-Ask (`/btw` | Quote | Copy) Pill */}
      {selectionPill ? (
        <div
          role="toolbar"
          aria-label={locale.startsWith("zh") ? "选中文本操作" : "Selection quick actions"}
          data-testid="selection-quick-ask-pill"
          onMouseDown={(e) => e.preventDefault()}
          onMouseUp={(e) => e.stopPropagation()}
          onKeyUp={(e) => e.stopPropagation()}
          className="fixed z-40 inline-flex h-8 items-center gap-0.5 rounded-xl border border-zenshi-border-strong bg-zenshi-card px-1 text-xs"
          style={{
            left: `${Math.round(selectionPill.x)}px`,
            top: `${Math.round(selectionPill.y)}px`,
            boxShadow: "var(--zenshi-shadow-md)",
          }}
        >
          {onAskBtwSelection && selectionPill.rawText.trim() ? (
            <button
              type="button"
              onClick={() => {
                const excerpt = selectionExcerpt(selectionPill.rawText, "ask");
                setSelectionPill(null);
                window.getSelection()?.removeAllRanges();
                onAskBtwSelection(excerpt);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 font-medium text-zenshi-primary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
            >
              <span>{t("chat.askBtwSelection")}</span>
            </button>
          ) : null}
          {onQuoteSelection && selectionPill.rawText.trim() ? (
            <button
              type="button"
              onClick={() => {
                const excerpt = selectionExcerpt(selectionPill.rawText, "quote");
                setSelectionPill(null);
                window.getSelection()?.removeAllRanges();
                onQuoteSelection(excerpt);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <span>{t("chat.quoteSelection")}</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              void copyTextToClipboard(selectionPill.rawText).then((ok) => {
                if (!ok) return;
                if (selectionCopyTimerRef.current) clearTimeout(selectionCopyTimerRef.current);
                setCopiedSelection(selectionPill);
                selectionCopyTimerRef.current = setTimeout(() => {
                  selectionCopyTimerRef.current = null;
                  setCopiedSelection(null);
                  setSelectionPill((current) => current === selectionPill ? null : current);
                }, 700);
              });
            }}
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
          >
            {selectionCopied ? (
              <Check className="h-3 w-3 text-zenshi-success" aria-hidden="true" />
            ) : (
              <Copy className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{selectionCopied ? t("chat.copied") : t("chat.copy")}</span>
          </button>
        </div>
      ) : null}

      {timeline.length === 0 && pendingApprovals.length === 0 && !compactionRunning && !compactionResult ? (
        <div className="zenshi-stage-enter flex min-h-full flex-1 flex-col px-4 pb-1">
          {/* Optical 32vh Horizon Spacer */}
          <div
            aria-hidden="true"
            className="-mb-6 min-h-0 shrink"
            style={{ flexBasis: "clamp(72px, calc(32vh - 66px), 264px)" }}
          />

          {/* Centered Soft Watermark Star Emblem & Rotating Greeting Hero */}
          <div
            className="flex flex-col items-center py-6 select-none"
            data-testid="home-greeting"
          >
            <div className="zenshi-home-watermark flex items-center justify-center">
              <ZenshiInkMark className="h-28 w-28" iconId="starflower-light" />
            </div>
            <h1 className="mt-6 text-center font-display text-3xl font-normal tracking-tight text-zenshi-fg">
              {greetingHeading}
            </h1>
          </div>

          {/* Bottom-Aligned Full-Width Starter Rows Above Composer */}
          {visibleStarterItems.length > 0 ? (
            <div className="mx-auto mt-auto w-full pt-4" style={columnMaxStyle}>
              <div className="flex flex-col gap-0.5">
                {visibleStarterItems.map((item) => (
                  <div
                    key={item.id}
                    className="group relative flex w-full items-center rounded-xl transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                  >
                    <button
                      type="button"
                      onClick={() => onQuickPrompt(item.prompt)}
                      className="flex min-w-0 flex-1 items-center gap-3 py-1.5 pr-9 pl-3 text-left text-[13px] text-zenshi-fg-secondary transition-colors duration-150 ease-out group-hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      {item.icon === "globe" ? (
                        <svg
                          viewBox="0 0 16 16"
                          className="h-4 w-4 shrink-0"
                          aria-hidden="true"
                        >
                          <circle cx="8" cy="8" r="6.5" fill="var(--zenshi-spirit-aurora-2)" opacity="0.18" />
                          <path
                            d="M8 1.5A6.5 6.5 0 0 1 13.6 4.7H8a3.3 3.3 0 0 0-2.85 1.65L2.37 4.75A6.5 6.5 0 0 1 8 1.5Z"
                            fill="var(--zenshi-spirit-aurora-5)"
                          />
                          <path
                            d="M2.37 4.75 5.15 6.35A3.3 3.3 0 0 0 8 11.3l-2.78 3.02A6.5 6.5 0 0 1 2.37 4.75Z"
                            fill="var(--zenshi-spirit-aurora-3)"
                          />
                          <path
                            d="M13.6 4.7A6.5 6.5 0 0 1 5.22 14.32L8 11.3a3.3 3.3 0 0 0 2.85-4.95L13.6 4.7Z"
                            fill="var(--zenshi-spirit-aurora-4)"
                          />
                          <circle cx="8" cy="8" r="2.35" fill="var(--zenshi-primary)" />
                        </svg>
                      ) : item.icon === "code" ? (
                        <svg
                          viewBox="0 0 16 16"
                          className="h-4 w-4 shrink-0"
                          aria-hidden="true"
                        >
                          <path
                            d="M8 1.2C8.45 4.85 11.15 7.55 14.8 8 11.15 8.45 8.45 11.15 8 14.8 7.55 11.15 4.85 8.45 1.2 8 4.85 7.55 7.55 4.85 8 1.2Z"
                            fill="var(--zenshi-primary)"
                          />
                          <path
                            d="M8 1.2C8.32 3.8 9.6 6.05 11.55 7.2L8 8V1.2Z"
                            fill="var(--zenshi-spirit-aurora-5)"
                            opacity="0.85"
                          />
                          <path
                            d="M14.8 8C12.2 8.32 9.95 9.6 8.8 11.55L8 8h6.8Z"
                            fill="var(--zenshi-spirit-aurora-4)"
                            opacity="0.85"
                          />
                          <path
                            d="M1.2 8C3.8 8.32 6.05 9.6 7.2 11.55L8 8H1.2Z"
                            fill="var(--zenshi-spirit-aurora-3)"
                            opacity="0.85"
                          />
                        </svg>
                      ) : (
                        <ZenshiInkMark className="h-4 w-4 shrink-0 opacity-75" iconId="starflower-light" />
                      )}
                      <span className="truncate">{item.label}</span>
                    </button>

                    <button
                      type="button"
                      aria-label={t("common.cancel")}
                      onClick={(e) => {
                        e.stopPropagation();
                        setDismissedStarterIds((prev) => [...prev, item.id]);
                      }}
                      className="absolute right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-visible:opacity-100 hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div ref={contentRef} className="mx-auto w-full px-4 pt-5 pb-4" style={columnMaxStyle}>
          {/* Branch Context Bar when session has multiple branches */}
          {session && session.branches.length > 1 ? (
            <div className="mb-4 flex items-center justify-between rounded-md border border-zenshi-border bg-zenshi-surface px-3 py-2 text-xs text-zenshi-muted">
              <span className="inline-flex items-center gap-2">
                <GitBranch className="h-3.5 w-3.5 text-zenshi-primary" aria-hidden="true" />
                <span className="tabular-nums font-medium text-zenshi-fg">
                  {t("chat.branchesCount", { count: session.branches.length })}
                </span>
              </span>
              <span className="font-mono text-[11px]">
                {session.summary.leafId ?? "root"}
              </span>
            </div>
          ) : null}

          <div key={session?.summary.id} className="space-y-6">
            {timeline.map((msg) => !("role" in msg) || msg.peer ? (
              <PeerActivity
                inline
                key={`peer:${"role" in msg ? msg.peer?.id : msg.id}`}
                item={msg}
                mailbox={peerMailbox}
                onJumpSession={onJumpSession}
              />
            ) : (
              <ChatMessageRow
                key={msg.id}
                sessionId={session?.summary.id ?? ""}
                msg={msg}
                isLatestMessage={msg === lastMessage}
                isActiveStreaming={
                  session?.summary.status === "working" &&
                  msg === lastMessage &&
                  msg.role === "assistant"
                }
                copied={copiedMsgId === msg.id}
                resolvedTheme={resolvedTheme}
                {...(session?.summary.cwd ? { sessionCwd: session.summary.cwd } : {})}
                onCopy={handleCopyMessage}
                onFork={onForkMessage}
                {...(onRevertMessage ? { onRevert: onRevertMessage } : {})}
                canRevert={session?.summary.status !== "working"}
                {...(onRetryMessage ? { onRetry: onRetryMessage } : {})}
                {...(onContinueTurn ? { onContinueTurn } : {})}
                {...(onConfigureEndpoints ? { onConfigureEndpoints } : {})}
                {...(onEditMessage ? { onEdit: onEditMessage } : {})}
                onOpenArtifact={(art) =>
                  onOpenArtifact(
                    art.sessionId || !session?.summary.id
                      ? art
                      : { ...art, sessionId: session.summary.id },
                  )
                }
                {...(onOpenChangesPane ? { onOpenChangesPane } : {})}
                {...(onOpenAuxTab ? { onOpenAuxTab } : {})}
                {...(onOpenWorkspaceFile ? { onOpenWorkspaceFile } : {})}
                {...(onOpenExternalUrl ? { onOpenExternalUrl } : {})}
                {...(onReadWorkspaceFile ? { onReadWorkspaceFile } : {})}
                onInspectAttachment={setInspectedAttachment}
                streamChoreography={streamChoreography}
                keepWorkCollapsed={keepWorkCollapsed}
                reducedMotion={reducedMotion}
                streamerMode={streamerMode}
                streamerBlurOutputs={streamerBlurOutputs}
                {...(streamerTerms ? { streamerTerms } : {})}
              />
            ))}
          </div>

          {compactionRunning ? (
            <CompactionStepRow compaction={{ status: "running" }} />
          ) : compactionResult ? (
            <CompactionResult status={compactionResult} onDismiss={onDismissCompactionStatus} />
          ) : null}

          {reconnectingNotice && !compactionRunning && session?.summary.status === "working" ? (
            <ReconnectingStatusLine
              notice={reconnectingNotice}
              reducedMotion={reducedMotion}
            />
          ) : null}

          {/* Bidirectional Human-in-the-Loop Tool Approvals */}
          {pendingApprovals.length > 0 && onRespondApproval ? (
            <div className="mt-4 space-y-2">
              {pendingApprovals.map((apr) => (
                <PendingApprovalBanner
                  key={apr.requestId}
                  item={apr}
                  onRespond={onRespondApproval}
                />
              ))}
            </div>
          ) : null}

          {/* Interactive Structured Clarification Cards (`ask_question`) */}
          {pendingQuestions.length > 0 && onRespondQuestion ? (
            <div className="mt-4 space-y-2">
              {pendingQuestions.map((qItem) => (
                <PendingQuestionCard
                  key={qItem.requestId}
                  item={qItem}
                  onRespond={onRespondQuestion}
                />
              ))}
            </div>
          ) : null}

          {/* Mid-Turn Queue Bar (`Sending…` / `Queued` with `Send now`, reorder & remove) */}
          {queuedTurns.length > 0 ? (
            <div
              className="mt-4 space-y-1.5 border-t border-zenshi-border pt-3"
              aria-label="Queued mid-turn messages"
              data-testid="queued-turns-list"
            >
              <div className="text-[11px] font-medium text-zenshi-muted">
                {t("chat.queuedTitle", { count: queuedTurns.length })}
              </div>
              {queuedTurns.map((item, idx) => {
                const isSending = item.mode === "steer";
                return (
                  <div
                    key={item.id}
                    data-testid={`queued-turn-row-${item.id}`}
                    className="flex items-center justify-between gap-2 rounded-md border border-zenshi-border bg-zenshi-card px-3 py-1.5 text-xs"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      {isSending ? (
                        <span
                          className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-zenshi-warning"
                          aria-hidden="true"
                        />
                      ) : null}
                      <span
                        className={`shrink-0 text-[11px] font-medium ${
                          isSending ? "text-zenshi-warning" : "text-zenshi-muted"
                        }`}
                      >
                        {isSending ? t("chat.queueSending") : t("chat.queueQueued")}
                      </span>
                      {item.text.trim() ? (
                        <span className="truncate text-zenshi-fg">{item.text}</span>
                      ) : null}
                      {item.attachments && item.attachments.length > 0 ? (
                        <div className="flex min-w-0 items-center gap-1 overflow-hidden">
                          {item.attachments.map((att) => (
                            <span
                              key={att.id}
                              data-testid={`queued-turn-attachment-${att.id}`}
                              className="inline-flex max-w-44 shrink-0 items-center gap-1 truncate rounded-md border border-zenshi-border bg-zenshi-surface px-1.5 py-0.5 text-[11px] text-zenshi-fg-secondary"
                              title={att.name}
                            >
                              <span className="truncate">{att.name}</span>
                              {att.meta?.lineCount ? (
                                <span className="shrink-0 tabular-nums text-zenshi-muted">
                                  ({att.meta.lineCount}L)
                                </span>
                              ) : null}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {!isSending && onPromoteQueued ? (
                        <button
                          type="button"
                          data-testid={`queued-send-now-${item.id}`}
                          onClick={() => onPromoteQueued(item.id)}
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-surface px-2 text-[11px] font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                        >
                          <ArrowUp className="h-3 w-3" aria-hidden="true" />
                          <span>{t("chat.sendNow")}</span>
                        </button>
                      ) : null}
                      {queuedTurns.length > 1 ? (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveQueued(queuedTurns, item.id, -1)}
                            aria-label="Move queued message up"
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35 motion-reduce:transition-none"
                          >
                            <ArrowUp className="h-3 w-3" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === queuedTurns.length - 1}
                            onClick={() => moveQueued(queuedTurns, item.id, 1)}
                            aria-label="Move queued message down"
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35 motion-reduce:transition-none"
                          >
                            <ArrowDown className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => onCancelQueued(item.id)}
                        aria-label={t("chat.removeQueued")}
                        title={t("chat.removeQueued")}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-danger-soft)] hover:text-zenshi-danger motion-reduce:transition-none"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      )}

      {/* Semantic Turn-State Bottom Horizon Wash (0 opacity when idle, bound strictly to live turn state) */}
      {showScrollBottomBtn && timeline.length > 0 ? (
        <div className="pointer-events-none sticky inset-x-0 bottom-3 z-20 flex justify-center">
          <button
            type="button"
            data-testid="chat-scroll-to-bottom"
            onClick={() => {
              const el = scrollRef.current;
              if (!el) return;
              setStickToBottom(true);
              setShowScrollBottomBtn(false);
              pinScrollToBottom(el, reducedMotion ? "instant" : "smooth");
            }}
            aria-label="Scroll to latest message"
            className="pointer-events-auto inline-flex h-7 items-center gap-1 rounded-full border border-zenshi-border-strong bg-zenshi-card px-3 text-xs text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
            style={{ boxShadow: "var(--zenshi-shadow-sm)" }}
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {/* Sent Attachment Lightbox / Text Inspector (portaled to body so Composer never overlaps) */}
      {inspectedAttachment && typeof document !== "undefined"
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={inspectedAttachment.name}
              data-state="open"
              onClick={() => setInspectedAttachment(null)}
              className="zenshi-scrim fixed inset-0 z-[120] flex items-center justify-center p-6"
              style={{ backgroundColor: "var(--zenshi-scrim)" }}
            >
              <div
                data-state="open"
                onClick={(e) => e.stopPropagation()}
                className="zenshi-dialog max-h-[82vh] w-full max-w-2xl overflow-hidden rounded-2xl border border-zenshi-border-strong bg-zenshi-card p-4"
                style={{ boxShadow: "var(--zenshi-shadow-md)" }}
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-xs font-medium text-zenshi-fg">
                    {inspectedAttachment.name}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    {!inspectedAttachment.previewDataUrl ? (
                      <button
                        type="button"
                        data-testid="pasted-snippet-copy"
                        onClick={() => {
                          const content =
                            inspectedAttachment.textContent ??
                            inspectedAttachment.path ??
                            inspectedAttachment.name;
                          void copyTextToClipboard(content).then((ok) => {
                            if (!ok) return;
                            if (inspectedCopyTimerRef.current) {
                              clearTimeout(inspectedCopyTimerRef.current);
                            }
                            setInspectedCopied(true);
                            inspectedCopyTimerRef.current = setTimeout(() => {
                              inspectedCopyTimerRef.current = null;
                              setInspectedCopied(false);
                            }, 1400);
                          });
                        }}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border px-2 text-xs text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                      >
                        {inspectedCopied ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-zenshi-success" aria-hidden="true" />
                            <span>{t("chat.copied")}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t("chat.copy")}</span>
                          </>
                        )}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setInspectedAttachment(null)}
                      aria-label={t("common.cancel")}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
                {inspectedAttachment.previewDataUrl ? (
                  <div className="flex max-h-[68vh] items-center justify-center overflow-auto rounded-md bg-zenshi-surface p-2">
                    <img
                      src={inspectedAttachment.previewDataUrl}
                      alt={inspectedAttachment.name}
                      className="max-h-[64vh] max-w-full object-contain"
                    />
                  </div>
                ) : (
                  <pre className="max-h-[66vh] overflow-auto rounded-md border border-zenshi-border bg-zenshi-surface p-3 font-mono text-xs text-zenshi-fg-secondary">
                    {inspectedAttachment.textContent ??
                      inspectedAttachment.path ??
                      inspectedAttachment.name}
                  </pre>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
      </div>
    </div>
  );
});
