import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// QA (2026-12): four pages drew a second navbar and three nested a second <main>.
describe('pages under app/', () => {
  it('do not render a second Navbar or <main> (App.tsx renders each once)', () => {
    const root = __dirname;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (
          /\.tsx$/.test(name) &&
          !/\.test\.tsx$/.test(name) &&
          full !== path.join(root, 'App.tsx')
        ) {
          if (/<(Navbar|main)[\s/>]/.test(readFileSync(full, 'utf8')))
            offenders.push(path.relative(root, full));
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
