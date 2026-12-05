// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import config from '../../../tailwind.config';

// Tag badge on /career-roadmap: text-primary on bg-primary/10 over --card measured 4.3:1 in dark (axe).
// The colour is resolved by compiling the class with this repo's Tailwind config, then each theme's tokens.
const css = readFileSync(join(__dirname, '../../app/globals.css'), 'utf8');
const card = readFileSync(join(__dirname, 'RoadmapCard.tsx'), 'utf8');
const darkAt = css.search(/^\s*\.dark \{/m);
const themes = {
  light: css.slice(css.search(/^\s*:root \{/m), darkAt),
  dark: css.slice(darkAt),
};

const themeVar = (block: string, name: string): number[] => {
  const m = block.match(
    new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%`),
  );
  if (!m) throw new Error(`--${name} not found`);
  const [h, s, l] = [Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100];
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) =>
    l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map((x) => x * 255);
};
const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: number[], b: number[]) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

/** The CSS variable a `text-*` class compiles to under this repo's Tailwind config. */
async function textVar(cls: string): Promise<string> {
  const { css: out } = await postcss([
    tailwindcss({ ...config, content: [{ raw: cls }] }),
  ]).process('@tailwind utilities;', { from: undefined });
  const m = out.match(/color:\s*hsl\(var\(--([\w-]+)\)/);
  if (!m) throw new Error(`${cls} compiled to no hsl(var()) colour:\n${out}`);
  return m[1];
}

describe('roadmap tag badge contrast', () => {
  it.each(Object.entries(themes))(
    'meets 4.5:1 on its tinted card background (%s)',
    async (_theme, block) => {
      const badge = card.match(/<Badge\s+key=\{tag\}[^>]*?className="([^"]*)"/);
      expect(badge, 'tag badge class not found').not.toBeNull();
      const cls = badge![1].match(/(?:^|\s)(text-[\w-]+)/);
      expect(cls, 'tag badge has no text colour').not.toBeNull();
      const text = themeVar(block, await textVar(cls![1]));
      const primary = themeVar(block, 'primary');
      const tint = primary.map(
        (v, i) => v * 0.1 + themeVar(block, 'card')[i] * 0.9,
      );
      expect(ratio(text, tint)).toBeGreaterThanOrEqual(4.5);
    },
  );
});
