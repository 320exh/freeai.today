# Project scope and domain boundary

This repository is for the public website at **freeai.today** only.

**os.freeai.today is a separate, private tool belonging to another project.** It is not part
of this codebase, not a deployment target, and not something to manage from this repository.

## Do not touch os.freeai.today

- Do not inspect, test, browse, monitor, troubleshoot, deploy to, or make requests to
  `os.freeai.today`.
- Do not edit or change its code, services, processes, ports, data, DNS, Cloudflare settings,
  reverse-proxy configuration, or any other related infrastructure.
- Do not add routing, rewrites, redirects, or host-based behavior for `os.freeai.today` here.
- Do not assume that shared hosting or infrastructure makes the projects interchangeable.
- If a proposed change to **freeai.today** could affect `os.freeai.today`—including a shared
  server, proxy, DNS, or Cloudflare change—stop and ask the user before proceeding.

Keep all work in this repository scoped to **freeai.today**. Treat this boundary as active
unless the user explicitly changes it in a future instruction.

## Decision-making under uncertainty

When uncertainty affects a project decision, investigate before dropping or narrowing the feature. Check the controlling primary source, verify the exact use case, and try another source or retrieval method if the first fails. Distinguish a confirmed restriction, an allowed use with conditions, and an unresolved question. If a third party must answer, state the exact question and contact path, and continue the work that does not depend on the answer. Do not turn ‘I haven’t verified this’ into ‘we can’t do this.’

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
