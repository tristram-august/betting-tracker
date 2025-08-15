import type { Handler } from "@netlify/functions";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "./db";
import { getOrigin, json, ok, bad, unauth, notFound, readJson, requireUser } from "./guards";

const LegSchema = z.object({
  id: z.string().optional(),
  category: z.enum(["game", "player", "season", "other"]).optional(),
  market: z.string(),
  selection: z.string(),
  odds: z.number(),
  result: z.enum(["pending", "win", "loss", "push", "void"]).default("pending"),
  team: z.string().optional().nullable(),
  opponent: z.string().optional().nullable(),
  playerName: z.string().optional().nullable(),
  homeTeam: z.string().optional().nullable(),
  awayTeam: z.string().optional().nullable(),
  lineType: z.string().optional().nullable(),
  lineValue: z.number().optional().nullable(),
  lineSide: z.string().optional().nullable(),
  scope: z.enum(["team", "player"]).optional().nullable(),
  season: z.number().optional().nullable(),
  notes: z.string().optional(),
});

const BetSchema = z.object({
  type: z.enum(["single", "parlay"]),
  category: z.enum(["game", "player", "season", "other"]).optional(),
  sport: z.string().optional(),
  book: z.string().optional(),
  stake: z.number().min(0),
  odds: z.number(),
  result: z.enum(["pending", "win", "loss", "push", "void"]).default("pending"),
  notes: z.string().optional(),
  legs: z.array(LegSchema).default([]),
  createdAt: z.string().optional(), // ISO
});

const UpdateSchema = BetSchema.partial();

export const handler: Handler = async (event) => {
  const origin = getOrigin(event);
  if (event.httpMethod === "OPTIONS") return json(200, {}, origin);

  const user = requireUser(event);
  if (!user) return unauth(origin);

  const db = await getDb();
  const col = db.collection("bets");

  try {
    if (event.httpMethod === "GET") {
      const page = Math.max(1, parseInt(event.queryStringParameters?.page || "1", 10));
      const limit = Math.min(100, Math.max(1, parseInt(event.queryStringParameters?.limit || "50", 10)));
      const skip = (page - 1) * limit;

      const [data, total] = await Promise.all([
        col.find({ userId: user.id }).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
        col.countDocuments({ userId: user.id })
      ]);
      return ok({ data, pagination: { page, limit, total } }, origin);
    }

    if (event.httpMethod === "POST") {
      const body = BetSchema.parse(await readJson(event));
      const doc = {
        _id: new ObjectId(),
        userId: user.id,
        ...body,
        legs: body.legs.map((l) => ({ id: l.id || crypto.randomUUID(), ...l })),
        createdAt: body.createdAt || new Date().toISOString(),
      };
      await col.insertOne(doc as any);
      return ok({ data: doc }, origin);
    }

    const id = event.path.split("/").pop();
    if (!id) return bad("Missing id", origin);

    if (event.httpMethod === "PUT") {
      const patch = UpdateSchema.parse(await readJson(event));
      const res = await col.findOneAndUpdate(
        { _id: new ObjectId(id), userId: user.id },
        { $set: { ...patch } },
        { returnDocument: "after" }
      );
      if (!res.value) return notFound(origin);
      return ok({ data: res.value }, origin);
    }

    if (event.httpMethod === "DELETE") {
      const res = await col.findOneAndDelete({ _id: new ObjectId(id), userId: user.id });
      if (!res.value) return notFound(origin);
      return ok({ data: { deleted: true } }, origin);
    }

    return bad("Unsupported method", origin);
  } catch (err: any) {
    return json(500, { error: err?.message || "Server error" }, origin);
  }
};
