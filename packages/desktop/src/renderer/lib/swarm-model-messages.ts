import type { ModelEndpointConfig, RoutingGroupConfig, SwarmBoardMessageItem } from "../../shared/contracts.js";
import { modelDisplay } from "./model-display.js";

/** Project only runtime-generated model fields. Leave briefs, reasons, ordinary posts and Raw untouched. */
export function displayBoardMessage(
  { text, kind }: Pick<SwarmBoardMessageItem, "text" | "kind">,
  endpoints: readonly ModelEndpointConfig[],
  groups: readonly RoutingGroupConfig[],
  isZh: boolean,
): string {
  const label = (ref: string) => modelDisplay(ref, endpoints, groups, isZh).combined;
  if (kind === "system") {
    const prefix = "Updated member models: ";
    if (text.startsWith(prefix) && text.endsWith(".")) {
      const updates = new Map<string, string[]>();
      for (const row of text.slice(prefix.length, -1).split(/, (?=@[\w-]+ (?:->|→) ")/)) {
        const match = /^(@[\w-]+) (?:->|→) "([^"\r\n]+)"( \(\w+\))?$/.exec(row);
        if (!match) return text;
        const description = `${label(match[2]!)}${match[3] ?? ""}`;
        const names = updates.get(description) ?? [];
        names.push(match[1]!);
        updates.set(description, names);
      }
      const summary = [...updates].map(([description, names]) => `${names.join(", ")} → ${description}`);
      return `${isZh ? "已更新成员模型：" : prefix}${summary.join("; ")}${isZh ? "。" : "."}`;
    }
    // Only the first quoted field is the model. The optional reason may itself contain model tokens.
    return text.replace(
      /^(Updated model |Switched model for @[\w-]+(?:, @[\w-]+)* to )"([^"\r\n]+)"/,
      (_, start: string, ref: string) => `${start}"${label(ref)}"`,
    );
  }
  if (kind !== "stall") return text;

  // Older workers printed synthetic group pins, endpoint IDs and auto pools in one diagnostic.
  const failure = /^(@coordinator \[stall\] )Worker encountered error: Unrecognized model or routing reference "([^"\r\n]*)"\. Valid references — (.+)\.$/.exec(text);
  if (!failure) return text;
  const available = new Set<string>();
  for (const section of failure[3]!.split("; ")) {
    if (section === "none configured") continue;
    const list = /^(groups|endpoints|auto models): (.+)$/.exec(section);
    if (!list) return text;
    for (const ref of list[2]!.split(", ")) {
      const display = label(list[1] === "endpoints" ? `model/${ref}` : ref);
      if (display !== "—") available.add(display);
    }
  }
  const requested = label(failure[2]!);
  const problem = isZh ? `无法识别模型或路由“${requested}”。` : `Unrecognized model or route “${requested}”.`;
  const options = [...available].slice(0, 6).join(isZh ? "、" : ", ");
  const more = available.size > 6 ? ` +${available.size - 6}` : "";
  return `${failure[1]}${problem}${options ? `${isZh ? "可用：" : " Available: "}${options}${more}` : ""}`;
}
