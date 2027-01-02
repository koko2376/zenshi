import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { effortSliderPosition, PeriodicModelConsole } from "../src/renderer/components/composer/PeriodicModelConsole.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

describe("#227 maximum reasoning slider", () => {
  it.each([ [244, 11], [323.5, 11], [224, 9], [160.5, 9] ])("requires the last center on a %ipx track with radius %i", (width, radius) => {
    const left = 37.25;
    const end = left + width - radius;
    const at = (x: number) => effortSliderPosition(x, left, width, radius)!;
    expect(at(left - 40)).toEqual({ fraction: 0, index: 0 });
    expect(at(end - 0.25).index).toBe(4);
    expect(at(left + radius + (width - 2 * radius) * 0.95).index).toBe(4);
    expect(at(end)).toEqual({ fraction: 1, index: 5 });
    expect(at(end + 40)).toEqual({ fraction: 1, index: 5 });
    for (let step = 0; step <= 5; step++) {
      const x = left + radius + (width - 2 * radius) * (step / 5);
      expect(at(x).index).toBe(step);
      expect(at(x).fraction).toBeCloseTo(step / 5);
    }
  });

  it("does not treat a collapsed track as the maximum", () => {
    expect(effortSliderPosition(100, 0, 22)).toBeUndefined();
  });

  it.each(["none", "low", "medium", "high", "xhigh", "max"] as const)("draws thumb, fill, label and accessible value together for %s", (effort) => {
    const html = renderToStaticMarkup(<I18nProvider mode="en-US"><PeriodicModelConsole
      enabledEndpoints={[{ id: "m4", label: "MiniMax", model: "minimax-m4", baseUrl: "https://gateway.test/v1",
        dialect: "openai-chat", enabled: true, tier: "standard", billing: "local", priority: 1, weight: 1, health: "healthy" }]}
      routingGroups={[]} activeGroupId="model/m4" reasoningEffort={effort} effortLabelFor={String}
      onChangeReasoningEffort={() => {}} onSelectGroup={() => {}} onOpenRoutingSettings={() => {}} onClose={() => {}}
    /></I18nProvider>);
    const idx = ["none", "low", "medium", "high", "xhigh", "max"].indexOf(effort);
    const css = `calc(11px + (100% - 22px) * ${idx / 5})`;
    expect(html).toContain(`aria-valuenow="${idx}"`);
    expect(html).toContain(`aria-valuetext="${effort === "none" ? "Off" : effort}"`);
    expect(html).toContain(`class="zenshi-effort-knob" style="left:${css}`);
    expect(html).toContain(`class="zenshi-effort-fill" style="width:${idx === 5 ? "100%" : css}`);
  });
});
