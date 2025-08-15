import { HandlerEvent } from "@netlify/functions";

export function json(status: number, body: unknown, origin?: string) {
  return {
    statusCode: status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": origin || "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS"
    },
    body: JSON.stringify(body),
  };
}

export const ok = (b: unknown, o?: string) => json(200, b, o);
export const bad = (m: string, o?: string) => json(400, { error: m }, o);
export const unauth = (o?: string) => json(401, { error: "Unauthorized" }, o);
export const notFound = (o?: string) => json(404, { error: "Not found" }, o);

export function getOrigin(event: HandlerEvent) {
  return event.headers?.origin || undefined;
}

export function requireUser(event: HandlerEvent): { id: string } | null {
  const user = (event as any).clientContext?.user;
  if (!user?.sub) return null;
  return { id: user.sub as string };
}

export async function readJson<T = any>(event: HandlerEvent): Promise<T> {
  if (!event.body) throw new Error("Missing body");
  return JSON.parse(event.body) as T;
}
