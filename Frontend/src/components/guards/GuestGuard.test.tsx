import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  replace: vi.fn(),
  auth: { status: 'loading', isAuthenticated: false },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: h.replace }),
  usePathname: () => '/auth/login',
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => h.auth }));
vi.mock('@/components/Loader', () => ({
  default: () => <div data-testid="site-loader" />,
}));

import { GuestGuard } from './RouteGuards';

describe('GuestGuard', () => {
  beforeEach(() => h.replace.mockReset());

  it('renders the form while auth is still loading (server HTML must carry it)', () => {
    h.auth = { status: 'loading', isAuthenticated: false };
    render(<GuestGuard>login form</GuestGuard>);
    expect(screen.getByText('login form')).toBeTruthy();
    expect(screen.queryByTestId('site-loader')).toBeNull();
  });

  it('swaps to the loader and redirects once signed in', () => {
    h.auth = { status: 'authenticated', isAuthenticated: true };
    render(<GuestGuard>login form</GuestGuard>);
    expect(screen.queryByText('login form')).toBeNull();
    expect(screen.getByTestId('site-loader')).toBeTruthy();
    expect(h.replace).toHaveBeenCalledWith('/dashboard');
  });
});
