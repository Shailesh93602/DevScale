import { useState, useEffect, useCallback } from 'react';
import { useDispatch } from 'react-redux';
import { toast } from 'react-toastify';
import { showLoader, hideLoader } from '@/lib/features/loader/loaderSlice';
import { RoadmapDetails, IRoadmap } from '../RoadmapDetail';
import { useAxiosGet, useAxiosPost } from '@/hooks/useAxios';
import { useRoadmapSocial } from '@/hooks/useRoadmapSocial';
import { useSignInGate } from '@/hooks/useSignInGate';

export type RoadmapDetailPayload = RoadmapDetails & {
  main_concepts: IRoadmap[];
};

/**
 * @param initialData  The roadmap as fetched on the server for the first
 *   paint (the detail page is readable signed out, so the HTML should carry
 *   the content). The hook still refetches on mount: a signed-in reader's
 *   copy carries isLiked / isBookmarked / progress that the anonymous
 *   server fetch cannot know.
 */
export const useRoadmapDetail = (
  careerId: string,
  initialData?: RoadmapDetailPayload | null,
) => {
  const dispatch = useDispatch();
  const { handleLike, handleBookmark } = useRoadmapSocial();
  const { requireSignIn, isAuthenticated } = useSignInGate();
  const [isLoading, setIsLoading] = useState(!initialData);
  const [roadmap, setRoadmap] = useState<IRoadmap[]>(
    initialData?.main_concepts ?? [],
  );
  const [roadmapDetails, setRoadmapDetails] = useState<RoadmapDetails | null>(
    initialData ?? null,
  );
  const [isEnrolling, setIsEnrolling] = useState(false);

  const [socialActionLoading, setSocialActionLoading] = useState({
    like: false,
    bookmark: false,
  });

  const [optimisticState, setOptimisticState] = useState<{
    isLiked: boolean;
    likesCount: number;
    isBookmarked: boolean;
    bookmarksCount: number;
  } | null>(null);

  const [getRoadmapDetails] = useAxiosGet<
    RoadmapDetails & { main_concepts: IRoadmap[] }
  >('/roadmaps/{{careerId}}');

  const [enrollInRoadmap] = useAxiosPost('/roadmaps/enroll');

  const fetchResources = useCallback(async () => {
    // With server data already on screen, refresh quietly instead of
    // replacing the content with a skeleton.
    if (!initialData) {
      setIsLoading(true);
      dispatch(showLoader('fetching roadmap'));
    }
    try {
      const detailsResponse = await getRoadmapDetails({}, { careerId });
      const roadmapData = detailsResponse.data;

      if (roadmapData) {
        setRoadmapDetails(roadmapData);
        setRoadmap(roadmapData.main_concepts || []);
      }
    } catch {
      if (!initialData) {
        toast.error('Unable to load the resources. Please refresh the page.');
      }
    } finally {
      if (!initialData) dispatch(hideLoader('fetching roadmap'));
      setIsLoading(false);
    }
  }, [careerId, dispatch, getRoadmapDetails, initialData]);

  useEffect(() => {
    fetchResources();
  }, [fetchResources]);

  useEffect(() => {
    if (roadmapDetails) {
      setOptimisticState({
        isLiked: roadmapDetails.isLiked,
        likesCount: roadmapDetails.likesCount,
        isBookmarked: roadmapDetails.isBookmarked,
        bookmarksCount: roadmapDetails.bookmarksCount,
      });
    }
  }, [roadmapDetails]);

  const handleEnroll = async () => {
    if (!requireSignIn('enrol in a roadmap')) return;
    if (isEnrolling || !careerId) return;
    setIsEnrolling(true);
    try {
      const response = await enrollInRoadmap({ roadmapId: careerId });
      if (response?.success) {
        toast.success("Awesome! You're now enrolled ✨");
        setRoadmapDetails((prev) =>
          prev
            ? {
                ...prev,
                isEnrolled: true,
                enrollmentCount: (prev.enrollmentCount || 0) + 1,
              }
            : prev,
        );
      } else {
        toast.error('Unable to enrol you in this roadmap. Please try again.');
      }
    } catch {
      toast.error('Unable to enrol you in this roadmap. Please try again.');
    } finally {
      setIsEnrolling(false);
    }
  };

  const handleSocialAction = async (
    action: (id: string) => Promise<void>,
    type: 'like' | 'bookmark',
  ) => {
    if (!requireSignIn(`${type} this roadmap`)) return;
    if (socialActionLoading[type]) return;

    try {
      setSocialActionLoading((prev) => ({ ...prev, [type]: true }));

      // Optimistic update
      if (type === 'like') {
        setOptimisticState((prev) =>
          prev
            ? {
                ...prev,
                isLiked: !prev.isLiked,
                likesCount: prev.isLiked
                  ? prev.likesCount - 1
                  : prev.likesCount + 1,
              }
            : null,
        );
      } else {
        setOptimisticState((prev) =>
          prev
            ? {
                ...prev,
                isBookmarked: !prev.isBookmarked,
                bookmarksCount: prev.isBookmarked
                  ? prev.bookmarksCount - 1
                  : prev.bookmarksCount + 1,
              }
            : null,
        );
      }

      await action(careerId);
      // Commit it: any later roadmapDetails change (enrolling) re-seeds the optimistic state from here.
      setRoadmapDetails((prev) => {
        if (!prev) return prev;
        return type === 'like'
          ? {
              ...prev,
              isLiked: !prev.isLiked,
              likesCount: prev.likesCount + (prev.isLiked ? -1 : 1),
            }
          : {
              ...prev,
              isBookmarked: !prev.isBookmarked,
              bookmarksCount:
                prev.bookmarksCount + (prev.isBookmarked ? -1 : 1),
            };
      });
    } catch {
      if (roadmapDetails) {
        setOptimisticState({
          isLiked: roadmapDetails.isLiked,
          likesCount: roadmapDetails.likesCount,
          isBookmarked: roadmapDetails.isBookmarked,
          bookmarksCount: roadmapDetails.bookmarksCount,
        });
      }
      toast.error(`Failed to ${type} roadmap`);
    } finally {
      setSocialActionLoading((prev) => ({ ...prev, [type]: false }));
    }
  };

  return {
    isAuthenticated,
    isLoading,
    roadmap,
    roadmapDetails,
    isEnrolling,
    socialActionLoading,
    optimisticState,
    handleEnroll,
    handleSocialAction,
    handleLike,
    handleBookmark,
  };
};
