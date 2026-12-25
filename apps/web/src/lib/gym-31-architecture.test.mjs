import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Structural guards for the GYM-31 web architecture.
 *
 * Unit tests prove behaviour of the extracted logic. These checks prove the
 * things that are only visible at the file/module level and that a refactor
 * could silently break: which module owns a secret, which modules are client
 * components, and whether a one-time token can ever reach a URL.
 *
 * This is a source scan of `apps/web/src` only. It performs no network access.
 */

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function normalizePath(path) {
  return path.replaceAll("\\", "/");
}

function walk(dir) {
  const out = [];

  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);

    if (statSync(full).isDirectory()) {
      out.push(...walk(full));
    } else {
      out.push(full);
    }
  }

  return out;
}

const FILES = walk(SRC).map((path) => ({
  path,
  rel: normalizePath(relative(SRC, path)),
  text: readFileSync(path, "utf8"),
}));

const codeFiles = FILES.filter(
  (file) =>
    /\.(ts|tsx)$/.test(file.rel) &&
    !file.rel.endsWith(".d.ts"),
);

const isClientComponent = (file) =>
  /^\s*["']use client["']/.test(file.text);

const clientFiles = codeFiles.filter(isClientComponent);

/**
 * Prose in a doc comment must not satisfy — or trip — a structural check, so
 * content assertions run against code with comments removed.
 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function read(rel) {
  const normalizedRel = normalizePath(rel);

  const file = FILES.find(
    (candidate) => candidate.rel === normalizedRel,
  );

  assert.ok(file, `missing ${normalizedRel}`);

  return file.text;
}

function readCode(rel) {
  return stripComments(read(rel));
}

test(
  "the Vercel protection bypass secret is read in exactly one module",
  () => {
    const readers = codeFiles.filter((file) =>
      file.text.includes(
        "GYMTRACK_API_PROTECTION_BYPASS_SECRET",
      ),
    );

    assert.deepEqual(
      readers.map((file) => file.rel),
      ["lib/api/server-api.ts"],
      "the bypass secret must be read only by the shared server transport",
    );
  },
);

test(
  "the bypass secret is never referenced from a client component",
  () => {
    for (const file of clientFiles) {
      assert.equal(
        file.text.includes(
          "GYMTRACK_API_PROTECTION_BYPASS_SECRET",
        ),
        false,
        `${file.rel} is a client component and must never see the bypass secret`,
      );

      assert.equal(
        file.text.includes("x-vercel-protection-bypass"),
        false,
        `${file.rel} must not construct the bypass header`,
      );
    }
  },
);

test(
  "no client component imports the server transport or the server Supabase client",
  () => {
    const forbidden = [
      "@/lib/api/server-api",
      "@/lib/invitations/bridge",
      "@/lib/supabase/server",
      "@/lib/api/auth",
    ];

    for (const file of clientFiles) {
      for (const specifier of forbidden) {
        assert.equal(
          file.text.includes(`from "${specifier}"`),
          false,
          `${file.rel} (client component) must not import ${specifier}`,
        );
      }
    }
  },
);

test("no client component reaches the Nest API directly", () => {
  for (const file of clientFiles) {
    assert.equal(
      file.text.includes("NEXT_PUBLIC_API_URL"),
      false,
      `${file.rel} must not construct an API URL; it uses a same-origin relay`,
    );

    assert.equal(
      /Authorization\s*[:=]/.test(file.text),
      false,
      `${file.rel} must not construct an Authorization header`,
    );
  }
});

test(
  "the client-side invitation relay posts to this app's own endpoints, not to Nest",
  () => {
    const contract = readCode(
      "lib/invitations/contract.ts",
    );

    assert.match(
      contract,
      /INVITATION_RESOLVE_ENDPOINT = "\/invite\/resolve"/,
    );

    assert.match(
      contract,
      /INVITATION_ACCEPT_ENDPOINT = "\/invite\/accept"/,
    );

    const code = readCode(
      "lib/invitations/client-bridge.ts",
    );

    assert.equal(
      code.includes("/v1/staff-invitations"),
      false,
    );

    assert.equal(
      code.includes("INVITATION_RESOLVE_ENDPOINT"),
      true,
    );

    assert.equal(
      code.includes("INVITATION_ACCEPT_ENDPOINT"),
      true,
    );
  },
);

test(
  "no service-role key appears anywhere in the web app",
  () => {
    for (const file of codeFiles) {
      assert.equal(
        /service_role|SERVICE_ROLE/i.test(file.text),
        false,
        `${file.rel}`,
      );

      assert.equal(
        /supabase\.auth\.admin/.test(file.text),
        false,
        `${file.rel}`,
      );

      assert.equal(
        /createAdminClient/.test(file.text),
        false,
        `${file.rel}`,
      );
    }
  },
);

test("no business table is written from the browser", () => {
  for (const file of clientFiles) {
    assert.equal(
      /(?<!\bArray)\.from\(/.test(file.text),
      false,
      `${file.rel} must not query Supabase tables`,
    );
  }
});

function queryTokenViolations(source) {
  const rules = [
    [/[?&]token=/, "builds a token query parameter"],
    [
      /searchParams\.get\(["']token["']\)/,
      "reads a token query parameter",
    ],
    [
      /URLSearchParams\([^)]*token/,
      "builds token search params",
    ],
  ];

  return rules
    .filter(([pattern]) => pattern.test(source))
    .map(([, label]) => label);
}

test(
  "an invitation token can never be placed in a URL query string",
  () => {
    for (const file of codeFiles) {
      const violations = queryTokenViolations(
        stripComments(file.text),
      );

      assert.deepEqual(
        violations,
        [],
        `${file.rel} ${violations.join("; ")}`,
      );
    }
  },
);

test(
  "the query-token guard enforces code, not the prose that documents it",
  () => {
    const documented = [
      "/** Never emit ?token= — the fragment is the only permitted carrier. */",
      '// and never read a token back: searchParams.get("token") is forbidden',
      "const invite = `${origin}/invite#token=${token}`;",
    ];

    assert.deepEqual(
      queryTokenViolations(
        stripComments(documented.join("\n")),
      ),
      [],
      "documentation of the prohibition must not fail the guard",
    );

    for (const executable of [
      "const url = `${origin}/invite?token=${token}`;",
      "const url = `${origin}/invite&token=${token}`;",
      'const read = searchParams.get("token");',
      "const read = searchParams.get('token');",
      "const params = new URLSearchParams({ token });",
    ]) {
      assert.ok(
        queryTokenViolations(executable).length > 0,
        `executable query-string token construction must fail the guard: ${executable}`,
      );
    }

    assert.ok(
      queryTokenViolations(
        stripComments(
          "// never emit ?token=\nconst url = `${origin}/invite?token=${token}`;",
        ),
      ).length > 0,
      "a comment must not mask executable token construction beside it",
    );
  },
);

