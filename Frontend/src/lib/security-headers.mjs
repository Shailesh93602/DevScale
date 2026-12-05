// Headers for every frontend response; it sent none (the API's helmet does not cover it).
// No loading directives in the CSP: Next inline scripts, Monaco, Supabase and Sentry
// would each need a source, and a wrong guess blanks pages in production.
export const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=()',
  },
];

export const securityHeaderRoutes = [
  { source: '/:path*', headers: securityHeaders },
];
