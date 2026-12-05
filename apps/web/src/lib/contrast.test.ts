/**
 * WCAG contrast checks for the design tokens, read from the real stylesheet (src/index.css)
 * so the numbers cannot drift from what ships.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

type Rgb = [number, number, number];
type Tokens = Record<string, string>;

const CSS = readFileSync(resolve(process.cwd(), "src", "index.css"), "utf8");

function block(selector: string): Tokens {
  const start = CSS.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`selector ${selector} not found in index.css`);
  const body = CSS.slice(start, CSS.indexOf("}", start));
  const tokens: Tokens = {};
  for (const match of body.matchAll(/--([a-z-]+):\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (name && value) tokens[name] = value.trim();
  }
  return tokens;
}

function rgb(hex: string): Rgb {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match?.[1]) throw new Error(`not a 6-digit hex colour: ${hex}`);
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function luminance([r, g, b]: Rgb): number {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `color-mix(in srgb, fg P%, bg)` as used for the tinted badge backgrounds. */
function mix(fg: Rgb, bg: Rgb, percent: number): Rgb {
  const p = percent / 100;
  return [0, 1, 2].map((i) => Math.round((fg[i] ?? 0) * p + (bg[i] ?? 0) * (1 - p))) as Rgb;
}

function token(tokens: Tokens, name: string): Rgb {
  const value = tokens[name];
  if (!value) throw new Error(`token --${name} is missing`);
  return rgb(value);
}

const AA_TEXT = 4.5;
const AA_UI = 3;

describe.each([
  ["dark (default)", block(":root")],
  ["light", block('[data-theme="light"]')],
])("%s theme meets WCAG AA", (_name, tokens) => {
  const surfaces = ["bg", "panel", "raised"] as const;

  it.each(["text", "muted", "faint"])("--%s is readable on every surface", (name) => {
    for (const surface of surfaces) {
      expect(contrast(token(tokens, name), token(tokens, surface)), `${name} on ${surface}`).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it("dark text on the lemon-yellow fill (primary buttons, skip link)", () => {
    expect(contrast(token(tokens, "on-accent"), token(tokens, "accent"))).toBeGreaterThanOrEqual(7);
  });

  it("accent-coloured text and icons on every surface", () => {
    for (const surface of surfaces) {
      expect(contrast(token(tokens, "accent-text"), token(tokens, surface)), `accent-text on ${surface}`).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it("the focus ring and input borders stand out from every surface (3:1)", () => {
    for (const surface of surfaces) {
      expect(contrast(token(tokens, "focus"), token(tokens, surface)), `focus on ${surface}`).toBeGreaterThanOrEqual(AA_UI);
      expect(contrast(token(tokens, "line-input"), token(tokens, surface)), `line-input on ${surface}`).toBeGreaterThanOrEqual(AA_UI);
    }
  });

  it.each(["ok", "warn", "crit", "info"])("--%s status text on panels and on its own tinted badge", (name) => {
    const colour = token(tokens, name);
    const panel = token(tokens, "panel");
    const tint = parseFloat(tokens.tint ?? "");
    expect(Number.isFinite(tint)).toBe(true);
    expect(contrast(colour, panel), `${name} on panel`).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrast(colour, token(tokens, "bg")), `${name} on bg`).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrast(colour, mix(colour, panel, tint)), `${name} on its tint`).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("neutral badge text (muted on the neutral tint)", () => {
    const tint = parseFloat(tokens.tint ?? "");
    const background = mix(token(tokens, "neutral"), token(tokens, "panel"), tint);
    expect(contrast(token(tokens, "muted"), background)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("body text on the tinted notice backgrounds", () => {
    const tint = parseFloat(tokens.tint ?? "");
    for (const name of ["warn", "crit", "info"]) {
      const background = mix(token(tokens, name), token(tokens, "panel"), tint);
      expect(contrast(token(tokens, "text"), background), `text on ${name} tint`).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });
});

describe("lemon yellow on the dark theme", () => {
  it("is readable as text on the charcoal backgrounds", () => {
    const dark = block(":root");
    expect(dark.accent?.toLowerCase()).toBe("#f5d90a");
    expect(contrast(token(dark, "accent"), token(dark, "bg"))).toBeGreaterThanOrEqual(7);
    expect(contrast(token(dark, "accent"), token(dark, "panel"))).toBeGreaterThanOrEqual(7);
  });

  it("is not used as text on light backgrounds, where it would be unreadable", () => {
    const light = block('[data-theme="light"]');
    expect(contrast(token(light, "accent"), token(light, "panel"))).toBeLessThan(AA_UI);
    expect(light["accent-text"]).not.toBe(light.accent);
    expect(light.focus).not.toBe(light.accent);
  });
});
