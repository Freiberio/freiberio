/**
 * @file Check the shared theme's contrast and project colour assignment.
 * Include custom stored colours as well as presets and chart bars.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  PROJECT_COLORS,
  nextProjectColor,
  projectColorShades,
} from "../../src/lib/project-colors";
import { projectSchema } from "../../src/lib/validation";

const css = readFileSync(new URL("../../src/app/globals.css", import.meta.url), "utf8");

/** Resolve the palette's hex pairs and token aliases in the requested scheme. */
function color(name: string, scheme: "light" | "dark"): string {
  const declaration = css.match(new RegExp("--" + name + ":\\s*([^;]+);"))?.[1];
  assert.ok(declaration, "Missing theme token --" + name);
  const pair = declaration.match(/^light-dark\(([^,]+),\s*(.+)\)$/);
  const value = pair ? pair[scheme === "light" ? 1 : 2] : declaration;
  const alias = value.match(/^var\(--([\w-]+)\)$/);
  if (alias) return color(alias[1], scheme);
  assert.match(value, /^#[0-9a-f]{6}$/i);
  return value;
}

function luminance(hex: string) {
  const [r, g, b] = hex.slice(1).match(/../g)!.map((part) => {
    const channel = parseInt(part, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

function assertContrast(ink: string, background: string, minimum = 4.5) {
  const a = luminance(ink), b = luminance(background);
  const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  assert.ok(contrast >= minimum, `${ink} on ${background}: ${contrast.toFixed(2)}:1`);
}

function assertReadable(shades: { light: string; dark: string }) {
  for (const scheme of ["light", "dark"] as const) {
    for (const surface of ["bg", "panel", "raised"])
      assertContrast(shades[scheme], color(surface, scheme));
    assertContrast(shades[scheme], color("line", scheme), 3);
  }
}

test("theme text, status messages, controls and focus rings meet AA in both schemes", () => {
  for (const scheme of ["light", "dark"] as const) {
    const token = (name: string) => color(name, scheme);
    for (const surface of ["bg", "sidebar", "panel", "raised", "field", "accent-soft"]) {
      for (const ink of ["text", "label", "muted", "hint", "accent-text", "attention", "positive", "danger"])
        assertContrast(token(ink), token(surface));
      for (const indicator of ["accent", "field-line", "secondary-text"])
        assertContrast(token(indicator), token(surface), 3);
    }
    for (const status of ["attention", "positive", "danger"])
      assertContrast(token(status), token(status + "-bg"));
    for (const fill of ["accent", "accent-hover", "accent-pressed"])
      assertContrast(token("accent-ink"), token(fill));
    assertContrast(token("danger-ink"), token("danger"));
    assertContrast(token("accent"), token("line"), 3);
  }
});

test("all 12 project colours have readable contrast on both themes' surfaces", () => {
  assert.equal(PROJECT_COLORS.length, 12);
  assert.equal(new Set(PROJECT_COLORS.map((c) => c.value)).size, 12);
  for (const color of PROJECT_COLORS) assertReadable(projectColorShades(color.value));
});

test("custom colours stay readable across the RGB spectrum, including black and white", () => {
  for (const red of [0, 51, 102, 153, 204, 255]) {
    for (const green of [0, 51, 102, 153, 204, 255]) {
      for (const blue of [0, 51, 102, 153, 204, 255]) {
        const hex = "#" + [red, green, blue].map((c) => c.toString(16).padStart(2, "0")).join("");
        assertReadable(projectColorShades(hex));
      }
    }
  }
  assert.equal(projectColorShades("#123456").light, "#123456");
  assert.equal(projectColorShades("#aabbcc").dark, "#aabbcc");
});

test("allocation uses all unused colours before balancing reuse", () => {
  const used: string[] = [];
  for (let i = 0; i < PROJECT_COLORS.length; i++) {
    const next = nextProjectColor(used);
    assert.ok(!used.includes(next));
    used.push(next);
  }
  for (let i = 0; i < PROJECT_COLORS.length * 2; i++) used.push(nextProjectColor(used));
  for (const color of PROJECT_COLORS) assert.equal(used.filter((c) => c === color.value).length, 3);
  assert.equal(nextProjectColor([PROJECT_COLORS[0].value.toUpperCase()]), PROJECT_COLORS[1].value);
});

test("project validation accepts automatic assignment, presets and custom hex colours", () => {
  const project = { name: "Test", clientId: "client", billable: true };
  assert.ok(projectSchema.safeParse(project).success);
  for (const color of PROJECT_COLORS) {
    assert.equal(projectSchema.parse({ ...project, color: color.value.toUpperCase() }).color, color.value);
  }
  for (const color of ["#ffffff", "#000000", "#b7ec73", "#12ABCD"]) {
    assert.equal(projectSchema.parse({ ...project, color }).color, color.toLowerCase());
  }
  for (const color of ["#fff", "#gggggg", "red", "", "light-dark(red, blue)"]) {
    assert.equal(projectSchema.safeParse({ ...project, color }).success, false);
  }
});
