import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

// The Moderation tab read /admin/moderation/queue, i.e. the Content table, which nothing
// in the app writes: it always said "Queue is clear" while articles waited on /moderate.
const requested: string[] = [];
const pending = [
  { id: 'a1', title: 'Pending article', author: { username: 'teststudent' } },
];
vi.mock('@/hooks/useAxios', () => ({
  useAxiosGet: (url: string) => {
    requested.push(url);
    return [
      vi.fn(),
      url === '/articles/moderation/queue' ? { data: pending } : { data: [] },
    ];
  },
  useAxiosPost: () => [vi.fn(), {}],
  useAxiosPatch: () => [vi.fn(), {}],
  useAxiosDelete: () => [vi.fn(), {}],
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { first_name: 'Admin' }, userId: 'me' }),
}));
vi.mock('@/components/guards/RouteGuards', () => ({
  RoleGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('./AdminOverview', () => ({ default: () => null }));
vi.mock('./AdminUsers', () => ({ default: () => null }));
vi.mock('./AdminAudit', () => ({ default: () => null }));

import AdminPage from './page';

describe('admin console Moderation tab', () => {
  it('lists the articles awaiting review', async () => {
    render(<AdminPage />);
    const tab = screen.getByRole('tab', { name: /moderation/i });
    fireEvent.mouseDown(tab);
    fireEvent.click(tab);
    expect(await screen.findByText('Pending article')).toBeTruthy();
    expect(requested).toContain('/articles/moderation/queue');
    expect(requested).not.toContain('/admin/moderation/queue');
  });
});
