import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ get: vi.fn(), error: vi.fn(), push: vi.fn() }));
vi.mock('@/hooks/useAxios', () => ({ useAxiosGet: () => [h.get, {}] }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock('react-toastify', () => ({ toast: { error: h.error } }));

import MyArticles from './page';

describe('MyArticles', () => {
  it('renders the articles from the real envelope (data is the array)', async () => {
    h.get.mockResolvedValue({
      success: true,
      message: 'ok',
      data: [{ id: 'a1', title: 'Closures explained', status: 'APPROVED' }],
    });
    render(<MyArticles />);
    expect(await screen.findByText('Closures explained')).toBeInTheDocument();
    expect(h.error).not.toHaveBeenCalled();
  });

  // "Write an Article" lived only in the empty state, so a second article could not be started.
  it('offers "Write an Article" when the author already has articles', async () => {
    h.get.mockResolvedValue({
      success: true,
      message: 'ok',
      data: [{ id: 'a1', title: 'First', status: 'PENDING' }],
    });
    render(<MyArticles />);
    expect(await screen.findByText('First')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Write an Article' }));
    expect(h.push).toHaveBeenCalledWith('/create-resource');
  });
});
