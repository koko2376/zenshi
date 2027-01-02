/**
 * Optional local loopback HTTP gateway for `@zenshi/ai`.
 *
 * Strictly bound to loopback (`127.0.0.1` by default; non-loopback hosts are
 * rejected). Accepts all 4 wire dialects:
 *   - `POST /v1/chat/completions` (`openai-chat`)
 *   - `POST /v1/responses` (`openai-responses`)
 *   - `POST /v1/messages` (`anthropic-messages`)
 *   - `POST /v1beta/models/:modelAction` (`gemini`)
 * plus `GET /healthz`, translating seamlessly through `SmartRouter`,
 * `AccountPool`, and optional `SecretMasker` to any upstream dialect.
 */

import { createHash, randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { collectStreamResponse, type ProtocolDialect } from "../ir.js";
import type { SecretMasker } from "../privacy/secret-masker.js";
import type { SmartRouter } from "../router/client.js";
import { formatSseEvent } from "../sse.js";
import { getTranslator } from "../translators/index.js";

const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const GEMINI_PATH_REGEX =
  /^\/v1beta\/models\/([^:]+):(streamGenerateContent|generateContent)$/;
const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MiB

export interface LocalGatewayOptions {
  readonly router: SmartRouter;
  /** Strictly loopback bind host. Default: `"127.0.0.1"`. */
  readonly host?: string;
  /** Listen port (`0` selects an OS-assigned ephemeral port). Default: `0`. */
  readonly port?: number;
  /** Optional local bearer / x-api-key authentication token for defense-in-depth. */
  readonly localAuthToken?: string;
  /** Optional secret masker override applied to requests through this gateway. */
  readonly secretMasker?: SecretMasker;
  /** Maximum accepted JSON request body size in bytes. Default: 10 MiB. */
  readonly maxBodyBytes?: number;
}

export interface LocalGatewayAddress {
  readonly host: string;
  readonly port: number;
  readonly url: string;
}

interface MatchedRoute {
  readonly dialect: ProtocolDialect;
  readonly modelFromPath?: string;
  readonly forceStream?: boolean;
}

function assertLoopbackHost(host: string): string {
  const normalized = host.trim().toLowerCase();
  if (!ALLOWED_LOOPBACK_HOSTS.has(normalized)) {
    throw new Error(
      `LocalGateway must bind strictly to a loopback address (127.0.0.1, ::1, or localhost); rejected "${host}"`,
    );
  }
  return host.trim();
}

function matchDialectRoute(pathname: string, searchParams: URLSearchParams): MatchedRoute | undefined {
  if (pathname === "/v1/chat/completions") {
    return { dialect: "openai-chat" };
  }
  if (pathname === "/v1/responses") {
    return { dialect: "openai-responses" };
  }
  if (pathname === "/v1/messages") {
    return { dialect: "anthropic-messages" };
  }
  const geminiMatch = GEMINI_PATH_REGEX.exec(pathname);
  if (geminiMatch && geminiMatch[1] && geminiMatch[2]) {
    const modelFromPath = decodeURIComponent(geminiMatch[1]);
    const action = geminiMatch[2];
    const forceStream =
      action === "streamGenerateContent" || searchParams.get("alt") === "sse";
    return { dialect: "gemini", modelFromPath, forceStream };
  }
  return undefined;
}

function writeJson(
  res: ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
): void {
  const encoded = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(encoded, "utf8"),
  });
  res.end(encoded);
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeded limit of ${maxBytes} bytes`);
    this.name = "PayloadTooLargeError";
  }
}

async function readJsonBody(req: IncomingMessage, maxBodyBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    totalBytes += buf.byteLength;
    if (totalBytes > maxBodyBytes) {
      throw new PayloadTooLargeError(maxBodyBytes);
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw.length === 0) {
    return {};
  }
  return JSON.parse(raw) as unknown;
}

function verifyLocalAuth(req: IncomingMessage, expectedToken: string): boolean {
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth === `Bearer ${expectedToken}`) {
    return true;
  }
  const xApiKey = req.headers["x-api-key"];
  if (typeof xApiKey === "string" && xApiKey === expectedToken) {
    return true;
  }
  const googKey = req.headers["x-goog-api-key"];
  if (typeof googKey === "string" && googKey === expectedToken) {
    return true;
  }
  return false;
}

/**
 * Local loopback HTTP server bridging all 4 LLM wire dialects through
 * `@zenshi/ai`'s unified `SmartRouter`.
 */
export class LocalGateway {
  private readonly router: SmartRouter;
  private readonly host: string;
  private readonly port: number;
  private readonly localAuthToken?: string;
  private readonly secretMasker?: SecretMasker;
  private readonly maxBodyBytes: number;
  private server: Server | undefined;
  private boundAddress: LocalGatewayAddress | undefined;
  // Only an item previously issued through this gateway may return to its upstream route.
  private readonly reasoningReceipts = new Map<string, string>();

  constructor(options: LocalGatewayOptions) {
    this.router = options.router;
    this.host = assertLoopbackHost(options.host ?? "127.0.0.1");
    this.port = options.port ?? 0;
    this.localAuthToken = options.localAuthToken;
    this.secretMasker = options.secretMasker;
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  }

  /** Bound address once `start()` has resolved. */
  get address(): LocalGatewayAddress | undefined {
    return this.boundAddress;
  }

  /** Start listening on the configured loopback interface. */
  async start(): Promise<LocalGatewayAddress> {
    if (this.server && this.boundAddress) {
      return this.boundAddress;
    }

    const server = createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        server.off("listening", onListening);
        reject(err);
      };
      const onListening = (): void => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.port, this.host);
    });

    const info = server.address() as AddressInfo | null;
    if (!info) {
      server.close();
      throw new Error("LocalGateway failed to determine bound socket address");
    }

    const formattedHost = info.address.includes(":") ? `[${info.address}]` : info.address;
    this.server = server;
    this.boundAddress = {
      host: info.address,
      port: info.port,
      url: `http://${formattedHost}:${info.port}`,
    };
    return this.boundAddress;
  }

  /** Gracefully stop the loopback HTTP server. */
  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.boundAddress = undefined;
    this.reasoningReceipts.clear();
    if (!server) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const parsedUrl = new URL(req.url ?? "/", `http://${this.host}`);

    if (method === "GET" && parsedUrl.pathname === "/healthz") {
      writeJson(res, 200, {
        status: "ok",
        groups: this.router.listGroups().map((g) => ({
          id: g.id,
          strategy: g.strategy,
          endpointIds: g.endpointIds,
        })),
        health: this.router.pool.getAllHealth(),
      });
      return;
    }

    if (this.localAuthToken && !verifyLocalAuth(req, this.localAuthToken)) {
      writeJson(res, 401, {
        error: { code: "UNAUTHORIZED", message: "Missing or invalid local gateway token" },
      });
      return;
    }

    if (method !== "POST") {
      writeJson(res, 405, {
        error: { code: "METHOD_NOT_ALLOWED", message: `Method ${method} not allowed` },
      });
      return;
    }

    const matched = matchDialectRoute(parsedUrl.pathname, parsedUrl.searchParams);
    if (!matched) {
      writeJson(res, 404, {
        error: { code: "NOT_FOUND", message: `Unknown gateway path: ${parsedUrl.pathname}` },
      });
      return;
    }

    let jsonBody: unknown;
    try {
      jsonBody = await readJsonBody(req, this.maxBodyBytes);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        writeJson(res, 413, {
          error: { code: "PAYLOAD_TOO_LARGE", message: err.message },
        });
        return;
      }
      writeJson(res, 400, {
        error: {
          code: "INVALID_JSON",
          message: err instanceof Error ? err.message : "Malformed JSON body",
        },
      });
      return;
    }

    const inboundTranslator = getTranslator(matched.dialect);
    const includeEncryptedReasoning = matched.dialect === "openai-responses" &&
      typeof jsonBody === "object" && jsonBody !== null && "include" in jsonBody &&
      Array.isArray(jsonBody.include) && jsonBody.include.includes("reasoning.encrypted_content");
    const receipt = (content: string) => createHash("sha256").update(content).digest("hex");
    const receipts = this.reasoningReceipts;
    let irRequest;
    try {
      irRequest = inboundTranslator.decodeRequest(jsonBody, {
        ...(matched.dialect === "openai-responses" ? {
          resolveReasoningScope: (content: string) => receipts.get(receipt(content)),
        } : {}),
        ...(matched.modelFromPath !== undefined ? { model: matched.modelFromPath } : {}),
        ...(matched.forceStream !== undefined ? { stream: matched.forceStream } : {}),
      });
    } catch (err) {
      writeJson(res, 400, {
        error: {
          code: "INVALID_REQUEST",
          message: err instanceof Error ? err.message : "Invalid dialect request",
        },
      });
      return;
    }

    const abortController = new AbortController();
    const onResponseClose = (): void => {
      if (!res.writableEnded) {
        abortController.abort(new Error("Client disconnected"));
      }
    };
    res.once("close", onResponseClose);

    const responseId = `zenshi_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const wantsStream =
      matched.dialect === "gemini"
        ? matched.forceStream === true
        : irRequest.stream === true;

    try {
      const upstream = this.router.stream(irRequest, {
        signal: abortController.signal,
        ...(this.secretMasker !== undefined ? { secretMasker: this.secretMasker } : {}),
      });

      const eventStream = (async function* () {
        for await (const event of upstream) {
          if (event.type === "responses_reasoning") {
            if (!includeEncryptedReasoning) continue;
            for (const item of event.state.items) {
              const key = receipt(item.encryptedContent);
              const prior = receipts.get(key);
              // A duplicate from multiple issuers is ambiguous. Fail closed on replay.
              receipts.set(key, prior !== undefined && prior !== event.state.scope ? "" : event.state.scope);
              if (receipts.size > 2048) receipts.delete(receipts.keys().next().value!);
            }
          }
          yield event;
        }
      })();

      if (!wantsStream) {
        const collected = await collectStreamResponse(eventStream);
        if (collected.error) {
          const status = collected.error.statusCode ?? 502;
          writeJson(res, status, {
            error: {
              code: collected.error.code,
              message: collected.error.message,
            },
          });
          return;
        }
        const payload = inboundTranslator.encodeJsonResponse(collected, {
          model: collected.model ?? irRequest.model,
          responseId, includeEncryptedReasoning,
        });
        writeJson(res, 200, payload);
        return;
      }

      // Streaming SSE path: inspect the first event so pre-stream failures can return proper HTTP status.
      const iterator = eventStream[Symbol.asyncIterator]();
      const first = await iterator.next();
      if (first.done) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
        res.end();
        return;
      }

      if (first.value.type === "error") {
        const status = first.value.error.statusCode ?? 502;
        writeJson(res, status, {
          error: {
            code: first.value.error.code,
            message: first.value.error.message,
          },
        });
        return;
      }

      const resolvedModel =
        first.value.type === "route_selected" ? first.value.model : irRequest.model;

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-zenshi-request-id": responseId,
      });

      const firstEvent = first.value;
      async function* replayEvents() {
        yield firstEvent;
        while (true) {
          const next = await iterator.next();
          if (next.done) {
            break;
          }
          yield next.value;
        }
      }

      const encodedSse = inboundTranslator.encodeStream(replayEvents(), {
        model: resolvedModel,
        responseId, includeEncryptedReasoning,
      });

      for await (const sseEvent of encodedSse) {
        if (abortController.signal.aborted || res.destroyed) {
          break;
        }
        res.write(formatSseEvent(sseEvent));
      }

      if (!res.writableEnded) {
        res.end();
      }
    } catch (err) {
      if (!res.headersSent) {
        writeJson(res, 500, {
          error: {
            code: "GATEWAY_ERROR",
            message: err instanceof Error ? err.message : String(err),
          },
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    } finally {
      res.off("close", onResponseClose);
    }
  }
}

/** Factory helper to create a strictly loopback `LocalGateway`. */
export function createLocalGateway(options: LocalGatewayOptions): LocalGateway {
  return new LocalGateway(options);
}
