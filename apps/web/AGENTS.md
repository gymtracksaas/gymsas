<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Gymtrack web guidance

- Supabase in browser code is for Auth identity. Gymtrack business data goes through the NestJS API; do not query or mutate business tables directly from the browser.
- Use the verified Supabase JWT as the Gymtrack API bearer identity. Protected server-side requests to API Preview keep that bearer token and use the server-only Vercel deployment-protection bypass separately.
- Server-only values never use `NEXT_PUBLIC_*`. Treat every `NEXT_PUBLIC_*` variable as public; never expose database credentials, bypass values, or other secrets there.
- The current staff entry route is `/dashboard`. Platform Admin uses a separate `/admin` space that is being built; staff roles and platform capability remain separate.
- Keep personalized context private and refresh authorization from the API. Do not infer staff access from Supabase metadata or client-side route state.
