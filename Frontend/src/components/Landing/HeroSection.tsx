import React from 'react';
import dynamic from 'next/dynamic';
import { motion, MotionValue, useReducedMotion } from 'framer-motion';
import { FaArrowRight } from 'react-icons/fa';
import { useSelector } from 'react-redux';
import { BRANDING } from '@/constants';
import { CustomLink } from '@/components/ui/custom-link';
import { battleCopy } from '@/lib/battle-claims';

// Decorative, so it loads after hydration instead of riding in the first bundle.
const ParticlesBackground = dynamic(
  () => import('../AnimatedBackground/ParticlesBackground'),
  { ssr: false },
);

interface HeroSectionProps {
  heroY: MotionValue<number>;
  heroOpacity: MotionValue<number>;
  heroScale: MotionValue<number>;
}

const HeroSection: React.FC<HeroSectionProps> = ({
  heroY,
  heroOpacity,
  heroScale,
}) => {
  const isAuthenticated = useSelector(
    (state: { user: { isAuthenticated: boolean } }) =>
      state?.user?.isAuthenticated,
  );
  const reduceMotion = useReducedMotion();

  return (
    <motion.section
      className="relative flex flex-col overflow-hidden px-4 pt-10 text-center"
      style={{ y: heroY, opacity: heroOpacity, scale: heroScale }}
    >
      {/* Modern interactive particles background */}
      {!reduceMotion && (
        <div className="absolute inset-0 z-0">
          <ParticlesBackground />
        </div>
      )}

      <div className="container relative z-10 mx-auto max-w-6xl">
        {/* No opacity in `initial`: hidden text is not painted, so LCP waited for hydration. */}
        <motion.h1
          initial={{ translateY: 30 }}
          animate={{ translateY: 0 }}
          transition={{ duration: 0.8, delay: 0.3 }}
          className="mb-6 text-5xl font-extrabold tracking-tight text-primary md:text-7xl"
        >
          Your Engineering Journey <br className="hidden md:block" />
          <span className="text-foreground">Starts Here</span>
        </motion.h1>

        <motion.p
          initial={{ translateY: 30 }}
          animate={{ translateY: 0 }}
          transition={{ duration: 0.8, delay: 0.5 }}
          className="mx-auto mb-10 max-w-3xl text-lg text-foreground/90 md:text-xl"
        >
          {BRANDING.name} is the all-in-one platform for engineering students.
          Personalized roadmaps, {battleCopy().phrase}, placement preparation,
          and interactive challenges—all designed to transform your learning
          experience.
        </motion.p>

        <motion.div
          initial={{ translateY: 30, opacity: 0 }}
          animate={{ translateY: 0, opacity: 1 }}
          transition={{ duration: 0.8, delay: 0.7 }}
          className="flex flex-col items-center justify-center gap-4 sm:flex-row"
        >
          <CustomLink
            variant="default"
            size="lg"
            className="rounded-full px-8 py-4 text-lg font-bold shadow-lg hover:shadow-xl"
            href={isAuthenticated ? '/dashboard' : '/auth/register'}
          >
            {isAuthenticated ? 'Go to Dashboard' : 'Get Started Free'}
          </CustomLink>
          <CustomLink
            href="/battles/demo"
            className="flex items-center rounded-full border border-border bg-background/80 px-6 py-4 text-lg font-medium text-foreground no-underline backdrop-blur-sm transition-all duration-300 hover:bg-accent"
          >
            Watch a recorded battle
          </CustomLink>
          <CustomLink
            href="#features"
            className="flex items-center rounded-full border border-border bg-background/80 px-6 py-4 text-lg font-medium text-foreground no-underline backdrop-blur-sm transition-all duration-300 hover:bg-accent"
          >
            Explore Features
            <motion.span
              animate={{ translateX: [0, 5, 0] }}
              transition={{ repeat: Infinity, duration: 1.5 }}
              className="ml-2 text-primary"
            >
              <FaArrowRight />
            </motion.span>
          </CustomLink>
        </motion.div>

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 1, delay: 1 }}
          className="mt-16 flex flex-wrap items-center justify-center gap-8 text-muted-foreground"
        >
          <p className="text-sm font-medium uppercase tracking-wider text-foreground/80">
            Built on a production-grade stack
          </p>
          <div className="flex flex-wrap items-center justify-center gap-8">
            {['Next.js', 'PostgreSQL', 'Redis', 'Socket.io'].map((tech) => (
              <span
                key={tech}
                className="text-lg font-semibold text-foreground/90"
              >
                {tech}
              </span>
            ))}
          </div>
        </motion.div>
      </div>

      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 1, delay: 1.2 }}
        className="absolute bottom-10 left-1/2 -translate-x-1/2"
      >
        <motion.div
          animate={{ translateY: [0, 10, 0] }}
          transition={{ repeat: Infinity, duration: 1.5 }}
          className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/20 backdrop-blur-sm"
          whileHover={{ scale: 1.1 }}
        >
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M12 5v14m0 0l-6-6m6 6l6-6"
              stroke="currentColor"
              className="text-primary"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </motion.div>
      </motion.div>
    </motion.section>
  );
};

export default HeroSection;
