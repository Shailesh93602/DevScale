// Runs the REAL sanitize-html (no mock). Two jobs:
// 1. the article/forum sanitizers keep safe markup and strip script vectors;
// 2. the installed sanitize-html is not vulnerable to the advisories below.
//    They need a config wider than ours (SVG animation, textarea, noscript),
//    so each PoC runs with the advisory's own options: a downgrade to an
//    affected version fails here even though our allow-list is narrower.
import { describe, it, expect } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import sanitizeHtml from 'sanitize-html';
import { sanitizeRichText, sanitizeText } from '../../utils/sanitize';

describe('sanitizeRichText', () => {
  it('keeps the article markup it allows', () => {
    const html =
      '<h2>Title</h2><p>Hi <strong>there</strong> <a href="https://x.dev" title="t">link</a></p>' +
      '<pre><code class="language-ts">const a = 1;</code></pre>' +
      '<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>';
    expect(sanitizeRichText(html)).toBe(html);
  });

  it('strips scripts, handlers, javascript: and data: URLs', () => {
    const out = sanitizeRichText(
      '<p onclick="alert(1)">x</p><script>alert(1)</script>' +
        '<a href="javascript:alert(1)">a</a><img src="data:image/png;base64,AAAA" onerror="alert(1)">' +
        '<iframe src="https://evil.example"></iframe>'
    );
    expect(out).not.toMatch(/script|onclick|onerror|javascript:|data:|iframe/i);
    expect(out).toContain('<p>x</p>');
  });

  it('neutralises both advisory payloads under our own config', () => {
    const out = sanitizeRichText(
      `<svg><a><animate attributeName="href" values="#safe;javascript:alert(1)"></animate></a></svg>` +
        '<textarea></textarea/><img src=x onerror="alert(document.domain)">'
    );
    expect(out).not.toMatch(/javascript:|onerror|<svg|<animate|<textarea/i);
  });
});

// [name, payload]. Under our allow-list no payload may leave a live vector.
const ATTACKS: [string, string][] = [
  ['script', '<script>alert(1)</script>'],
  ['mixed-case script', '<ScRiPt src=//evil.example/x.js></sCrIpT >'],
  ['nested script', '<scr<script>ipt>alert(1)</scr</script>ipt>'],
  ['img onerror', '<img src=x onerror=alert(1)>'],
  ['slash-separated onerror', '<img/src="x"/onerror="alert(1)">'],
  ['onclick on an allowed tag', '<p onclick="alert(1)">x</p>'],
  ['javascript: link', '<a href="javascript:alert(1)">x</a>'],
  ['mixed-case javascript:', '<a href=" JaVaScRiPt:alert(1)">x</a>'],
  [
    'entity-encoded javascript:',
    '<a href="&#106;avascript&colon;alert(1)">x</a>',
  ],
  ['tab inside javascript:', '<a href="java&#9;script:alert(1)">x</a>'],
  ['data: link', '<a href="data:text/html,<script>alert(1)</script>">x</a>'],
  ['data: image', '<img src="data:image/svg+xml,<svg onload=alert(1)>">'],
  ['svg onload', '<svg onload=alert(1)>'],
  [
    'svg animate',
    '<svg><a><animate attributeName="href" values="#safe;javascript:alert(1)"/></a></svg>',
  ],
  [
    'prefixed svg:animate',
    '<svg><a href="#safe"><svg:animate attributeName="href" values="#safe;javascript:alert(1)"/></a></svg>',
  ],
  [
    'xlink:href:x animate',
    '<svg><a id="q"></a><animate href="#q" attributeName="xlink:href:x" values="javascript:alert(1)"/></svg>',
  ],
  ['xlink:href', '<svg><a xlink:href="javascript:alert(1)">x</a></svg>'],
  [
    'meta refresh',
    '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
  ],
  ['iframe srcdoc', '<iframe srcdoc="<script>alert(1)</script>"></iframe>'],
  ['style', '<p style="background:url(javascript:alert(1))">x</p>'],
];

describe('attack strings under our own config', () => {
  it.each(ATTACKS)('sanitizeRichText: %s', (_name, payload) => {
    const out = sanitizeRichText(`<p>before</p>${payload}<p>after</p>`);
    expect(out).not.toMatch(
      /<\/?(script|svg|(\w+:)?animate|meta|iframe|style)|<[^>]*\s(on\w+|style|xlink:href|srcdoc)\s*=|javascript:|data:/i
    );
    expect(out).toContain('<p>before</p>');
    expect(out).toContain('<p>after</p>');
  });

  it.each(ATTACKS)('sanitizeText: %s', (_name, payload) => {
    expect(sanitizeText(`safe ${payload}`)).not.toContain('<');
  });
});

