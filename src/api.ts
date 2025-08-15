import { authHeader } from "./auth";

const API = "/api";

export async function listBets(page = 1, limit = 50) {
  const hdr = await authHeader();
  const res = await fetch(`${API}/bets?page=${page}&limit=${limit}`, { headers: { ...hdr } });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function createBet(bet: any) {
  const hdr = await authHeader();
  const res = await fetch(`${API}/bets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...hdr },
    body: JSON.stringify(bet),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function updateBet(id: string, patch: any) {
  const hdr = await authHeader();
  const res = await fetch(`${API}/bets/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...hdr },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function deleteBet(id: string) {
  const hdr = await authHeader();
  const res = await fetch(`${API}/bets/${id}`, { method: "DELETE", headers: { ...hdr } });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function getLeaderboard(params: { since?: string } = {}) {
  const q = new URLSearchParams(params as any).toString();
  const res = await fetch(`${API}/leaderboard${q ? `?${q}` : ""}`);
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}
