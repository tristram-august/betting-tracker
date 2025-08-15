import type { Handler } from "@netlify/functions";
import { getDb } from "./db";
import { getOrigin, json, ok } from "./guards";

export const handler: Handler = async (event) => {
  const origin = getOrigin(event);
  if (event.httpMethod === "OPTIONS") return json(200, {}, origin);

  const since = event.queryStringParameters?.since; // ISO string
  const match: any = {};
  if (since) match.createdAt = { $gte: since };

  const db = await getDb();

  const rows = await db.collection("bets").aggregate([
    { $match: match },
    {
      $project: {
        userId: 1,
        stake: 1,
        result: 1,
        dec: {
          $cond: [
            { $gt: ["$odds", 0] },
            { $add: [1, { $divide: ["$odds", 100] }] },
            { $add: [1, { $divide: [100, { $abs: "$odds" }] }] }
          ]
        }
      }
    },
    {
      $addFields: {
        net: {
          $switch: {
            branches: [
              { case: { $eq: ["$result", "win"] }, then: { $multiply: ["$stake", { $subtract: ["$dec", 1] }] } },
              { case: { $eq: ["$result", "loss"] }, then: { $multiply: ["$stake", -1] } }
            ],
            default: 0
          }
        }
      }
    },
    {
      $group: {
        _id: "$userId",
        staked: { $sum: "$stake" },
        profit: { $sum: "$net" },
        wins: { $sum: { $cond: [{ $eq: ["$result", "win"] }, 1, 0] } },
        losses: { $sum: { $cond: [{ $eq: ["$result", "loss"] }, 1, 0] } },
        pushes: { $sum: { $cond: [{ $in: ["$result", ["push", "void"]] }, 1, 0] } }
      }
    },
    { $addFields: { roi: { $cond: [{ $gt: ["$staked", 0] }, { $divide: ["$profit", "$staked"] }, 0] } } },
    { $sort: { profit: -1 } },
    { $limit: 50 }
  ]).toArray();

  return ok({ data: rows }, origin);
};
