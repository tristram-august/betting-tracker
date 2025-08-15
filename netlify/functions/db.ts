import { MongoClient, Db } from "mongodb";

const uri = process.env.MONGODB_URI!;
const dbName = process.env.MONGODB_DB || "bettracker";

let client: MongoClient | null = null;
let db: Db | null = null;

export async function getDb(): Promise<Db> {
  if (db) return db;
  if (!uri) throw new Error("Missing MONGODB_URI env var");
  client = new MongoClient(uri, { maxPoolSize: 5 });
  await client.connect();
  db = client.db(dbName);

  // one-time indexes
  await Promise.all([
    db.collection("bets").createIndex({ userId: 1, createdAt: -1 }),
    db.collection("bets").createIndex({ result: 1 })
  ]);

  return db;
}
