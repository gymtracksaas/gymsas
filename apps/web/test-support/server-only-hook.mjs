/**
 * Test-only accommodation for the native `server-only` marker.
 *
 * `src/lib/api/server-api.ts` is marked with `import "server-only"`. Next's
 * compiler resolves that marker itself: it is valid inside a Server Component
 * and rejected inside a Client Component. The marker is not a runtime
 * dependency, and plain Node has no client/server split, so Node cannot
 * resolve the `server-only` specifier on its own.
 *
 * This hook resolves exactly that one specifier to an empty module so the
 * direct Node unit tests can still import the real transport module. It is
 * loaded only by the web test command (`--import`) and must never be
 * imported from application code: it neutralises the marker for the Node
 * test process only, never for the Next compiler that enforces the boundary.
 */

import { registerHooks } from "node:module";

/** The one and only specifier this hook answers. */
const SERVER_ONLY_SPECIFIER = "server-only";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier !== SERVER_ONLY_SPECIFIER) {
      return nextResolve(specifier, context);
    }

    return {
      url: "data:text/javascript,",
      format: "module",
      shortCircuit: true,
    };
  },
});
