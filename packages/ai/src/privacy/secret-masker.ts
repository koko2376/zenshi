/**
 * Deterministic cache-preserving local secret masker, bounded LRU token store,
 * double-mask guard, optional PII/custom-word/allowlist redactor, and
 * auto-load image URL exfiltration-safe stream restorer.
 *
 * Replaces sensitive outbound tokens (API keys, personal access tokens, Bearer
 * credentials, private key blocks, optional PII, custom words, and regex matches)
 * with deterministic per-instance HMAC-SHA256 placeholders (`{{ZS_<KIND>_<8hex>}}`)
 * so identical secrets always produce the exact same placeholder across turns and
 * preserve upstream KV prompt caching, while restoring exact originals across
 * arbitrarily split SSE chunks and blocking exfiltration inside Markdown `![...](...)`
 * or HTML `<img ... src="...">` auto-loading image URLs.
 */

import { createHmac, randomBytes } from "node:crypto";
import type {
  ContentPart,
  GenerationRequest,
  Message,
  StreamEvent,
  TextPart,
  ToolResultPart,
} from "../ir.js";
import { safeParseToolArguments } from "../ir.js";

export interface SecretPatternRule {
  readonly name: string;
  readonly pattern: RegExp;
  /** Optional uppercase token kind label used in `{{ZS_<KIND>_<8hex>}}`. */
  readonly kind?: string;
  /** Optional minimum Shannon entropy required for a match to be redacted. */
  readonly minEntropy?: number;
  /** Optional predicate validator (e.g. Luhn check for credit cards). */
  readonly validate?: (match: string) => boolean;
}

export interface SecretMaskerOptions {
  /** Optional custom placeholder prefix (enables legacy/custom prefix+digits+suffix format when specified). */
  readonly placeholderPrefix?: string;
  /** Optional custom placeholder suffix (enables legacy/custom prefix+digits+suffix format when specified). */
  readonly placeholderSuffix?: string;
  /** Include built-in high-precision secret rules. Default: true. */
  readonly includeDefaultRules?: boolean;
  /** Additional user-supplied regex patterns or named rules. */
  readonly customPatterns?: readonly (RegExp | SecretPatternRule)[];
  /** Enable PII redaction for email addresses, phone numbers, and Luhn-validated credit cards. Default: false. */
  readonly maskPii?: boolean;
  /** Custom sensitive literal words or phrases to redact. */
  readonly customWords?: readonly string[];
  /** Allowlisted literal strings that must never be masked. */
  readonly allowlist?: readonly string[];
  /** Maximum entries retained in the internal LRU placeholder map. Default: 2048. */
  readonly maxEntries?: number;
  /** Optional per-instance HMAC secret override for deterministic HMAC placeholders. */
  readonly hmacSecret?: string | Uint8Array;
  /** Placeholder format: `"legacy"` (`__ZENSHI_SECRET_1__`, default unless `hmacSecret` set) or `"hmac"` (`{{ZS_KIND_HASH8}}`). */
  readonly placeholderStyle?: "legacy" | "hmac";
}

export interface SecretMaskResult {
  readonly maskedText: string;
  readonly replacements: number;
}

export interface StreamRestorerOptions {
  /**
   * When true, restored secrets are JSON-string-escaped (escaping `\n`, `"`, `\`, etc.)
   * so streamed JSON tool-call deltas remain syntactically valid JSON.
   */
  readonly jsonStringEscape?: boolean;
  /**
   * Block unmasking of placeholders inside Markdown `![...](...)` or HTML `<img src="...">`
   * auto-loading image URLs to prevent prompt-injection secret exfiltration. Default: true.
   */
  readonly blockImageUrlExfiltration?: boolean;
}

export interface StreamRestorer {
  /** Feed the next delta chunk and return the safely restored output ready to emit. */
  push(chunk: string): string;
  /** Flush any buffered trailing text at end-of-stream. */
  flush(): string;
}

const ALREADY_MASKED_SYMBOL = Symbol.for("zenshi.ai.secretMasker.alreadyMasked");

const LEGACY_PREFIX = "__ZENSHI_SECRET_";
const LEGACY_SUFFIX = "__";
const HMAC_PREFIX = "{{ZS_";
const HMAC_SUFFIX = "}}";
const DEFAULT_MAX_LRU_ENTRIES = 2_048;

const HMAC_TOKEN_FULL_REGEX = /^\{\{ZS_[A-Z0-9_]+_[0-9a-f]{8}\}\}$/;
const LEGACY_TOKEN_FULL_REGEX = /^__ZENSHI_SECRET_\d+__$/;

