import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createSign, generateKeyPairSync, randomUUID, type KeyObject } from "node:crypto";

/**
 * A local Auth provider for the browser acceptance journey (GYM-77).
 *
 * The Admin journey needs a verified Platform Admin identity. The shared DEV
 * Auth project is not reachable from a disposable acceptance run, and no
 * dedicated QA provider is configured, so this double issues the identities the
 * run owns: it publishes the JWKS the API verifies against and answers the
 * password and refresh grants the web's session client uses.
 *
 * It is a test double for the identity provider only. The application, the API,
 * the database and the browser are the real ones: the API verifies the issued
 * token against this JWKS with its own verifier, and the session reaches the
 * browser through the web's own Supabase client.
 */
export interface LocalAuthIdentity {
  readonly subject: string;
  readonly email: string;
}

export interface LocalAuthProvider {
  /** The provider origin the API and the web are configured with. */
  readonly url: string;
  /** Stop the provider and release its port. */
  close(): Promise<void>;
}

function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

interface Claims {
  readonly sub: string;
  readonly email: string;
  readonly role: string;
  readonly aud: string;
  readonly iss: string;
  readonly session_id: string;
  readonly iat: number;
  readonly exp: number;
}

function issueToken(privateKey: KeyObject, issuer: string, identity: LocalAuthIdentity, sessionId: string): string {
  const header = { alg: "RS256", typ: "JWT", kid: "gymtrack-local-acceptance" };
  const claims: Claims = {
    sub: identity.subject,
    email: identity.email,
    role: "authenticated",
    aud: "authenticated",
    iss: issuer,
    session_id: sessionId,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  return `${signingInput}.${base64url(signer.sign(privateKey))}`;
}

export async function startLocalAuthProvider(
  identities: readonly LocalAuthIdentity[],
  openSession: (subject: string, sessionId: string) => Promise<void>,
): Promise<LocalAuthProvider> {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  const keys = [{ ...jwk, kid: "gymtrack-local-acceptance", alg: "RS256", use: "sig" }];
  const known = new Map(identities.map((identity) => [identity.email, identity]));

  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const issuer = `${origin}/auth/v1`;
    response.setHeader("Access-Control-Allow-Origin", "*");
    // The Auth client sends its own version header, so the preflight has to
    // allow exactly what the browser asked for.
    response.setHeader(
      "Access-Control-Allow-Headers",
      String(request.headers["access-control-request-headers"] ?? "authorization, apikey, content-type"),
    );
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }
    if (url.pathname === "/auth/v1/.well-known/jwks.json") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ keys }));
      return;
    }
    if (url.pathname === "/auth/v1/token") {
      const body = await readBody(request);
      const requested = body.email ? known.get(String(body.email)) : undefined;
      // An unknown address is refused exactly like a real provider would.
      const identity = requested ?? identities[0];
      const sessionId = randomUUID();
      if (requested) await openSession(identity.subject, sessionId);
      const accessToken = issueToken(privateKey, issuer, identity, sessionId);
      response.writeHead(requested ? 200 : 400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          access_token: accessToken,
          refresh_token: randomUUID(),
          token_type: "bearer",
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: identity.subject, email: identity.email, role: "authenticated" },
        }),
      );
      return;
    }
    if (url.pathname === "/auth/v1/user") {
      const authorization = String(request.headers.authorization ?? "");
      const subject = authorization.includes(".")
        ? decodeJwtSubject(authorization.replace(/^Bearer\s+/i, ""))
        : identities[0].subject;
      const identity = identities.find((entry) => entry.subject === subject) ?? identities[0];
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ id: identity.subject, email: identity.email, role: "authenticated" }),
      );
      return;
    }
    if (url.pathname === "/auth/v1/logout") {
      response.writeHead(204).end();
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ message: "not found" }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function decodeJwtSubject(token: string): string {
  const payload = token.split(".")[1];
  if (!payload) return "";
  try {
    const decoded: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return decoded && typeof decoded === "object" && typeof (decoded as { sub?: unknown }).sub === "string"
      ? (decoded as { sub: string }).sub
      : "";
  } catch {
    return "";
  }
}