test("the callback reads only the code parameter", () => {
  const flow = read(
    "lib/auth/callback-flow.ts",
  );

  assert.equal(
    flow.includes('CALLBACK_CODE_PARAM = "code"'),
    true,
  );

  for (const param of [
    "next",
    "returnTo",
    "redirectTo",
    "continueUrl",
  ]) {
    assert.equal(
      new RegExp(
        `(get|has|searchParams)\\([^)]*${param}`,
        "i",
      ).test(flow),
      false,
      `callback must not read ${param}`,
    );
  }

  const route = read(
    "app/auth/callback/route.ts",
  );

  for (const param of [
    "next",
    "returnTo",
    "redirectTo",
  ]) {
    assert.equal(
      route.includes(`"${param}"`),
      false,
      `callback route must not read ${param}`,
    );
  }
});

test(
  "the auth callback is a Route Handler, not a React page",
  () => {
    assert.ok(
      read(
        "app/auth/callback/route.ts",
      ).includes("export async function GET"),
    );

    const siblings = FILES.filter((file) =>
      file.rel.startsWith(
        "app/auth/callback/page",
      ),
    );

    assert.deepEqual(
      siblings,
      [],
      "the callback must not also exist as a page",
    );
  },
);

test(
  "no invitation token is logged, and no token string reaches the invite screen",
  () => {
    for (const rel of [
      "lib/invitations/pending-invitation-browser.ts",
      "lib/invitations/fragment.ts",
      "lib/invitations/pending-invitation-store.ts",
      "app/invite/invite-receiver.tsx",
      "app/invite/resolve/route.ts",
      "app/invite/accept/route.ts",
      "lib/invitations/bridge.ts",
    ]) {
      assert.equal(
        /console\.(log|info|warn|error|debug)/.test(
          readCode(rel),
        ),
        false,
        `${rel} must not log`,
      );
    }

    const receiver = readCode(
      "app/invite/invite-receiver.tsx",
    );

    const allowed =
      /requestInvitationResolve|requestInvitationAccept|readPendingInvitation/;

    for (const line of receiver.split("\n")) {
      if (!line.includes(".token")) continue;

      assert.match(
        line,
        allowed,
        `invite receiver handles a token outside the relay: ${line.trim()}`,
      );
    }

    assert.equal(
      receiver.includes(
        "invitationSummaryLines(invitation)",
      ),
      true,
    );
  },
);