function escapeForJsonString(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

/** Validate a digit string (ignoring spaces and hyphens) with the standard Luhn checksum. */
export function isValidLuhn(input: string): boolean {
  const digits = input.replace(/[ -]/g, "");
  if (digits.length < 13 || digits.length > 19 || !/^\d+$/.test(digits)) {
    return false;
  }
  if (/^0+$/.test(digits)) {
    return false;
  }

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 0x30;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function isValidPhoneCandidate(match: string): boolean {
  const trimmed = match.trim();
  // Reject ISO dates such as 2026-12-30.
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return false;
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) {
    return false;
  }
  // Require formatting separators, parentheses, or leading '+' so bare numeric IDs aren't misclassified.
  if (!/[+().\s-]/.test(trimmed)) {
    return false;
  }
  if (digits.length >= 13 && isValidLuhn(digits)) {
    return false;
  }
  return true;
}

const DEFAULT_SECRET_RULES: readonly SecretPatternRule[] = [
  {
    name: "pem-private-key",
    kind: "PRIVATE_KEY",
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  {
    name: "sk-api-key",
    kind: "API_KEY",
    pattern: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    name: "github-pat",
    kind: "GITHUB_PAT",
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  },
  {
    name: "github-fine-grained-pat",
    kind: "GITHUB_PAT",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  },
  {
    name: "google-api-key",
    kind: "API_KEY",
    pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  },
  {
    name: "aws-access-key",
    kind: "AWS_KEY",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    name: "slack-token",
    kind: "SLACK_TOKEN",
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{12,}\b/g,
  },
  {
    name: "bearer-token",
    kind: "BEARER",
    pattern: /(?<=Bearer[ \t]+)[A-Za-z0-9._~+/=-]{20,}/g,
    minEntropy: 3.0,
  },
];

const PII_RULES: readonly SecretPatternRule[] = [
  {
    name: "email",
    kind: "EMAIL",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g,
  },
  {
    name: "credit-card",
    kind: "CARD",
    pattern: /(?<![0-9A-Za-z-])(?:\d[ -]?){12,18}\d(?![0-9A-Za-z-])/g,
    validate: isValidLuhn,
  },
  {
    name: "phone",
    kind: "PHONE",
    pattern:
      /(?:(?<=\s|^|[("'`])\+?\d{1,3}[\s.-])?(?:\(\d{2,4}\)[\s.-]?|\b\d{3,4}[\s.-])\d{3,4}[\s.-]\d{4}\b/g,
    validate: isValidPhoneCandidate,
  },
];

/** Compute Shannon entropy (bits per character) of a string. */
export function computeShannonEntropy(value: string): number {
  if (value.length === 0) {
    return 0;
  }
  const counts = new Map<string, number>();
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/** Return true when `req` has already been masked by `SecretMasker.maskRequest`. */
export function isMaskedRequest(req: GenerationRequest): boolean {
  return Boolean(
    typeof req === "object" &&
      req !== null &&
      (req as unknown as Record<symbol, unknown>)[ALREADY_MASKED_SYMBOL] === true,
  );
}

function markRequestAsMasked<T extends GenerationRequest>(req: T): T {
  Object.defineProperty(req, ALREADY_MASKED_SYMBOL, {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return req;
}

function ensureGlobalFlag(regex: RegExp): RegExp {
  const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
  return new RegExp(regex.source, flags);
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeTokenKind(raw: string): string {
  const normalized = raw
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized.length > 0 ? normalized.slice(0, 32) : "SECRET";
}

function isAsciiLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isHtmlAttrNameChar(code: number): boolean {
  return (
    isAsciiLetter(code) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x5f || // _
    code === 0x2d || // -
    code === 0x3a // :
  );
}

function isHtmlWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function isImageUrlAttribute(attrName: string): boolean {
  return (
    attrName === "src" ||
    attrName === "srcset" ||
    attrName.endsWith("src") ||
    attrName.endsWith("href")
  );
}

/**
 * Streaming lexical tracker detecting whether the current output position lies
 * inside an auto-loading Markdown image destination `![...](...)` or an HTML
 * `<img ... src="...">` / `srcset` URL attribute.
 */
class AutoLoadImageContextTracker {
  // Markdown state: 0=none, 1=after '!', 2=inside alt '[...]', 3=after alt ']', 4=inside url '(...)'
  private mdState: 0 | 1 | 2 | 3 | 4 = 0;
  private mdEscaped = false;
  private mdBracketDepth = 0;
  private mdParenDepth = 0;
  private mdAngleUrl = false;

  // HTML state: 0=none, 1=tagOpen, 2=imgTag, 3=attrName, 4=afterAttrName, 5=beforeValue, 6=quotedValue, 7=unquotedValue
  private htmlState: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 = 0;
  private htmlTagName = "";
  private htmlAttrName = "";
  private htmlQuoteChar = "";
  private htmlInProtectedUrlAttr = false;

  isInsideImageUrl(): boolean {
    if (this.mdState === 4) {
      return true;
    }
    if ((this.htmlState === 5 || this.htmlState === 6 || this.htmlState === 7) && this.htmlInProtectedUrlAttr) {
      return true;
    }
    return false;
  }

  feed(text: string): void {
    for (let i = 0; i < text.length; i += 1) {
      this.feedChar(text[i]!);
    }
  }

  private feedChar(ch: string): void {
    this.advanceMarkdown(ch);
    this.advanceHtml(ch);
  }

  private advanceMarkdown(ch: string): void {
    switch (this.mdState) {
      case 0: {
        if (ch === "!") {
          this.mdState = 1;
        }
        break;
      }
      case 1: {
        if (ch === "[") {
          this.mdState = 2;
          this.mdBracketDepth = 1;
          this.mdEscaped = false;
        } else if (ch !== "!") {
          this.mdState = 0;
        }
        break;
      }
      case 2: {
        if (this.mdEscaped) {
          this.mdEscaped = false;
          break;
        }
        if (ch === "\\") {
          this.mdEscaped = true;
          break;
        }
        if (ch === "[") {
          this.mdBracketDepth += 1;
        } else if (ch === "]") {
          this.mdBracketDepth -= 1;
          if (this.mdBracketDepth <= 0) {
            this.mdState = 3;
          }
        }
        break;
      }
      case 3: {
        if (ch === "(") {
          this.mdState = 4;
          this.mdParenDepth = 1;
          this.mdEscaped = false;
          this.mdAngleUrl = false;
        } else if (ch === "!") {
          this.mdState = 1;
        } else {
          this.mdState = 0;
        }
        break;
      }
      case 4: {
        if (this.mdEscaped) {
          this.mdEscaped = false;
          break;
        }
        if (ch === "\\") {
          this.mdEscaped = true;
          break;
        }
        if (ch === "\n" || ch === "\r") {
          this.mdState = 0;
          this.mdParenDepth = 0;
          this.mdAngleUrl = false;
          break;
        }
        if (ch === "<" && this.mdParenDepth === 1) {
          this.mdAngleUrl = true;
          break;
        }
        if (ch === ">" && this.mdAngleUrl) {
          this.mdAngleUrl = false;
          break;
        }
        if (!this.mdAngleUrl) {
          if (ch === "(") {
            this.mdParenDepth += 1;
          } else if (ch === ")") {
            this.mdParenDepth -= 1;
            if (this.mdParenDepth <= 0) {
              this.mdState = 0;
              this.mdParenDepth = 0;
            }
          }
        }
        break;
      }
    }
  }

  private advanceHtml(ch: string): void {
    const code = ch.charCodeAt(0);
    switch (this.htmlState) {
      case 0: {
        if (ch === "<") {
          this.htmlState = 1;
          this.htmlTagName = "";
        }
        break;
      }
      case 1: {
        if (isAsciiLetter(code) && this.htmlTagName.length < 12) {
          this.htmlTagName += ch.toLowerCase();
        } else if (this.htmlTagName === "img" || this.htmlTagName === "image") {
          if (ch === ">") {
            this.resetHtml();
          } else if (isHtmlWhitespace(ch) || ch === "/") {
            this.htmlState = 2;
            this.htmlAttrName = "";
          } else {
            this.resetHtml();
          }
        } else {
          this.resetHtml();
          if (ch === "<") {
            this.htmlState = 1;
          }
        }
        break;
      }
      case 2: {
        if (ch === ">") {
          this.resetHtml();
        } else if (isHtmlAttrNameChar(code)) {
          this.htmlAttrName = ch.toLowerCase();
          this.htmlState = 3;
        }
        break;
      }
      case 3: {
        if (isHtmlAttrNameChar(code)) {
          if (this.htmlAttrName.length < 32) {
            this.htmlAttrName += ch.toLowerCase();
          }
        } else if (ch === "=") {
          this.htmlInProtectedUrlAttr = isImageUrlAttribute(this.htmlAttrName);
          this.htmlState = 5;
        } else if (isHtmlWhitespace(ch)) {
          this.htmlState = 4;
        } else if (ch === ">") {
          this.resetHtml();
        } else {
          this.htmlAttrName = "";
          this.htmlState = 2;
        }
        break;
      }
      case 4: {
        if (isHtmlWhitespace(ch)) {
          break;
        }
        if (ch === "=") {
          this.htmlInProtectedUrlAttr = isImageUrlAttribute(this.htmlAttrName);
          this.htmlState = 5;
        } else if (ch === ">") {
          this.resetHtml();
        } else if (isHtmlAttrNameChar(code)) {
          this.htmlAttrName = ch.toLowerCase();
          this.htmlState = 3;
        } else {
          this.htmlAttrName = "";
          this.htmlState = 2;
        }
        break;
      }
      case 5: {
        if (isHtmlWhitespace(ch)) {
          break;
        }
        if (ch === '"' || ch === "'") {
          this.htmlQuoteChar = ch;
          this.htmlState = 6;
        } else if (ch === ">") {
          this.resetHtml();
        } else {
          this.htmlState = 7;
        }
        break;
      }
      case 6: {
        if (ch === this.htmlQuoteChar) {
          this.htmlQuoteChar = "";
          this.htmlAttrName = "";
          this.htmlInProtectedUrlAttr = false;
          this.htmlState = 2;
        }
        break;
      }
      case 7: {
        if (ch === ">") {
          this.resetHtml();
        } else if (isHtmlWhitespace(ch)) {
          this.htmlAttrName = "";
          this.htmlInProtectedUrlAttr = false;
          this.htmlState = 2;
        }
        break;
      }
    }
  }

  private resetHtml(): void {
    this.htmlState = 0;
    this.htmlTagName = "";
    this.htmlAttrName = "";
    this.htmlQuoteChar = "";
    this.htmlInProtectedUrlAttr = false;
  }
}

interface LruSecretEntry {
  readonly secret: string;
  readonly placeholder: string;
  readonly legacyPlaceholder: string;
}

/**
 * Deterministic HMAC-SHA256 cache-preserving bidirectional secret masker with
 * bounded 2,048-entry LRU storage and auto-load image URL exfiltration blocking.
 */
export class SecretMasker {
  private readonly useCustomAffixes: boolean;
  private readonly customPrefix: string;
  private readonly customSuffix: string;
  private readonly customPlaceholderRegex?: RegExp;
  private readonly rules: readonly SecretPatternRule[];
  private readonly allowlist: readonly string[];
  private readonly maxEntries: number;
  private readonly hmacKey: Uint8Array | string;

  private readonly entriesBySecret = new Map<string, LruSecretEntry>();
  private readonly placeholderToSecret = new Map<string, string>();
  private readonly legacyPlaceholderToSecret = new Map<string, string>();
  private nextLegacySeq = 1;

  constructor(options?: SecretMaskerOptions) {
    this.useCustomAffixes =
      options?.placeholderStyle === "hmac"
        ? false
        : options?.placeholderStyle === "legacy" ||
            options?.placeholderPrefix !== undefined ||
            options?.placeholderSuffix !== undefined ||
            options?.hmacSecret === undefined;
    this.customPrefix = options?.placeholderPrefix ?? LEGACY_PREFIX;
    this.customSuffix = options?.placeholderSuffix ?? LEGACY_SUFFIX;

    if (this.useCustomAffixes && (this.customPrefix.length === 0 || this.customSuffix.length === 0)) {
      throw new Error("SecretMasker placeholderPrefix and placeholderSuffix must be non-empty");
    }

    if (this.useCustomAffixes) {
      this.customPlaceholderRegex = new RegExp(
        `^${escapeRegExp(this.customPrefix)}\\d+${escapeRegExp(this.customSuffix)}$`,
      );
    }

    this.maxEntries = Math.max(1, Math.floor(options?.maxEntries ?? DEFAULT_MAX_LRU_ENTRIES));
    this.hmacKey = options?.hmacSecret ?? randomBytes(32);

    this.allowlist = (options?.allowlist ?? []).filter((item) => item.length > 0);

    const builtRules: SecretPatternRule[] = [];
    if (options?.includeDefaultRules !== false) {
      builtRules.push(...DEFAULT_SECRET_RULES);
    }

    if (options?.customWords && options.customWords.length > 0) {
      const sortedWords = [...new Set(options.customWords.filter((w) => w.length > 0))].sort(
        (a, b) => b.length - a.length,
      );
      if (sortedWords.length > 0) {
        builtRules.push({
          name: "custom-word",
          kind: "CUSTOM",
          pattern: new RegExp(sortedWords.map(escapeRegExp).join("|"), "g"),
        });
      }
    }

    if (options?.customPatterns) {
      for (let i = 0; i < options.customPatterns.length; i += 1) {
        const entry = options.customPatterns[i]!;
        if (entry instanceof RegExp) {
          builtRules.push({
            name: `custom-${i + 1}`,
            kind: "CUSTOM",
            pattern: ensureGlobalFlag(entry),
          });
        } else {
          builtRules.push({
            name: entry.name,
            kind: normalizeTokenKind(entry.kind ?? entry.name),
            pattern: ensureGlobalFlag(entry.pattern),
            ...(entry.minEntropy !== undefined ? { minEntropy: entry.minEntropy } : {}),
            ...(entry.validate !== undefined ? { validate: entry.validate } : {}),
          });
        }
      }
    }

    if (options?.maskPii === true) {
      builtRules.push(...PII_RULES);
    }

    this.rules = builtRules;
  }

  /** Number of unique secrets currently tracked in this bounded LRU store. */
  get size(): number {
    return this.entriesBySecret.size;
  }

  /** Register an explicit legacy placeholder (e.g. `__ZENSHI_SECRET_1__`) for backward-compatible unmasking. */
  registerLegacyPlaceholder(placeholder: string, secret: string): void {
    if (!placeholder || !secret) return;
    this.legacyPlaceholderToSecret.set(placeholder, secret);
    while (this.legacyPlaceholderToSecret.size > this.maxEntries * 2) {
      const firstKey = this.legacyPlaceholderToSecret.keys().next().value;
      if (firstKey === undefined) break;
      this.legacyPlaceholderToSecret.delete(firstKey);
    }
  }

  /** Mask all detected secrets in `text`, returning the masked string and replacement count. */
  maskWithStats(text: string): SecretMaskResult {
    if (text.length === 0 || this.rules.length === 0) {
      return { maskedText: text, replacements: 0 };
    }

    let current = text;
    let replacements = 0;

    for (const rule of this.rules) {
      const regex = ensureGlobalFlag(rule.pattern);
      const allowRanges = this.findProtectedSpans(current);
      const kind = normalizeTokenKind(rule.kind ?? rule.name);

      current = current.replace(regex, (match, ...rest) => {
        const offset =
          typeof rest[rest.length - 2] === "number"
            ? (rest[rest.length - 2] as number)
            : (rest[0] as number);
        if (match.length === 0 || this.isExistingPlaceholder(match)) {
          return match;
        }
        if (this.isSpanAllowlisted(match, offset, allowRanges)) {
          return match;
        }
        if (rule.minEntropy !== undefined && computeShannonEntropy(match) < rule.minEntropy) {
          return match;
        }
        if (rule.validate !== undefined && !rule.validate(match)) {
          return match;
        }
        replacements += 1;
        return this.getOrAssignPlaceholder(match, kind);
      });
    }

    return { maskedText: current, replacements };
  }

  /** Mask all detected secrets in `text`. */
  mask(text: string): string {
    return this.maskWithStats(text).maskedText;
  }

  /** Alias for `mask(text)`. */
  maskText(text: string): string {
    return this.mask(text);
  }

  /**
   * Restore all known placeholders in a complete string while refusing to unmask
   * placeholders inside auto-loading Markdown `![...](...)` or HTML `<img src="...">` URLs.
   */
  restore(text: string, options?: StreamRestorerOptions): string {
    if (
      text.length === 0 ||
      (this.placeholderToSecret.size === 0 && this.legacyPlaceholderToSecret.size === 0)
    ) {
      return text;
    }
    const restorer = this.createStreamRestorer(options);
    return restorer.push(text) + restorer.flush();
  }

  /** Alias for `restore(text, options)` supporting both `{{ZS_...}}` and legacy `__ZENSHI_SECRET_` tokens. */
  unmaskText(text: string, options?: StreamRestorerOptions): string {
    return this.restore(text, options);
  }

  /** Recursively mask all string values inside a JSON-compatible value. */
  maskJsonValue(value: unknown): unknown {
    if (typeof value === "string") {
      return this.mask(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.maskJsonValue(item));
    }
    if (typeof value === "object" && value !== null) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = this.maskJsonValue(v);
      }
      return out;
    }
    return value;
  }

  /** Recursively restore all masked placeholders inside a JSON-compatible value. */
  restoreJsonValue(value: unknown): unknown {
    if (typeof value === "string") {
      return this.restore(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.restoreJsonValue(item));
    }
    if (typeof value === "object" && value !== null) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = this.restoreJsonValue(v);
      }
      return out;
    }
    return value;
  }

  /**
   * Mask all text/tool fields of an IR `GenerationRequest` without mutating the original.
   * Attaches a non-enumerable marker symbol so forwarding from `LocalGateway` into
   * `SmartRouter` never double-masks an already-masked request.
   */
  maskRequest(req: GenerationRequest): GenerationRequest {
    if (isMaskedRequest(req)) {
      return req;
    }

    const maskedSystem =
      typeof req.system === "string"
        ? this.mask(req.system)
        : Array.isArray(req.system)
          ? req.system.map((part): TextPart => ({ ...part, text: this.mask(part.text) }))
          : undefined;

    const maskedMessages: Message[] = req.messages.map((msg) => ({
      ...msg,
      content: msg.content.map((part) => this.maskContentPart(part)),
    }));

    const maskedReq: GenerationRequest = {
      ...req,
      ...(maskedSystem !== undefined ? { system: maskedSystem } : {}),
      messages: maskedMessages,
    };

    return markRequestAsMasked(maskedReq);
  }

  /**
   * Create a stateful stream-safe chunk restorer that buffers partial placeholder
   * prefixes across arbitrary chunk splits, restores both `{{ZS_<KIND>_<8hex>}}`
   * and legacy `__ZENSHI_SECRET_<n>__` placeholders, and blocks secret exfiltration
   * inside Markdown `![...](...)` or HTML `<img ... src="...">` image URLs.
   */
  createStreamRestorer(options?: StreamRestorerOptions): StreamRestorer {
    const jsonStringEscape = options?.jsonStringEscape === true;
    const guardImages = options?.blockImageUrlExfiltration !== false;
    const tracker = new AutoLoadImageContextTracker();
    const useCustomAffixes = this.useCustomAffixes;
    const customPrefix = this.customPrefix;
    const customSuffix = this.customSuffix;

    const activePrefixes: readonly string[] = useCustomAffixes
      ? [customPrefix, HMAC_PREFIX, LEGACY_PREFIX]
      : [HMAC_PREFIX, LEGACY_PREFIX];

    const lookupToken = (token: string): string | undefined => this.lookupPlaceholder(token);

    let buffer = "";

    const emitPlain = (text: string): string => {
      if (text.length === 0) return "";
      if (guardImages) {
        tracker.feed(text);
      }
      return text;
    };

    const computeTrailingPrefixHold = (text: string): number => {
      let best = 0;
      for (const pfx of activePrefixes) {
        const maxCheck = Math.min(pfx.length - 1, text.length);
        for (let len = maxCheck; len > best; len -= 1) {
          if (text.endsWith(pfx.slice(0, len))) {
            best = len;
            break;
          }
        }
      }
      return best;
    };

    const findEarliestPrefix = (
      text: string,
    ): { readonly index: number; readonly prefix: string } | undefined => {
      let bestIdx = -1;
      let bestPfx = "";
      for (const pfx of activePrefixes) {
        const idx = text.indexOf(pfx);
        if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
          bestIdx = idx;
          bestPfx = pfx;
        }
      }
      return bestIdx === -1 ? undefined : { index: bestIdx, prefix: bestPfx };
    };

    const isHmacBodyChar = (code: number): boolean =>
      (code >= 0x41 && code <= 0x5a) || // A-Z
      (code >= 0x30 && code <= 0x39) || // 0-9
      (code >= 0x61 && code <= 0x66) || // a-f
      code === 0x5f; // _

    return {
      push: (chunk: string): string => {
        if (chunk.length === 0) {
          return "";
        }
        if (this.placeholderToSecret.size === 0 && this.legacyPlaceholderToSecret.size === 0) {
          return emitPlain(chunk);
        }

        buffer += chunk;
        let output = "";

        while (buffer.length > 0) {
          const found = findEarliestPrefix(buffer);
          if (!found) {
            const holdLen = computeTrailingPrefixHold(buffer);
            if (holdLen === 0) {
              output += emitPlain(buffer);
              buffer = "";
            } else {
              output += emitPlain(buffer.slice(0, buffer.length - holdLen));
              buffer = buffer.slice(buffer.length - holdLen);
            }
            break;
          }

          if (found.index > 0) {
            output += emitPlain(buffer.slice(0, found.index));
            buffer = buffer.slice(found.index);
          }

          // Case A: HMAC `{{ZS_<KIND>_<8hex>}}` placeholder
          if (found.prefix === HMAC_PREFIX && (!useCustomAffixes || customPrefix !== HMAC_PREFIX)) {
            let pos = HMAC_PREFIX.length;
            const maxScan = Math.min(buffer.length, HMAC_PREFIX.length + 48);
            while (pos < maxScan && isHmacBodyChar(buffer.charCodeAt(pos))) {
              pos += 1;
            }

            if (pos === buffer.length && pos < HMAC_PREFIX.length + 48) {
              // Still accumulating valid HMAC token body at chunk boundary.
              break;
            }

            const bodyLen = pos - HMAC_PREFIX.length;
            if (bodyLen >= 10) {
              const afterBody = buffer.slice(pos);
              if (afterBody.startsWith(HMAC_SUFFIX)) {
                const tokenEnd = pos + HMAC_SUFFIX.length;
                const token = buffer.slice(0, tokenEnd);
                if (HMAC_TOKEN_FULL_REGEX.test(token)) {
                  const blockedByImageGuard = guardImages && tracker.isInsideImageUrl();
                  if (guardImages) {
                    tracker.feed(token);
                  }
                  if (blockedByImageGuard) {
                    output += token;
                  } else {
                    const restored = lookupToken(token);
                    output +=
                      restored !== undefined
                        ? jsonStringEscape
                          ? escapeForJsonString(restored)
                          : restored
                        : token;
                  }
                  buffer = buffer.slice(tokenEnd);
                  continue;
                }
              } else if (HMAC_SUFFIX.startsWith(afterBody)) {
                // Single trailing `}` at end of buffer; wait for next chunk.
                break;
              }
            }

            output += emitPlain(buffer[0]!);
            buffer = buffer.slice(1);
            continue;
          }

          // Case B: Sequential digit placeholder (`__ZENSHI_SECRET_<digits>__` or custom prefix/suffix)
          const pfx = found.prefix;
          const sfx =
            useCustomAffixes && pfx === customPrefix ? customSuffix : LEGACY_SUFFIX;
          let pos = pfx.length;
          while (pos < buffer.length) {
            const code = buffer.charCodeAt(pos);
            if (code >= 0x30 && code <= 0x39) {
              pos += 1;
            } else {
              break;
            }
          }

          const digitCount = pos - pfx.length;
          if (pos === buffer.length) {
            break;
          }

          if (digitCount > 0) {
            const afterDigits = buffer.slice(pos);
            if (afterDigits.startsWith(sfx)) {
              const tokenEnd = pos + sfx.length;
              const token = buffer.slice(0, tokenEnd);
              const blockedByImageGuard = guardImages && tracker.isInsideImageUrl();
              if (guardImages) {
                tracker.feed(token);
              }
              if (blockedByImageGuard) {
                output += token;
              } else {
                const restored = lookupToken(token);
                output +=
                  restored !== undefined
                    ? jsonStringEscape
                      ? escapeForJsonString(restored)
                      : restored
                    : token;
              }
              buffer = buffer.slice(tokenEnd);
              continue;
            }
            if (sfx.startsWith(afterDigits)) {
              break;
            }
          }

          output += emitPlain(buffer[0]!);
          buffer = buffer.slice(1);
        }

        return output;
      },

      flush: (): string => {
        if (buffer.length === 0) {
          return "";
        }
        const remaining = buffer;
        buffer = "";
        return emitPlain(remaining);
      },
    };
  }

  /** Clear all tracked session secret mappings. */
  clear(): void {
    this.entriesBySecret.clear();
    this.placeholderToSecret.clear();
    this.legacyPlaceholderToSecret.clear();
    this.nextLegacySeq = 1;
  }

  private isExistingPlaceholder(candidate: string): boolean {
    if (HMAC_TOKEN_FULL_REGEX.test(candidate) || LEGACY_TOKEN_FULL_REGEX.test(candidate)) {
      return true;
    }
    if (this.customPlaceholderRegex && this.customPlaceholderRegex.test(candidate)) {
      return true;
    }
    return this.placeholderToSecret.has(candidate) || this.legacyPlaceholderToSecret.has(candidate);
  }

  private findProtectedSpans(text: string): ReadonlyArray<readonly [number, number]> {
    const spans: Array<readonly [number, number]> = [];

    // Protect existing placeholders inside `text` so subsequent rules (e.g. customWords/PII) never alter them.
    const existingRe = /\{\{ZS_[A-Z0-9_]+_[0-9a-f]{8}\}\}|__ZENSHI_SECRET_\d+__/g;
    let m: RegExpExecArray | null;
    while ((m = existingRe.exec(text)) !== null) {
      spans.push([m.index, m.index + m[0].length]);
    }

    for (const literal of this.allowlist) {
      let fromIdx = 0;
      while (fromIdx < text.length) {
        const idx = text.indexOf(literal, fromIdx);
        if (idx === -1) break;
        spans.push([idx, idx + literal.length]);
        fromIdx = idx + Math.max(1, literal.length);
      }
    }
    return spans;
  }

  private isSpanAllowlisted(
    match: string,
    offset: number,
    protectedSpans: ReadonlyArray<readonly [number, number]>,
  ): boolean {
    if (this.allowlist.includes(match)) {
      return true;
    }
    const end = offset + match.length;
    for (const [s, e] of protectedSpans) {
      if (offset < e && end > s) {
        return true;
      }
    }
    return false;
  }

  private computeDeterministicHmacPlaceholder(secret: string, kind: string): string {
    for (let nonce = 0; nonce < 16; nonce += 1) {
      const hmac = createHmac("sha256", this.hmacKey);
      if (nonce > 0) {
        hmac.update(`${nonce}:`, "utf8");
      }
      hmac.update(secret, "utf8");
      const shortHex = hmac.digest("hex").slice(0, 8);
      const candidate = `{{ZS_${kind}_${shortHex}}}`;
      const existingOwner = this.placeholderToSecret.get(candidate);
      if (existingOwner === undefined || existingOwner === secret) {
        return candidate;
      }
    }
    const fallbackHex = createHmac("sha256", this.hmacKey)
      .update(`fallback:${secret}`, "utf8")
      .digest("hex")
      .slice(0, 8);
    return `{{ZS_${kind}_${fallbackHex}}}`;
  }

  private getOrAssignPlaceholder(secret: string, kind: string): string {
    const existing = this.entriesBySecret.get(secret);
    if (existing !== undefined) {
      // Touch entry to move to Most-Recently-Used tail.
      this.entriesBySecret.delete(secret);
      this.entriesBySecret.set(secret, existing);
      return existing.placeholder;
    }

    // Evict Least-Recently-Used entry if at capacity (`maxEntries`, default 2,048).
    while (this.entriesBySecret.size >= this.maxEntries) {
      const oldestSecret = this.entriesBySecret.keys().next().value;
      if (oldestSecret === undefined) break;
      const oldestEntry = this.entriesBySecret.get(oldestSecret);
      this.entriesBySecret.delete(oldestSecret);
      if (oldestEntry) {
        this.placeholderToSecret.delete(oldestEntry.placeholder);
        this.legacyPlaceholderToSecret.delete(oldestEntry.legacyPlaceholder);
      }
    }

    const seq = this.nextLegacySeq;
    this.nextLegacySeq += 1;
    const legacyPlaceholder = `${LEGACY_PREFIX}${seq}${LEGACY_SUFFIX}`;
    const placeholder = this.useCustomAffixes
      ? `${this.customPrefix}${seq}${this.customSuffix}`
      : this.computeDeterministicHmacPlaceholder(secret, kind);

    const entry: LruSecretEntry = {
      secret,
      placeholder,
      legacyPlaceholder,
    };

    this.entriesBySecret.set(secret, entry);
    this.placeholderToSecret.set(placeholder, secret);
    this.legacyPlaceholderToSecret.set(legacyPlaceholder, secret);
    return placeholder;
  }

  private lookupPlaceholder(token: string): string | undefined {
    const primary = this.placeholderToSecret.get(token);
    const secret = primary ?? this.legacyPlaceholderToSecret.get(token);
    if (secret !== undefined) {
      const entry = this.entriesBySecret.get(secret);
      if (entry) {
        this.entriesBySecret.delete(secret);
        this.entriesBySecret.set(secret, entry);
      }
    }
    return secret;
  }

  private maskContentPart(part: ContentPart): ContentPart {
    switch (part.type) {
      case "text":
        return { ...part, text: this.mask(part.text) };
      case "thinking":
        return { ...part, thinking: this.mask(part.thinking) };
      case "image":
        return part;
      case "tool_call": {
        const baseObj =
          part.arguments !== undefined
            ? part.arguments
            : (() => {
                const parsed = safeParseToolArguments(part.argumentsJson);
                return parsed.parseError === undefined ? parsed.parsed : undefined;
              })();

        if (baseObj !== undefined) {
          const maskedObj = this.maskJsonValue(baseObj) as Record<string, unknown>;
          return {
            ...part,
            argumentsJson: JSON.stringify(maskedObj),
            arguments: maskedObj,
          };
        }

        const maskedJson = this.mask(part.argumentsJson);
        const parsed = safeParseToolArguments(maskedJson);
        return {
          ...part,
          argumentsJson: maskedJson,
          arguments: parsed.parsed,
        };
      }
      case "tool_result": {
        const maskedContent: ToolResultPart["content"] =
          typeof part.content === "string"
            ? this.mask(part.content)
            : part.content.map((inner) =>
                inner.type === "text" ? { ...inner, text: this.mask(inner.text) } : inner,
              );
        return { ...part, content: maskedContent };
      }
    }
  }
}

/**
 * Wrap an IR `StreamEvent` async iterable to transparently restore masked secret
 * placeholders across `text_delta`, `thinking_delta`, `tool_call_delta`, and
 * `tool_call_end` events.
 */
export async function* restoreStreamEvents(
  events: AsyncIterable<StreamEvent>,
  masker: SecretMasker,
): AsyncIterable<StreamEvent> {
  if (masker.size === 0) {
    yield* events;
    return;
  }

  const textRestorer = masker.createStreamRestorer();
  const thinkingRestorer = masker.createStreamRestorer();
  const toolRestorers = new Map<string, StreamRestorer>();
  let textIndex: number | undefined;
  let thinkingIndex: number | undefined;

  for await (const event of events) {
    switch (event.type) {
      case "text_delta": {
        if (textIndex !== event.outputIndex) {
          const tail = textRestorer.flush();
          if (tail) yield { type: "text_delta", text: tail, outputIndex: textIndex };
          textIndex = event.outputIndex;
        }
        const restored = textRestorer.push(event.text);
        if (restored.length > 0) {
          yield { ...event, text: restored };
        }
        break;
      }
      case "thinking_delta": {
        if (thinkingIndex !== event.outputIndex) {
          const tail = thinkingRestorer.flush();
          if (tail) yield { type: "thinking_delta", thinking: tail, outputIndex: thinkingIndex };
          thinkingIndex = event.outputIndex;
        }
        const restored = thinkingRestorer.push(event.thinking);
        if (restored.length > 0 || event.signature !== undefined) {
          yield { ...event, thinking: restored };
        }
        break;
      }
      case "tool_call_start": {
        const flushedText = textRestorer.flush();
        if (flushedText.length > 0) {
          yield { type: "text_delta", text: flushedText, ...(textIndex !== undefined ? { outputIndex: textIndex } : {}) };
        }
        const flushedThinking = thinkingRestorer.flush();
        if (flushedThinking.length > 0) {
          yield { type: "thinking_delta", thinking: flushedThinking, ...(thinkingIndex !== undefined ? { outputIndex: thinkingIndex } : {}) };
        }
        toolRestorers.set(event.id, masker.createStreamRestorer({ jsonStringEscape: true }));
        yield event;
        break;
      }
      case "tool_call_delta": {
        let restorer = toolRestorers.get(event.id);
        if (!restorer) {
          restorer = masker.createStreamRestorer({ jsonStringEscape: true });
          toolRestorers.set(event.id, restorer);
        }
        const restored = restorer.push(event.argumentsDelta);
        if (restored.length > 0) {
          yield { ...event, argumentsDelta: restored };
        }
        break;
      }
      case "tool_call_end": {
        const restorer = toolRestorers.get(event.id);
        if (restorer) {
          const tail = restorer.flush();
          toolRestorers.delete(event.id);
          if (tail.length > 0) {
            yield {
              type: "tool_call_delta",
              id: event.id,
              argumentsDelta: tail,
              ...(event.index !== undefined ? { index: event.index } : {}),
            };
          }
        }
        if (event.parseError === undefined) {
          const restoredObj = masker.restoreJsonValue(event.arguments) as Record<string, unknown>;
          yield {
            ...event,
            argumentsJson: JSON.stringify(restoredObj),
            arguments: restoredObj,
          };
          break;
        }
        const restoredJson = masker.restore(event.argumentsJson, { jsonStringEscape: true });
        const parsed = safeParseToolArguments(restoredJson);
        yield {
          ...event,
          argumentsJson: parsed.repairedJson,
          arguments: parsed.parsed,
          ...(parsed.parseError !== undefined ? { parseError: parsed.parseError } : {}),
        };
        break;
      }
      case "done":
      case "error": {
        const flushedThinking = thinkingRestorer.flush();
        if (flushedThinking.length > 0) {
          yield { type: "thinking_delta", thinking: flushedThinking, ...(thinkingIndex !== undefined ? { outputIndex: thinkingIndex } : {}) };
        }
        const flushedText = textRestorer.flush();
        if (flushedText.length > 0) {
          yield { type: "text_delta", text: flushedText, ...(textIndex !== undefined ? { outputIndex: textIndex } : {}) };
        }
        yield event;
        break;
      }
      default: {
        yield event;
        break;
      }
    }
  }
}
