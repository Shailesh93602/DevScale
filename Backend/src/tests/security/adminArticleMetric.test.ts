import { describe, it, expect, jest } from '@jest/globals';

// The admin Overview's "Articles" counted the Content table, which nothing writes, so it read 0
// with published articles on the site. It must count APPROVED rows in Article.
const articleCount = jest.fn<(a: unknown) => Promise<number>>(async () => 3);
const contentCount = jest.fn<(a: unknown) => Promise<number>>(async () => 0);
const zero = { count: async () => 0 };

jest.mock('../../lib/prisma', () => ({
  __esModule: true,
  default: {
    article: { count: (a: unknown) => articleCount(a) },
    content: { count: (a: unknown) => contentCount(a) },
    roadmap: zero,
    challenge: zero,
    quiz: zero,
    user: zero,
  },
}));
jest.mock('../../services/cacheService', () => ({
  __esModule: true,
  redis: { status: 'end', quit: jest.fn(), ping: jest.fn() },
}));

import AdminDashboardRepository from '../../repositories/adminDashboardRepository';

describe('admin platform metrics', () => {
  it('counts published articles from the Article table', async () => {
    const repo = new AdminDashboardRepository() as unknown as {
      getPlatformMetrics(): Promise<{ totalArticles: number }>;
    };
    const metrics = await repo.getPlatformMetrics();
    expect(metrics.totalArticles).toBe(3);
    expect(articleCount).toHaveBeenCalledWith({
      where: { status: 'APPROVED' },
    });
  });
});