test(
  "/start is a server component that passes only a routing projection",
  () => {
    const page = read(
      "app/start/page.tsx",
    );

    assert.equal(
      isClientComponent({ text: page }),
      false,
      "/start page must stay a server component",
    );

    assert.equal(
      page.includes("toStartRoutingContext"),
      true,
    );

    assert.equal(
      page.includes(
        "<StartRouter context={context} />",
      ),
      true,
    );

    for (const leak of [
      "organizations.map",
      "context.user",
      "context.organizations",
      "invitation.token",
    ]) {
      assert.equal(
        page.includes(leak),
        false,
        `/start page must not pass ${leak}`,
      );
    }

    assert.equal(
      isClientComponent({
        text: read(
          "app/start/start-router.tsx",
        ),
      }),
      true,
    );
  },
);

test(
  "/invite stays a public route and is not a client-only token handler",
  () => {
    assert.equal(
      isClientComponent({
        text: read(
          "app/invite/page.tsx",
        ),
      }),
      false,
    );

    assert.equal(
      isClientComponent({
        text: read(
          "app/invite/invite-receiver.tsx",
        ),
      }),
      true,
    );

    const receiver = read(
      "app/invite/invite-receiver.tsx",
    );

    const captureIndex =
      receiver.indexOf(
        "captureInvitationFromLocation()",
      );

    const resolveIndex =
      receiver.indexOf(
        "requestInvitationResolve(",
      );

    assert.ok(
      captureIndex > 0,
      "the receiver must capture the fragment",
    );

    assert.ok(
      resolveIndex > captureIndex,
      "capture must precede the first resolve call",
    );
  },
);

test("first-site completion uses a fresh document for dashboard content", () => {
  const firstSite = readCode("app/onboarding/first-site/first-site-form.tsx");
  assert.match(firstSite, /window\.location\.replace\(\s*"\/dashboard"\s*\)/);
});

