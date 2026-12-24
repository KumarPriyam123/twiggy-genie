import { cookies } from "next/headers";
import { z } from "zod";
import { TOKEN_DAYS, userForToken, type User } from "./auth";
import { TwiggyError } from "./errors";

const COOKIE = "twiggy_session";

export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && !process.env.ALLOW_HTTP_COOKIES,
    path: "/",
    maxAge: TOKEN_DAYS.session * 86_400,
  });
}

export async function clearSessionCookie(): Promise<string | undefined> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  jar.delete(COOKIE);
  return token;
}

/** The REST API takes the browser cookie or the same bearer token as /mcp. */
export async function requireUser(request: Request): Promise<{ user: User; token: string }> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const token = bearer ?? (await cookies()).get(COOKIE)?.value;
  const user = token ? await userForToken(token) : null;
  if (!token || !user) throw new TwiggyError("UNAUTHORIZED", "Log in first.");
  return { user, token };
}

export async function readBody<S extends z.ZodType>(request: Request, schema: S): Promise<z.output<S>> {
  const body = await request.json().catch(() => {
    throw new TwiggyError("INVALID_INPUT", "The body must be JSON.");
  });
  return parse(schema, body);
}

export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw new TwiggyError("INVALID_INPUT", [issue.path.join("."), issue.message].filter(Boolean).join(": "));
}

type Context<P> = { params: Promise<P> };

/** Wraps a route handler: plain objects become JSON, and TwiggyErrors become their HTTP status. */
export function route<P = Record<string, never>>(run: (request: Request, params: P) => Promise<Response | object>) {
  return async (request: Request, context: Context<P>): Promise<Response> => {
    try {
      const result = await run(request, await context.params);
      return result instanceof Response ? result : Response.json(result);
    } catch (error) {
      if (error instanceof TwiggyError) return Response.json(error, { status: error.httpStatus });
      console.error(error);
      return Response.json({ error: { code: "INTERNAL", message: "Something went wrong on our side. Try again." } }, { status: 500 });
    }
  };
}

/** Streams JSON events to the browser. `run` finishes the stream by returning. */
export function eventStream<T>(run: (send: (event: T) => void, signal: AbortSignal) => Promise<void>, signal: AbortSignal): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: T) => {
        if (!signal.aborted) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      await run(send, signal);
      if (!signal.aborted) controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" } });
}
