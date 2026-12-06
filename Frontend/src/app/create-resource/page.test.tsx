import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

// "Write an Article" listed topics from /topics/unpublished, which is ADMIN/MODERATOR-only,
// so every student saw "No topics found" and could never write one.
const topics = [{ id: 't1', title: 'QA Topic', description: 'Fixture topic.' }];
vi.mock('@/hooks/useAxios', () => ({
  useAxiosGet: (url: string) => [
    async () => ({
      success: true,
      data: url === '/topics' ? topics : undefined,
    }),
    {},
  ],
}));
vi.mock('react-redux', () => ({ useDispatch: () => vi.fn() }));

import CreateResourcePage from './page';

describe('/create-resource', () => {
  it('lists the topics a student can write about', async () => {
    render(<CreateResourcePage />);
    expect(await screen.findByText('QA Topic')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: /add article/i }).getAttribute('href'),
    ).toBe('/create-resource/t1');
  });
});
