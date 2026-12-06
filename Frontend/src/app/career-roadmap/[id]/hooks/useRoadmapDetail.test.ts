import { describe, it, expect, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

// QA (2026-12): like, then enrol, and the like count fell back to 0 although the like was saved.
const details = {
  id: 'r1',
  title: 'Roadmap',
  isLiked: false,
  likesCount: 0,
  isBookmarked: false,
  bookmarksCount: 0,
  isEnrolled: false,
  enrollmentCount: 0,
  main_concepts: [],
};

vi.mock('react-toastify', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
// Stable references, as the real hooks return: a new function per render refetches forever.
const stable = vi.hoisted(() => ({
  dispatch: () => {},
  enroll: async () => ({ success: true }),
}));
const getDetails = async () => ({ success: true, data: { ...details } });
vi.mock('react-redux', () => ({ useDispatch: () => stable.dispatch }));
vi.mock('@/hooks/useAxios', () => ({
  useAxiosGet: () => [getDetails],
  useAxiosPost: () => [stable.enroll],
}));
vi.mock('@/hooks/useRoadmapSocial', () => ({
  useRoadmapSocial: () => ({
    handleLike: async () => {},
    handleBookmark: async () => {},
  }),
}));
vi.mock('@/hooks/useSignInGate', () => ({
  useSignInGate: () => ({ requireSignIn: () => true, isAuthenticated: true }),
}));

import { useRoadmapDetail } from './useRoadmapDetail';

describe('useRoadmapDetail', () => {
  it('keeps a saved like and bookmark after enrolling', async () => {
    const { result } = renderHook(() => useRoadmapDetail('r1'));
    await waitFor(() => expect(result.current.optimisticState).not.toBeNull());

    await act(() =>
      result.current.handleSocialAction(result.current.handleLike, 'like'),
    );
    await act(() =>
      result.current.handleSocialAction(
        result.current.handleBookmark,
        'bookmark',
      ),
    );
    await act(() => result.current.handleEnroll());

    expect(result.current.roadmapDetails?.isEnrolled).toBe(true);
    expect(result.current.optimisticState).toMatchObject({
      isLiked: true,
      likesCount: 1,
      isBookmarked: true,
      bookmarksCount: 1,
    });
  });
});
