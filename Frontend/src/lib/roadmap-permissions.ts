import type { UserRole } from '@/types';

// Roles POST /roadmaps accepts (Backend roadMapRoutes); a student's create is a 403.
export const ROADMAP_AUTHOR_ROLES: UserRole[] = ['ADMIN', 'MODERATOR'];
