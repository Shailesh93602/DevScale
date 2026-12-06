'use client';

import { RoleGuard } from '@/components/guards/RouteGuards';
import { useAuth } from '@/contexts/AuthContext';
import ArticleReviewQueue from '@/components/moderation/ArticleReviewQueue';
import { Button } from '@/components/ui/button';
import { ShieldCheck } from 'lucide-react';
import Link from 'next/link';

export default function ModeratePage() {
  const { user } = useAuth();
  const name = user?.first_name || 'Moderator';

  return (
    <RoleGuard roles={['ADMIN', 'MODERATOR']}>
      <div className="container mx-auto px-4 py-8 md:py-10">
        {/* Header */}
        <div className="mb-8 flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
          <div>
            <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-primary/20 bg-primary/10 px-3 py-1 text-xs font-medium text-primary">
              <ShieldCheck className="h-3.5 w-3.5" />
              Moderation
            </div>
            <h1 className="text-3xl font-bold tracking-tight md:text-4xl">
              Hi {name}, here&apos;s the review queue
            </h1>
            <p className="mt-1 text-muted-foreground">
              Approve or reject community content awaiting review.
            </p>
          </div>
          <Button asChild variant="outline">
            <Link href="/dashboard">Back to dashboard</Link>
          </Button>
        </div>

        <ArticleReviewQueue />
      </div>
    </RoleGuard>
  );
}