test("password login uses a fresh document and keeps invitations on /start", () => {
  const form = readCode("app/login/login-form.tsx");
  assert.match(form, /signInWithPassword/);
  assert.match(form, /completeBrowserSignIn\(/);
  const passwordChangeForm = readCode("app/start/password-change-form.tsx");
  assert.match(passwordChangeForm, /signInAfterPasswordChange\(/);
  assert.match(passwordChangeForm, /completeBrowserSignIn\(/);
  const postSignIn = readCode("lib/auth/post-sign-in.ts");
  assert.match(postSignIn, /window\.location\.replace\(/);
  assert.match(postSignIn, /readPendingInvitationSnapshot\(\) === "absent"/);
  assert.match(postSignIn, /"\/dashboard\?entry=login"/);
  assert.match(postSignIn, /AUTH_ENTRY_PATH/);
  const landing = readCode("app/dashboard/_components/direct-login-invitation.tsx");
  assert.match(landing, /invitation === "unknown"\) return/);
  assert.match(landing, /router\.replace\("\/invite"\)/);
  assert.match(landing, /invitation === "absent" \? children : fallback/);
  assert.doesNotMatch(landing, /invitation=checked/);
  assert.doesNotMatch(landing, /window\.history\.replaceState\(null, "", "\/dashboard"\)/);
  assert.match(landing, /window\.history\.replaceState\(null, "", canonical\)/);
  const page = readCode("app/dashboard/page.tsx");
  assert.match(page, /if \(directLogin && params\.organization === undefined\) return renderDirectLogin\(params\)/);
  assert.match(page, /loadDashboardOverview\(null, null, decision\.promise\)/);
  assert.match(page, /const implicitOrganization = !directLogin && params\.organization === undefined;/);
  assert.match(page, /redirect\(DASHBOARD_ENTRY_PATHS\[opened\.route\]\)/);
  assert.match(page, /await getWorkspaceOutageBootstrap\(\)/);
  assert.match(page, /<DirectLoginCanonicalUrl organizationId=\{organization\.id\} \/>/);
});

test("a pending invitation never outlives its document, so direct-login exits cannot meet a late one", () => {
  const pending = readCode("lib/invitations/pending-invitation-browser.ts");
  assert.match(pending, /storage: memoryPendingInvitationStorage\(\)/);
  assert.doesNotMatch(pending, /storage: window\.(?:local|session)Storage/);
  assert.match(pending, /captureInvitationFragment\(/);
  const login = readCode("app/login/login-form.tsx");
  assert.match(login, /completeBrowserSignIn\(/);
  const postSignIn = readCode("lib/auth/post-sign-in.ts");
  assert.match(postSignIn, /readPendingInvitationSnapshot\(\) === "absent"/);
});

test(
  "signup uses the publishable browser client only",
  () => {
    const form = readCode(
      "app/signup/signup-form.tsx",
    );

    assert.equal(
      form.includes(
        "createBrowserSupabaseClient",
      ),
      true,
    );

    assert.equal(
      form.includes(
        "@/lib/supabase/server",
      ),
      false,
    );

    assert.equal(
      /service[_-]?role/i.test(form),
      false,
    );

    assert.equal(
      form.includes("submitSignup"),
      true,
    );
  },
);

test(
  "no database migration or backend file was touched by the web work",
  () => {
    for (const file of codeFiles) {
      assert.equal(
        /from ["']drizzle-orm/.test(file.text),
        false,
        `${file.rel}`,
      );

      assert.equal(
        /supabase\/migrations/.test(file.text),
        false,
        `${file.rel}`,
      );
    }
  },
);

test(
  "only the shared transport builds the Authorization header",
  () => {
    const builders = codeFiles.filter((file) =>
      /Authorization:\s*`Bearer/.test(
        file.text,
      ),
    );

    assert.deepEqual(
      builders.map(
        (file) => file.rel,
      ),
      ["lib/api/server-api.ts"],
    );
  },
);

test(
  "every relative import inside src/lib uses an explicit extension",
  () => {
    for (const file of codeFiles.filter(
      (candidate) =>
        candidate.rel.startsWith(
          "lib/",
        ),
    )) {
      const specifiers = [
        ...file.text.matchAll(
          /from\s+"(\.[^"]*)"/g,
        ),
      ].map(
        (match) => match[1],
      );

      for (const specifier of specifiers) {
        assert.match(
          specifier,
          /\.(ts|tsx|js|mjs|cjs)$/,
          `${file.rel} imports "${specifier}" without a file extension`,
        );
      }
    }
  },
);

test(
  "dashboard keeps its failure mapping and never renders an outage as no-access",
  () => {
    const code = readCode(
      "app/dashboard/page.tsx",
    );

    assert.match(
      code,
      /kind === "unauthenticated"\) redirect\("\/login"\)/,
    );

    assert.match(
      code,
      /kind === "denied"\) redirect\("\/no-access"\)/,
    );

    assert.equal(
      code.includes(
        'kind === "unavailable"',
      ),
      false,
      "no explicit unavailable redirect expected",
    );

    assert.equal(
      code.includes(
        "temporairement indisponible",
      ),
      true,
    );

    assert.equal(
      /kind === "denied"\)[\s\S]{0,400}kind === "unavailable"\)/.test(
        code,
      ),
      false,
    );
  },
);

test(
  "no-access distinguishes an outage from a genuine zero-access account",
  () => {
    const code = readCode(
      "app/no-access/page.tsx",
    );

    assert.match(
      code,
      /kind === "unauthenticated"\) redirect\("\/login"\)/,
    );

    assert.match(
      code,
      /kind === "unavailable"\) \{/,
    );

    assert.equal(
      code.includes(
        "temporairement indisponible",
      ),
      true,
    );

    assert.equal(
      /kind === "unavailable"\) redirect/.test(
        code,
      ),
      false,
    );
  },
);

test(
  "no-sites and the organization selector keep their auth mappings",
  () => {
    for (const rel of [
      "app/no-sites/page.tsx",
      "app/select-organization/page.tsx",
    ]) {
      const code = readCode(rel);

      assert.match(
        code,
        /kind === "unauthenticated"\) redirect\("\/login"\)/,
        rel,
      );

      assert.match(
        code,
        /kind === "denied"\) redirect\("\/no-access"\)/,
        rel,
      );

      assert.equal(
        code.includes(
          "temporairement indisponible",
        ),
        true,
        rel,
      );

      assert.equal(
        /kind === "unavailable"\) redirect/.test(
          code,
        ),
        false,
        rel,
      );
    }
  },
);

test(
  "every role-shell page derives its data from the canonical context via workspace bootstrap",
  () => {
    assert.match(read("lib/api/workspace-bootstrap.ts"), /resolveWorkspaceBootstrap\(getMeContext, getCredentialOnboarding, checkOnboardingDuringContextOutage\)/);
    for (const rel of [
      "app/dashboard/page.tsx",
      "app/no-access/page.tsx",
      "app/no-sites/page.tsx",
      "app/select-organization/page.tsx",
      "app/start/page.tsx",
    ]) {
      assert.equal(
        read(rel).includes("getWorkspaceBootstrap"),
        true,
        rel,
      );

      assert.equal(
        isClientComponent({
          text: read(rel),
        }),
        false,
        `${rel} must stay a server component`,
      );
    }
    for (const rel of [
      "app/admin/layout.tsx",
      "app/dashboard/page.tsx",
      "app/no-access/page.tsx",
      "app/no-sites/page.tsx",
      "app/select-organization/page.tsx",
      "app/start/page.tsx",
    ]) {
      const routeCode = readCode(rel);
      assert.match(
        routeCode,
        /isSessionInvalidated\((?:bootstrap|result)\)\) redirect\(SESSION_INVALIDATED_REAUTH_PATH\)/,
        rel,
      );
      assert.equal(routeCode.includes('"/login?reauth=1"'), false, rel);
      assert.equal(routeCode.match(/getWorkspaceBootstrap\(/g)?.length, 1, `${rel} must bootstrap exactly once`);
    }
  },
);

test(
  "logout is still a Route Handler with GET and POST",
  () => {
    const code = readCode(
      "app/logout/route.ts",
    );

    assert.equal(
      code.includes(
        "export async function GET",
      ),
      true,
    );

    assert.equal(
      code.includes(
        "export async function POST",
      ),
      true,
    );

    assert.equal(
      code.includes(
        'supabase.auth.signOut({ scope: "local" })',
      ),
      true,
    );
    assert.match(code, /after\(\(\) => revokeAfterLogout\(/);
    assert.doesNotMatch(code, /signOut\(\)|scope: "(?:global|others)"/);

    assert.equal(
      code.includes(
        "logoutRedirectDestination(request.url)",
      ),
      true,
    );

    assert.equal(
      code.includes(
        "LOGOUT_REDIRECT_STATUS",
      ),
      true,
    );
  },
);
