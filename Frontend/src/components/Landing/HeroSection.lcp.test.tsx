import { describe, it, expect, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { motionValue } from 'framer-motion';

vi.mock('react-redux', () => ({ useSelector: () => false }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));

import HeroSection from './HeroSection';
import About from '@/app/about/page';

// Text that SSRs at opacity 0 is not painted until hydration, so LCP waited for the JS.
const heroText = (html: string) =>
  [...html.matchAll(/<(h1|p)\b[^>]*>/g)].slice(0, 2).map((m) => m[0]);

describe('hero text paints with the server HTML', () => {
  it('home hero h1 and lead paragraph are not opacity 0', () => {
    const html = renderToString(
      <HeroSection
        heroY={motionValue(0)}
        heroOpacity={motionValue(1)}
        heroScale={motionValue(1)}
      />,
    );
    const tags = heroText(html);
    expect(tags).toHaveLength(2);
    for (const t of tags) expect(t).not.toMatch(/opacity:\s*0[;"]/);
  });

  it('/about hero h1 and lead paragraph are not opacity 0', () => {
    const tags = heroText(renderToString(<About />));
    expect(tags[0]).toMatch(/^<h1/);
    for (const t of tags) expect(t).not.toMatch(/opacity:\s*0[;"]/);
  });
});