describe('sanitizeText', () => {
  it('removes every tag', () => {
    expect(sanitizeText('<b>bold</b><script>alert(1)</script>')).toBe('bold');
  });
});

describe('installed sanitize-html is patched', () => {
  it('GHSA-g8qq-57p8-ggw5: SVG animate values URI list cannot smuggle javascript:', () => {
    const out = sanitizeHtml(
      `<svg><a><animate attributeName="href" values="#safe;javascript:alert('XSS')" dur=".01s" fill="freeze"></animate><text y="30">Click me</text></a></svg>`,
      {
        allowedTags: sanitizeHtml.defaults.allowedTags.concat([
          'svg',
          'animate',
          'text',
        ]),
        allowedAttributes: {
          ...sanitizeHtml.defaults.allowedAttributes,
          animate: ['attributename', 'values', 'dur', 'fill'],
          text: ['y'],
        },
        allowedSchemesAppliedToAttributes:
          sanitizeHtml.defaults.allowedSchemesAppliedToAttributes.concat([
            'values',
          ]),
      }
    );
    expect(out).not.toMatch(/javascript:/i);
  });

  it('GHSA-jxwj-j7wr-gfrw: </textarea/> cannot release a live <img onerror>', () => {
    const out = sanitizeHtml(
      '<textarea></textarea/><img src=x onerror="alert(document.domain)">',
      {
        allowedTags: sanitizeHtml.defaults.allowedTags.concat(['textarea']),
      }
    );
    // The payload may survive as escaped text; what must not survive is a live tag.
    expect(out.replace(/<\/?textarea>/g, '')).not.toContain('<');
  });

  // The advisories' own allow-all config.
  it.each([
    [
      'GHSA-374f-7chj-9948',
      '<svg><a href="#safe"><svg:animate attributeName="href" values="#safe;javascript:alert(1)" dur=".01s" fill="freeze"/></a></svg>',
    ],
    [
      'GHSA-8g6g-w2rq-xcmc',
      '<svg><a id="q" href="https://safe.example/ok"></a><animate href="#q" attributeName="xlink:href:x" values="javascript:alert(1)" dur="0.01s"></animate></svg>',
    ],
  ])('%s: a prefixed SMIL animation cannot target href', (_id, payload) => {
    const out = sanitizeHtml(payload, {
      allowedTags: false,
      allowedAttributes: false,
      allowedSchemes: ['http', 'https'],
      allowVulnerableTags: true, // silences the allow-all warning only
    });
    expect(out).toContain('<svg>');
    expect(out).not.toMatch(/javascript:/i);
  });

  it('GHSA-cv27-6wvh-8x7j: meta refresh cannot carry javascript:', () => {
    const out = sanitizeHtml(
      '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
      {
        allowedTags: ['meta'],
        allowedAttributes: { meta: ['http-equiv', 'content'] },
      }
    );
    expect(out).not.toMatch(/javascript:/i);
  });

  it('GHSA-x3q4-9hxx-gx8m: an implied close does not end a discarded region', () => {
    const out = sanitizeHtml(
      '<div><noscript></div><img src="http://evil.test/t.gif"></noscript>',
      {
        allowedTags: ['div', 'img'],
        allowedAttributes: { img: ['src'] },
        nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript'],
      }
    );
    expect(out).not.toContain('<img');
  });
});

// sanitize-html is CommonJS and require()s htmlparser2. htmlparser2 >= 11 is
// ESM-only, which loads only where require(esm) works; the Vercel function
// crashed on every request (FUNCTION_INVOCATION_FAILED) when it shipped. So
// `htmlparser2` is vendor/htmlparser2, a CommonJS build of the npm package.
describe('sanitize-html loads without require(esm)', () => {
  it('requires cleanly with --no-experimental-require-module', () => {
    const run = spawnSync(
      process.execPath,
      [
        '--no-experimental-require-module',
        '-e',
        "process.stdout.write(require('sanitize-html')('<b>x</b><script>1</script>'))",
      ],
      { cwd: path.resolve(__dirname, '../../..'), encoding: 'utf8' }
    );
    expect(run.stderr).not.toMatch(/ERR_REQUIRE_ESM/);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe('<b>x</b>');
  });

  it('vendor/htmlparser2 is built from the installed htmlparser2', () => {
    const run = spawnSync(
      process.execPath,
      ['scripts/vendor-htmlparser2.mjs', '--check'],
      { cwd: path.resolve(__dirname, '../../..'), encoding: 'utf8' }
    );
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });
});
