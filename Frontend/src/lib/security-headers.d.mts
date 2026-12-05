// Types for security-headers.mjs (plain JS so next.config.mjs can import it).
export interface Header {
  key: string;
  value: string;
}

export const securityHeaders: Header[];
export const securityHeaderRoutes: { source: string; headers: Header[] }[];
