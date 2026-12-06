import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { PinContainer } from './index';

// /placement-preparation threw React #418 on load: the pin's title badge was an <a> inside its <Link>.
describe('PinContainer', () => {
  it('renders exactly one link and no link inside a link', () => {
    const { container } = render(
      <PinContainer title="coding-challenges" href="/coding-challenges">
        <p>card</p>
      </PinContainer>,
    );
    expect(container.querySelectorAll('a')).toHaveLength(1);
    expect(container.querySelectorAll('a a')).toHaveLength(0);
  });
});
