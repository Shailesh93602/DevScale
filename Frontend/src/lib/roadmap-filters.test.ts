import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ROADMAP_DIFFICULTY_OPTIONS,
  ROADMAP_SORT_OPTIONS,
} from './roadmap-filters';

// The filters sent beginner/intermediate/advanced and sort=enrolled; the API 400'd and the
// list emptied behind an error toast. Read the backend's own schema so the two cannot drift.
const schema = readFileSync(
  path.join(__dirname, '../../../Backend/src/validations/roadmapValidation.ts'),
  'utf8',
);
const querySchema = schema.slice(
  schema.indexOf('export const roadmapQueryValidation'),
);

function allowed(field: string): string[] {
  const m = querySchema.match(
    new RegExp(`${field}: Joi\\.string\\(\\)\\s*\\.valid\\(([^)]*)\\)`),
  );
  if (!m)
    throw new Error(`no .valid() list for ${field} in roadmapQueryValidation`);
  return [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]);
}

describe('roadmap list filters', () => {
  it('only offer difficulties the API accepts', () => {
    for (const o of ROADMAP_DIFFICULTY_OPTIONS)
      expect(allowed('difficulty')).toContain(o.value);
  });
  it('only offer sorts the API accepts', () => {
    for (const o of ROADMAP_SORT_OPTIONS)
      expect(allowed('sort')).toContain(o.value);
  });
});

describe('the roadmap list page', () => {
  const page = readFileSync(
    path.join(__dirname, '../app/career-roadmap/roadmaps/page.tsx'),
    'utf8',
  );
  it('builds its filter options from these lists, not literals', () => {
    const literals = [...page.matchAll(/<SelectItem value="([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(literals).toEqual(['all']);
    expect(page).toContain('ROADMAP_DIFFICULTY_OPTIONS.map');
    expect(page).toContain('ROADMAP_SORT_OPTIONS.map');
  });
});

describe('roadmap author roles', () => {
  it('match the roles POST /roadmaps accepts', async () => {
    const { ROADMAP_AUTHOR_ROLES } = await import('./roadmap-permissions');
    const routes = readFileSync(
      path.join(__dirname, '../../../Backend/src/routes/roadMapRoutes.ts'),
      'utf8',
    );
    const create = routes.slice(
      routes.indexOf("this.router.post(\n      '/',"),
    );
    const m = create.match(/authorizeRoles\(([^)]*)\)/);
    const roles = [...(m?.[1] ?? '').matchAll(/'([^']*)'/g)].map((x) => x[1]);
    expect([...ROADMAP_AUTHOR_ROLES].sort()).toEqual(roles.sort());
  });
});
