// File: src/App.tsx
import React, { useEffect, useMemo, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import Papa from "papaparse";

/**
 * Betting Tracker — minimal React + TS
 * - Singles + Parlays with category-aware Add/Edit
 * - Preset market lists (NFL) for Game/Player/Season
 * - CSV import/export (canonical), localStorage persistence
 * - Read-only embed: add ?view=public (Edit/Delete hidden)
 */

// ---------- Types ----------
export type BetResult = "pending" | "win" | "loss" | "push" | "void";
export type BetCategory = "game" | "player" | "season" | "other";
export type SeasonScope = "team" | "player";

export interface BetLeg {
  id: string;
  // Core
  market: string;
  selection: string;
  odds: number; // American
  result: BetResult;
  notes?: string;

  // Category + structured (optional)
  category?: BetCategory;
  sport?: string | null;

  // Game
  homeTeam?: string | null;
  awayTeam?: string | null;

  // Team/players
  playerName?: string | null;
  team?: string | null;
  opponent?: string | null;

  // Line/side
  lineType?: string | null;  // e.g., spread, total, receiving_yds
  lineValue?: number | null; // e.g., -3.5, 47.5, 89.5
  lineSide?: string | null;  // e.g., OVER, UNDER

  // Season
  season?: number | null;
  scope?: SeasonScope | null; // team | player
}

export interface Bet {
  id: string;
  createdAt: string; // ISO
  book: "DraftKings" | string;
  sport?: string | null;
  type: "single" | "parlay";

  // High-level category for singles (parlays use leg.category)
  category?: BetCategory;

  // Existing structured single fields (kept for backward compat)
  season?: number | null;
  week?: number | null;
  gameId?: string | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
  playerName?: string | null;
  team?: string | null;
  opponentTeam?: string | null;
  lineType?: string | null;
  lineValue?: number | null;
  lineSide?: string | null;

  // Financials
  odds: number; // single: explicit; parlay: derived; stored for convenience
  stake: number;
  payoutSettled?: number | null;
  result: BetResult;

  legs: BetLeg[]; // empty for singles
  notes?: string;
}

// ---------- Constants ----------
const STORAGE_KEY = "bet-tracker:v1";

// Preset markets (NFL)
const GAME_MARKETS = ["Moneyline", "Spread", "Total", "Alt Spread", "Alt Total"] as const;
const PLAYER_MARKETS = [
  "Passing Yds",
  "Rushing Yds",
  "Receiving Yds",
  "Receptions",
  "Completions",
  "Attempts",
  "Anytime TD",
] as const;
const SEASON_MARKETS = [
  "Season Wins",
  "Division Winner",
  "Conference Winner",
  "Super Bowl Winner",
  "MVP",
  "OPOY",
  "DPOY",
  "OROY",
  "DROY",
] as const;

const OULabels = ["OVER", "UNDER"] as const;

// ---------- Odds / math ----------
function americanToDecimal(odds: number): number {
  if (!Number.isFinite(odds) || odds === 0) return 1;
  return odds > 0 ? 1 + odds / 100 : 1 + 100 / Math.abs(odds);
}
function decimalToAmerican(decimalOdds: number): number {
  if (!Number.isFinite(decimalOdds) || decimalOdds <= 1) return 0;
  const profitFactor = decimalOdds - 1;
  return profitFactor >= 1 ? Math.round(profitFactor * 100) : Math.round(-100 / profitFactor);
}
function parlayDecimalOdds(legs: BetLeg[]): number {
  return legs.reduce((acc, leg) => acc * americanToDecimal(leg.odds), 1);
}
function computeGrossReturn(stake: number, decimalOdds: number): number {
  return round2(stake * decimalOdds);
}
function computeNetProfit(stake: number, decimalOdds: number): number {
  return round2(stake * (decimalOdds - 1));
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
function formatCurrency(n: number) {
  return n.toLocaleString(undefined, { style: "currency", currency: "USD" });
}

// ---------- CSV import/export ----------
type RawRow = Record<string, string | number | null | undefined>;
function coerceNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function normalizeResult(r?: string | null): BetResult {
  const s = (r || "pending").toString().trim().toLowerCase();
  if (["win", "won"].includes(s)) return "win";
  if (["loss", "lost"].includes(s)) return "loss";
  if (s === "push") return "push";
  if (s === "void") return "void";
  return "pending";
}

function parseLegacyCsv(rows: RawRow[]): Bet[] {
  return rows.map((r) => {
    const id = uuidv4();
    const stake = Number(r["bet_amount"]) || 0;
    const odds = Number(r["odds"]) || 0;
    return {
      id,
      createdAt: new Date().toISOString(),
      book: "DraftKings",
      season: coerceNumber(r["season"]) ?? null,
      week: coerceNumber(r["week"]) ?? null,
      sport: "NFL",
      type: String(r["bet_type"] || "single").toLowerCase() === "parlay" ? "parlay" : "single",
      gameId: String(r["game_id"] || "") || null,
      homeTeam: String(r["home_team"] || "") || null,
      awayTeam: String(r["away_team"] || "") || null,
      playerName: String(r["player_name"] || "") || null,
      team: String(r["team"] || "") || null,
      opponentTeam: String(r["opponent_team"] || "") || null,
      lineType: String(r["line_type"] || "") || null,
      lineValue: coerceNumber(r["line_value"]),
      lineSide: String(r["line_side"] || "") || null,
      odds,
      stake,
      payoutSettled: coerceNumber(r["payout"]) ?? null,
      result: normalizeResult(String(r["result"] || "pending")),
      legs: [],
      notes: String(r["notes"] || "") || undefined,
    } as Bet;
  });
}

function parseCanonicalCsv(rows: RawRow[]): Bet[] {
  const byParlay = new Map<string, Bet>();
  const singles: Bet[] = [];

  for (const r of rows) {
    const isParlay = String(r["is_parlay"] || "").toLowerCase() === "true";
    const base: Partial<Bet> = {
      id: (r["id"] as string) || uuidv4(),
      createdAt: (r["created_at"] as string) || new Date().toISOString(),
      book: (r["book"] as string) || "DraftKings",
      season: coerceNumber(r["season"]) ?? null,
      week: coerceNumber(r["week"]) ?? null,
      sport: (r["sport"] as string) || null,
      type: isParlay ? "parlay" : "single",
      gameId: (r["game_id"] as string) || null,
      homeTeam: (r["home_team"] as string) || null,
      awayTeam: (r["away_team"] as string) || null,
      playerName: (r["player_name"] as string) || null,
      team: (r["team"] as string) || null,
      opponentTeam: (r["opponent_team"] as string) || null,
      lineType: (r["line_type"] as string) || null,
      lineValue: coerceNumber(r["line_value"]),
      lineSide: (r["line_side"] as string) || null,
      odds: Number(r["odds"]) || 0,
      stake: Number(r["stake"]) || Number(r["bet_amount"]) || 0,
      payoutSettled: coerceNumber(r["payout"]) ?? null,
      result: normalizeResult(r["result"] as string),
      notes: (r["notes"] as string) || undefined,
      category: (r["category"] as BetCategory) || undefined,
    };

    if (!isParlay) {
      const bet: Bet = { ...(base as Bet), type: "single", legs: [], odds: base.odds || 0 } as Bet;
      singles.push(bet);
      continue;
    }

    const parlayId = (r["parlay_id"] as string) || (base.id as string);
    const leg: BetLeg | null =
      r["leg_index"] !== undefined || r["leg_market"]
        ? {
            id: (r["leg_id"] as string) || uuidv4(),
            market: (r["leg_market"] as string) || "",
            selection: (r["leg_selection"] as string) || "",
            team: (r["leg_team"] as string) || null,
            opponent: (r["leg_opponent"] as string) || null,
            playerName: (r["leg_player"] as string) || null,
            homeTeam: (r["leg_home_team"] as string) || null,
            awayTeam: (r["leg_away_team"] as string) || null,
            lineType: (r["leg_line_type"] as string) || null,
            lineValue: coerceNumber(r["leg_line_value"]),
            lineSide: (r["leg_line_side"] as string) || null,
            category: (r["leg_category"] as BetCategory) || undefined,
            scope: (r["leg_scope"] as SeasonScope) || null,
            season: coerceNumber(r["leg_season"]),
            odds: Number(r["leg_odds"]) || Number(r["odds"]) || 0,
            result: normalizeResult(r["leg_result"] as string),
            notes: (r["leg_notes"] as string) || undefined,
          }
        : null;

    const existing = byParlay.get(parlayId);
    if (!existing) {
      byParlay.set(parlayId, {
        ...(base as Bet),
        id: parlayId,
        type: "parlay",
        legs: leg ? [leg] : [],
      });
    } else if (leg) {
      existing.legs.push(leg);
    }
  }

  const parlays = Array.from(byParlay.values()).map((p) => {
    const dec = parlayDecimalOdds(p.legs);
    return { ...p, odds: decimalToAmerican(dec) } as Bet;
  });

  return [...singles, ...parlays];
}

function parseCsvToBets(csvText: string): Bet[] {
  const parsed = Papa.parse<RawRow>(csvText, { header: true, skipEmptyLines: true });
  if (parsed.errors.length) throw new Error(parsed.errors[0].message);
  const rows = parsed.data as RawRow[];
  const headers = new Set(Object.keys(rows[0] || {}));
  const looksCanonical =
    headers.has("is_parlay") || headers.has("parlay_id") || headers.has("leg_market");
  return looksCanonical ? parseCanonicalCsv(rows) : parseLegacyCsv(rows);
}

function serializeBetsToCsv(bets: Bet[]): string {
  const flatRows: any[] = [];
  for (const b of bets) {
    if (b.type === "single") {
      flatRows.push({
        id: b.id,
        created_at: b.createdAt,
        book: b.book,
        season: b.season ?? "",
        week: b.week ?? "",
        sport: b.sport ?? "",
        type: b.type,
        category: b.category ?? "",
        game_id: b.gameId ?? "",
        home_team: b.homeTeam ?? "",
        away_team: b.awayTeam ?? "",
        player_name: b.playerName ?? "",
        team: b.team ?? "",
        opponent_team: b.opponentTeam ?? "",
        line_type: b.lineType ?? "",
        line_value: b.lineValue ?? "",
        line_side: b.lineSide ?? "",
        odds: b.odds,
        stake: b.stake,
        payout: b.payoutSettled ?? "",
        result: b.result,
        notes: b.notes ?? "",
        is_parlay: false,
        parlay_id: "",
        leg_index: "",
        leg_market: "",
        leg_selection: "",
        leg_team: "",
        leg_opponent: "",
        leg_player: "",
        leg_home_team: "",
        leg_away_team: "",
        leg_line_type: "",
        leg_line_value: "",
        leg_line_side: "",
        leg_category: "",
        leg_scope: "",
        leg_season: "",
        leg_odds: "",
        leg_result: "",
      });
    } else {
      const parlayId = b.id;
      if (!b.legs.length) {
        flatRows.push({
          id: b.id,
          created_at: b.createdAt,
          book: b.book,
          season: b.season ?? "",
          week: b.week ?? "",
          sport: b.sport ?? "",
          type: b.type,
          category: b.category ?? "",
          game_id: b.gameId ?? "",
          home_team: b.homeTeam ?? "",
          away_team: b.awayTeam ?? "",
          player_name: b.playerName ?? "",
          team: b.team ?? "",
          opponent_team: b.opponentTeam ?? "",
          line_type: b.lineType ?? "",
          line_value: b.lineValue ?? "",
          line_side: b.lineSide ?? "",
          odds: b.odds,
          stake: b.stake,
          payout: b.payoutSettled ?? "",
          result: b.result,
          notes: b.notes ?? "",
          is_parlay: true,
          parlay_id: parlayId,
          leg_index: "",
          leg_market: "",
          leg_selection: "",
          leg_team: "",
          leg_opponent: "",
          leg_player: "",
          leg_home_team: "",
          leg_away_team: "",
          leg_line_type: "",
          leg_line_value: "",
          leg_line_side: "",
          leg_category: "",
          leg_scope: "",
          leg_season: "",
          leg_odds: "",
          leg_result: "",
        });
      } else {
        b.legs.forEach((leg, idx) => {
          flatRows.push({
            id: b.id,
            created_at: b.createdAt,
            book: b.book,
            season: b.season ?? "",
            week: b.week ?? "",
            sport: b.sport ?? "",
            type: b.type,
            category: b.category ?? "",
            game_id: b.gameId ?? "",
            home_team: b.homeTeam ?? "",
            away_team: b.awayTeam ?? "",
            player_name: b.playerName ?? "",
            team: b.team ?? "",
            opponent_team: b.opponentTeam ?? "",
            line_type: b.lineType ?? "",
            line_value: b.lineValue ?? "",
            line_side: b.lineSide ?? "",
            odds: b.odds,
            stake: b.stake,
            payout: b.payoutSettled ?? "",
            result: b.result,
            notes: b.notes ?? "",
            is_parlay: true,
            parlay_id: parlayId,
            leg_index: idx,
            leg_market: leg.market,
            leg_selection: leg.selection,
            leg_team: leg.team ?? "",
            leg_opponent: leg.opponent ?? "",
            leg_player: leg.playerName ?? "",
            leg_home_team: leg.homeTeam ?? "",
            leg_away_team: leg.awayTeam ?? "",
            leg_line_type: leg.lineType ?? "",
            leg_line_value: leg.lineValue ?? "",
            leg_line_side: leg.lineSide ?? "",
            leg_category: leg.category ?? "",
            leg_scope: leg.scope ?? "",
            leg_season: leg.season ?? "",
            leg_odds: leg.odds,
            leg_result: leg.result,
          });
        });
      }
    }
  }
  return Papa.unparse(flatRows);
}

// ---------- Storage ----------
function loadBets(): Bet[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Bet[]) : [];
  } catch {
    return [];
  }
}
function saveBets(bets: Bet[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(bets));
}

// ---------- Small UI helpers ----------
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        padding: 12,
        border: "1px solid #e5e5e5",
        borderRadius: 12,
        minWidth: 140,
        boxShadow: "0 1px 2px rgba(0,0,0,0.03)",
      }}
    >
      <div style={{ fontSize: 12, color: "#666" }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600 }}>{value}</div>
    </div>
  );
}
const th: React.CSSProperties = {
  textAlign: "left",
  padding: 8,
  borderBottom: "1px solid #eee",
  fontWeight: 600,
};
const td: React.CSSProperties = {
  padding: 8,
  borderBottom: "1px solid #f0f0f0",
  verticalAlign: "top",
};

// ---------- Selection builders (user-facing strings) ----------
function buildGameSelection(args: {
  homeTeam: string;
  awayTeam: string;
  market: string;
  pickTeam?: "home" | "away";
  ouSide?: string;
  line?: number | null;
}) {
  const { homeTeam, awayTeam, market, pickTeam, ouSide, line } = args;
  if (market === "Moneyline") {
    const pick =
      pickTeam === "home" ? homeTeam : pickTeam === "away" ? awayTeam : "";
    return `${pick} ML`;
  }
  if (market.includes("Spread")) {
    if (!pickTeam || !Number.isFinite(line)) return "Spread";
    const pick = pickTeam === "home" ? homeTeam : awayTeam;
    return `${pick} ${line! >= 0 ? `+${line}` : line}`;
  }
  if (market.includes("Total")) {
    if (!Number.isFinite(line) || !ouSide) return "Total";
    return `${ouSide} ${line}`;
  }
  return market;
}

function buildPlayerSelection(args: {
  player: string;
  team?: string;
  opponent?: string;
  market: string;
  ouSide?: string;
  line?: number | null;
}) {
  const { player, team, opponent, market, ouSide, line } = args;
  const vs = opponent ? ` vs ${opponent}` : "";
  const t = team ? ` (${team})` : "";
  if (["Anytime TD"].includes(market)) {
    return `${player}${t}${vs} — ${market}`;
  }
  if (Number.isFinite(line) && ouSide) {
    return `${player}${t}${vs} — ${market} ${ouSide} ${line}`;
  }
  return `${player}${t}${vs} — ${market}`;
}

function buildSeasonSelection(args: {
  scope: SeasonScope;
  subject: string;
  market: string;
  seasonYear?: number | null;
  ouSide?: string;
  line?: number | null;
}) {
  const { scope, subject, market, seasonYear, ouSide, line } = args;
  const year = seasonYear ? ` ${seasonYear}` : "";
  if (market === "Season Wins" && Number.isFinite(line) && ouSide) {
    return `${subject} — Season Wins ${ouSide} ${line}${year}`;
  }
  return `${subject} — ${market}${year}`;
}

// ---------- Table Row ----------
function BetRow({
  bet,
  onEdit,
  onDelete,
  viewPublic,
}: {
  bet: Bet;
  onEdit: (b: Bet) => void;
  onDelete: (id: string) => void;
  viewPublic: boolean;
}) {
  const [open, setOpen] = useState(false);
  const dec = bet.type === "parlay" ? parlayDecimalOdds(bet.legs) : americanToDecimal(bet.odds);
  const gross = computeGrossReturn(bet.stake, dec);
  const net = computeNetProfit(bet.stake, dec);

  return (
    <>
      <tr>
        <td style={{ ...td, width: 150 }}>
          <div style={{ fontWeight: 600 }}>
            {bet.type === "parlay" ? "Parlay" : bet.category ? capitalize(bet.category) : bet.lineType || bet.type}
          </div>
          <div style={{ fontSize: 12, color: "#666" }}>{new Date(bet.createdAt).toLocaleDateString()}</div>
        </td>
        <td style={td}>
          {bet.type === "parlay" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {bet.legs.map((leg, idx) => (
                <div key={leg.id} style={{ fontSize: 14 }}>
                  <strong style={{ marginRight: 6 }}>Leg {idx + 1}:</strong>
                  {leg.selection}{" "}
                  <span style={{ color: "#666", fontSize: 12 }}>
                    ({leg.odds > 0 ? `+${leg.odds}` : leg.odds})
                  </span>
                  <span
                    style={{
                      marginLeft: 8,
                      fontSize: 12,
                      textTransform: "capitalize",
                      background: "#f5f5f5",
                      padding: "2px 6px",
                      borderRadius: 8,
                    }}
                  >
                    {leg.result}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 14 }}>
              <strong>{bet.playerName || bet.team || bet.homeTeam || "Selection"}</strong>
              {bet.lineValue != null && (
                <span style={{ color: "#666" }}>
                  {bet.lineSide ? ` ${bet.lineSide}` : ""} {bet.lineValue}
                </span>
              )}
              {bet.notes && <div style={{ fontSize: 12, color: "#666" }}>{bet.notes}</div>}
            </div>
          )}
        </td>
        <td style={{ ...td, whiteSpace: "nowrap" }}>
          <div>Stake: {formatCurrency(bet.stake)}</div>
          <div style={{ fontSize: 12, color: "#666" }}>
            Odds:{" "}
            {bet.type === "parlay"
              ? `${decimalToAmerican(dec) > 0 ? "+" : ""}${decimalToAmerican(dec)}`
              : `${bet.odds > 0 ? "+" : ""}${bet.odds}`}
          </div>
        </td>
        <td style={{ ...td, whiteSpace: "nowrap" }}>
          <div>Gross: {formatCurrency(gross)}</div>
          <div style={{ fontSize: 12, color: "#666" }}>Net: {formatCurrency(net)}</div>
        </td>
        <td style={{ ...td, whiteSpace: "nowrap", textTransform: "capitalize" }}>{bet.result}</td>
        <td style={{ ...td, textAlign: "right" }}>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            {!viewPublic && <button onClick={() => onEdit(bet)}>Edit</button>}
            <button onClick={() => setOpen((o) => !o)} aria-label="Toggle legs">
              {open ? "Hide" : "Show"}
            </button>
            {!viewPublic && <button onClick={() => onDelete(bet.id)}>Delete</button>}
          </div>
        </td>
      </tr>
      {open && bet.type === "parlay" && (
        <tr>
          <td style={td} colSpan={6}>
            <div style={{ padding: 8, border: "1px solid #eee", borderRadius: 8, background: "#fafafa" }}>
              <div style={{ fontSize: 12, color: "#666", marginBottom: 6 }}>Parlay Legs</div>
              <div style={{ display: "grid", gap: 6 }}>
                {bet.legs.map((leg, idx) => (
                  <div
                    key={leg.id}
                    style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 14 }}
                  >
                    <div style={{ flex: 1 }}>
                      <strong style={{ marginRight: 6 }}>{idx + 1}.</strong>
                      {leg.selection}{" "}
                      <span style={{ color: "#666", fontSize: 12 }}>{leg.market}</span>
                    </div>
                    <div style={{ width: 80, textAlign: "right" }}>{leg.odds > 0 ? "+" : ""}{leg.odds}</div>
                    <span
                      style={{
                        marginLeft: 8,
                        fontSize: 12,
                        textTransform: "capitalize",
                        background: "#f0f0f0",
                        padding: "2px 6px",
                        borderRadius: 8,
                      }}
                    >
                      {leg.result}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

// ---------- Add/Edit Dialog ----------
type SingleCategoryState =
  | { cat: "game"; sport: string; homeTeam: string; awayTeam: string; market: string; pickTeam: "home" | "away" | ""; ouSide: typeof OULabels[number] | ""; line: string; odds: string; stake: string }
  | { cat: "player"; sport: string; player: string; team: string; opponent: string; market: string; ouSide: typeof OULabels[number] | ""; line: string; odds: string; stake: string }
  | { cat: "season"; sport: string; scope: SeasonScope; subject: string; market: string; seasonYear: string; ouSide: typeof OULabels[number] | ""; line: string; odds: string; stake: string }
  | { cat: "other"; sport: string; selection: string; market: string; line: string; odds: string; stake: string };

type LegCategoryState =
  | { cat: "game"; sport: string; homeTeam: string; awayTeam: string; market: string; pickTeam: "home" | "away" | ""; ouSide: typeof OULabels[number] | ""; line: string; odds: string; result: BetResult }
  | { cat: "player"; sport: string; player: string; team: string; opponent: string; market: string; ouSide: typeof OULabels[number] | ""; line: string; odds: string; result: BetResult }
  | { cat: "season"; sport: string; scope: SeasonScope; subject: string; market: string; seasonYear: string; ouSide: typeof OULabels[number] | ""; line: string; odds: string; result: BetResult }
  | { cat: "other"; sport: string; selection: string; market: string; line: string; odds: string; result: BetResult };

function AddEditBetDialog({
  open,
  setOpen,
  initial,
  onSubmit,
}: {
  open: boolean;
  setOpen: (v: boolean) => void;
  initial?: Bet | null;
  onSubmit: (bet: Bet) => void;
}) {
  const [type, setType] = useState<"single" | "parlay">(initial?.type || "single");
  const [sport, setSport] = useState<string>(initial?.sport || "NFL");
  const [book, setBook] = useState<string>(initial?.book || "DraftKings");
  const [result, setResult] = useState<BetResult>(initial?.result || "pending");
  const [notes, setNotes] = useState<string>(initial?.notes ?? "");
  const [stake, setStake] = useState<string>((initial?.stake ?? 0).toString());
  const [odds, setOdds] = useState<string>((initial?.odds ?? 0).toString());

  // Single category state
  const [singleCat, setSingleCat] = useState<BetCategory>(initial?.category || "game");
  const [singleState, setSingleState] = useState<SingleCategoryState>(() => ({
    cat: "game",
    sport: sport,
    homeTeam: initial?.homeTeam || "",
    awayTeam: initial?.awayTeam || "",
    market: "Moneyline",
    pickTeam: "home",
    ouSide: "",
    line: "",
    odds: (initial?.odds ?? 0).toString(),
    stake: (initial?.stake ?? 0).toString(),
  }));

  // Parlay legs
  const [legs, setLegs] = useState<LegCategoryState[]>(
    initial?.type === "parlay" && initial.legs.length
      ? initial.legs.map<LegCategoryState>((l) => ({
          cat: (l.category || "other") as any,
          // Default mapping; not all fields exist in legacy bets
          sport: l.sport || sport,
          homeTeam: l.homeTeam || "",
          awayTeam: l.awayTeam || "",
          player: l.playerName || "",
          team: l.team || "",
          opponent: l.opponent || "",
          market: l.market || "",
          pickTeam: "home",
          ouSide: (l.lineSide as any) || "",
          line: l.lineValue != null ? String(l.lineValue) : "",
          odds: String(l.odds || 0),
          result: l.result || "pending",
          selection: l.selection || "",
          subject: l.team || l.playerName || "",
          scope: (l.scope as any) || "team",
          seasonYear: l.season != null ? String(l.season) : "",
        })) as any
      : []
  );

  useEffect(() => {
    if (open && initial) {
      setType(initial.type);
      setSport(initial.sport || "NFL");
      setBook(initial.book || "DraftKings");
      setResult(initial.result || "pending");
      setNotes(initial.notes || "");
      setStake(String(initial.stake ?? 0));
      setOdds(String(initial.odds ?? 0));
      setSingleCat(initial.category || "game");
    }
  }, [open, initial]);

  // ---- Helpers to update leg state ----
  const addLeg = () =>
    setLegs((l) => [
      ...l,
      {
        cat: "player",
        sport,
        player: "",
        team: "",
        opponent: "",
        market: "Receiving Yds",
        ouSide: "",
        line: "",
        odds: "0",
        result: "pending",
      } as LegCategoryState,
    ]);
  const updateLeg = (idx: number, patch: Partial<LegCategoryState>) =>
    setLegs((arr) => arr.map((x, i) => (i === idx ? { ...x, ...patch } as any : x)));
  const removeLeg = (idx: number) => setLegs((arr) => arr.filter((_, i) => i !== idx));

  // ---- Build final Bet on Save ----
  const handleSubmit = () => {
    let bet: Bet;
    const base: Partial<Bet> = {
      id: initial?.id || uuidv4(),
      createdAt: initial?.createdAt || new Date().toISOString(),
      book,
      sport,
      result,
      notes,
    };

    if (type === "single") {
      // Assemble from single category state
      const s = singleState as any;
      const stakeNum = Number(stake || s.stake || 0) || 0;
      const oddsNum = Number(odds || s.odds || 0) || 0;

      if (singleCat === "game") {
        const homeTeam = s.homeTeam?.trim() || "";
        const awayTeam = s.awayTeam?.trim() || "";
        const market = s.market as string;
        const selection = buildGameSelection({
          homeTeam,
          awayTeam,
          market,
          pickTeam: s.pickTeam || "",
          ouSide: s.ouSide || "",
          line: s.line ? Number(s.line) : null,
        });

        bet = {
          ...(base as Bet),
          type: "single",
          category: "game",
          homeTeam,
          awayTeam,
          lineType: market.toLowerCase().replace(/\s+/g, "_"),
          lineValue:
            market.includes("Spread") || market.includes("Total")
              ? s.line
                ? Number(s.line)
                : null
              : null,
          lineSide: market.includes("Total") ? s.ouSide || null : null,
          team:
            market === "Moneyline"
              ? s.pickTeam === "home"
                ? homeTeam
                : s.pickTeam === "away"
                ? awayTeam
                : null
              : null,
          odds: oddsNum,
          stake: stakeNum,
          result,
          legs: [],
          notes,
        };
      } else if (singleCat === "player") {
        const selection = buildPlayerSelection({
          player: s.player || "",
          team: s.team || "",
          opponent: s.opponent || "",
          market: s.market || "",
          ouSide: s.ouSide || "",
          line: s.line ? Number(s.line) : null,
        });

        bet = {
          ...(base as Bet),
          type: "single",
          category: "player",
          playerName: s.player || "",
          team: s.team || "" || null,
          opponentTeam: s.opponent || "" || null,
          lineType: s.market.toLowerCase().replace(/\s+/g, "_"),
          lineValue: s.line ? Number(s.line) : null,
          lineSide: s.ouSide || null,
          odds: oddsNum,
          stake: stakeNum,
          result,
          legs: [],
          notes,
        };
      } else if (singleCat === "season") {
        const selection = buildSeasonSelection({
          scope: s.scope || "team",
          subject: s.subject || "",
          market: s.market || "",
          seasonYear: s.seasonYear ? Number(s.seasonYear) : null,
          ouSide: s.ouSide || "",
          line: s.line ? Number(s.line) : null,
        });

        bet = {
          ...(base as Bet),
          type: "single",
          category: "season",
          season: s.seasonYear ? Number(s.seasonYear) : null,
          team: s.scope === "team" ? s.subject || "" : null,
          playerName: s.scope === "player" ? s.subject || "" : null,
          lineType: s.market.toLowerCase().replace(/\s+/g, "_"),
          lineValue: s.market === "Season Wins" && s.line ? Number(s.line) : null,
          lineSide: s.market === "Season Wins" ? s.ouSide || null : null,
          odds: oddsNum,
          stake: stakeNum,
          result,
          legs: [],
          notes,
        };
      } else {
        // other
        bet = {
          ...(base as Bet),
          type: "single",
          category: "other",
          playerName: null,
          team: null,
          lineType: (s.market || "other").toLowerCase().replace(/\s+/g, "_"),
          lineValue: s.line ? Number(s.line) : null,
          lineSide: null,
          odds: oddsNum,
          stake: stakeNum,
          result,
          legs: [],
          notes,
        };
      }
    } else {
      // Parlay: map each leg state to BetLeg
      const parlayLegs: BetLeg[] = legs.map((l) => {
        if (l.cat === "game") {
          const sel = buildGameSelection({
            homeTeam: (l as any).homeTeam || "",
            awayTeam: (l as any).awayTeam || "",
            market: l.market,
            pickTeam: (l as any).pickTeam || "",
            ouSide: (l as any).ouSide || "",
            line: l.line ? Number(l.line) : null,
          });
          return {
            id: uuidv4(),
            category: "game",
            sport,
            homeTeam: (l as any).homeTeam || "",
            awayTeam: (l as any).awayTeam || "",
            market: l.market,
            selection: sel,
            team:
              l.market === "Moneyline"
                ? (l as any).pickTeam === "home"
                  ? (l as any).homeTeam || ""
                  : (l as any).awayTeam || ""
                : null,
            lineType: l.market.toLowerCase().replace(/\s+/g, "_"),
            lineValue:
              l.market.includes("Spread") || l.market.includes("Total")
                ? l.line
                  ? Number(l.line)
                  : null
                : null,
            lineSide: l.market.includes("Total") ? (l as any).ouSide || null : null,
            odds: Number(l.odds || 0),
            result: l.result,
          };
        }
        if (l.cat === "player") {
          const sel = buildPlayerSelection({
            player: (l as any).player || "",
            team: (l as any).team || "",
            opponent: (l as any).opponent || "",
            market: l.market,
            ouSide: (l as any).ouSide || "",
            line: l.line ? Number(l.line) : null,
          });
          return {
            id: uuidv4(),
            category: "player",
            sport,
            playerName: (l as any).player || "",
            team: (l as any).team || "" || null,
            opponent: (l as any).opponent || "" || null,
            market: l.market,
            selection: sel,
            lineType: l.market.toLowerCase().replace(/\s+/g, "_"),
            lineValue: l.line ? Number(l.line) : null,
            lineSide: (l as any).ouSide || null,
            odds: Number(l.odds || 0),
            result: l.result,
          };
        }
        if (l.cat === "season") {
          const sel = buildSeasonSelection({
            scope: (l as any).scope || "team",
            subject: (l as any).subject || "",
            market: l.market,
            seasonYear: (l as any).seasonYear ? Number((l as any).seasonYear) : null,
            ouSide: (l as any).ouSide || "",
            line: l.line ? Number(l.line) : null,
          });
          return {
            id: uuidv4(),
            category: "season",
            sport,
            scope: (l as any).scope || "team",
            season: (l as any).seasonYear ? Number((l as any).seasonYear) : null,
            team: (l as any).scope === "team" ? (l as any).subject || "" : null,
            playerName: (l as any).scope === "player" ? (l as any).subject || "" : null,
            market: l.market,
            selection: sel,
            lineType: l.market.toLowerCase().replace(/\s+/g, "_"),
            lineValue: l.market === "Season Wins" && l.line ? Number(l.line) : null,
            lineSide: l.market === "Season Wins" ? (l as any).ouSide || null : null,
            odds: Number(l.odds || 0),
            result: l.result,
          };
        }
        // other
        return {
          id: uuidv4(),
          category: "other",
          sport,
          market: l.market || "Other",
          selection: (l as any).selection || l.market || "Other",
          lineType: (l.market || "other").toLowerCase().replace(/\s+/g, "_"),
          lineValue: l.line ? Number(l.line) : null,
          odds: Number(l.odds || 0),
          result: l.result,
        };
      });

      const parlayDec = parlayDecimalOdds(parlayLegs);
      const stakeNum = Number(stake || 0) || 0;

      bet = {
        ...(base as Bet),
        type: "parlay",
        category: undefined,
        odds: decimalToAmerican(parlayDec),
        stake: stakeNum,
        result,
        legs: parlayLegs,
        notes,
      } as Bet;
    }

    // For singles, ensure fields commonly shown in table are filled
    if (bet.type === "single" && bet.category === "player") {
      // fallback playerName ensures table label
      if (!bet.playerName) bet.playerName = "(player)";
    }
    if (bet.type === "single" && bet.category === "game") {
      if (!bet.team && bet.homeTeam) {
        bet.team = null; // leave subject to home/away in UI; selection is implied
      }
    }

    onSubmit(bet);
  };

  if (!open) return null;
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.35)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 9999,
      }}
    >
      <div
        style={{
          background: "#fff",
          width: 840,
          maxWidth: "96%",
          borderRadius: 12,
          padding: 16,
          boxShadow: "0 10px 30px rgba(0,0,0,0.2)",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>{initial ? "Edit Bet" : "Add Bet"}</h3>
          <button onClick={() => setOpen(false)}>×</button>
        </div>

        {/* Header controls */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginBottom: 12 }}>
          <label>Type
            <select value={type} onChange={(e) => setType(e.target.value as any)} style={{ display: "block", width: "100%" }}>
              <option value="single">Single</option>
              <option value="parlay">Parlay</option>
            </select>
          </label>
          <label>Sport
            <select value={sport} onChange={(e) => setSport(e.target.value)} style={{ display: "block", width: "100%" }}>
              <option>NFL</option>
              <option>NBA</option>
              <option>NHL</option>
              <option>MLB</option>
              <option>NCAAF</option>
              <option>NCAAB</option>
              <option>Other</option>
            </select>
          </label>
          <label>Book
            <input value={book} onChange={(e) => setBook(e.target.value)} style={{ width: "100%" }} />
          </label>
        </div>

        {/* Body */}
        {type === "single" ? (
          <div style={{ display: "grid", gap: 12 }}>
            {/* Category picker */}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {(["game", "player", "season", "other"] as BetCategory[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => {
                    setSingleCat(c);
                    // Reset singleState to that shape with sensible defaults
                    if (c === "game")
                      setSingleState({
                        cat: "game",
                        sport,
                        homeTeam: "",
                        awayTeam: "",
                        market: "Moneyline",
                        pickTeam: "home",
                        ouSide: "",
                        line: "",
                        odds,
                        stake,
                      });
                    if (c === "player")
                      setSingleState({
                        cat: "player",
                        sport,
                        player: "",
                        team: "",
                        opponent: "",
                        market: "Receiving Yds",
                        ouSide: "",
                        line: "",
                        odds,
                        stake,
                      });
                    if (c === "season")
                      setSingleState({
                        cat: "season",
                        sport,
                        scope: "team",
                        subject: "",
                        market: "Season Wins",
                        seasonYear: new Date().getFullYear().toString(),
                        ouSide: "",
                        line: "",
                        odds,
                        stake,
                      });
                    if (c === "other")
                      setSingleState({
                        cat: "other",
                        sport,
                        selection: "",
                        market: "",
                        line: "",
                        odds,
                        stake,
                      });
                  }}
                  style={{
                    padding: "6px 10px",
                    border: "1px solid #ddd",
                    borderRadius: 8,
                    background: singleCat === c ? "#222" : "#fff",
                    color: singleCat === c ? "#fff" : "#222",
                  }}
                >
                  {capitalize(c)}
                </button>
              ))}
            </div>

            {/* Category-specific form */}
            {singleCat === "game" && (
              <GameForm state={singleState as any} onChange={setSingleState as any} />
            )}
            {singleCat === "player" && (
              <PlayerForm state={singleState as any} onChange={setSingleState as any} />
            )}
            {singleCat === "season" && (
              <SeasonForm state={singleState as any} onChange={setSingleState as any} />
            )}
            {singleCat === "other" && (
              <OtherForm state={singleState as any} onChange={setSingleState as any} />
            )}

            {/* Common fields */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
              <label>Odds (American)
                <input value={odds} onChange={(e) => setOdds(e.target.value)} />
              </label>
              <label>Stake
                <input value={stake} onChange={(e) => setStake(e.target.value)} />
              </label>
              <label>Result
                <select value={result} onChange={(e) => setResult(e.target.value as BetResult)}>
                  <option value="pending">Pending</option>
                  <option value="win">Win</option>
                  <option value="loss">Loss</option>
                  <option value="push">Push</option>
                  <option value="void">Void</option>
                </select>
              </label>
            </div>

            <label>Notes
              <input value={notes} onChange={(e) => setNotes(e.target.value)} style={{ width: "100%" }} />
            </label>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ fontWeight: 600 }}>Parlay Legs</div>
              <button onClick={addLeg}>Add leg</button>
            </div>

            {legs.map((leg, idx) => (
              <div key={idx} style={{ border: "1px solid #eee", borderRadius: 8, padding: 12 }}>
                {/* Leg category picker */}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                  {(["game", "player", "season", "other"] as BetCategory[]).map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
                        // switch template
                        if (c === "game")
                          updateLeg(idx, {
                            cat: "game",
                            sport,
                            homeTeam: "",
                            awayTeam: "",
                            market: "Moneyline",
                            pickTeam: "home",
                            ouSide: "",
                            line: "",
                          } as any);
                        if (c === "player")
                          updateLeg(idx, {
                            cat: "player",
                            sport,
                            player: "",
                            team: "",
                            opponent: "",
                            market: "Receiving Yds",
                            ouSide: "",
                            line: "",
                          } as any);
                        if (c === "season")
                          updateLeg(idx, {
                            cat: "season",
                            sport,
                            scope: "team",
                            subject: "",
                            market: "Season Wins",
                            seasonYear: new Date().getFullYear().toString(),
                            ouSide: "",
                            line: "",
                          } as any);
                        if (c === "other")
                          updateLeg(idx, {
                            cat: "other",
                            sport,
                            selection: "",
                            market: "",
                            line: "",
                          } as any);
                      }}
                      style={{
                        padding: "4px 8px",
                        border: "1px solid #ddd",
                        borderRadius: 8,
                        background: leg.cat === c ? "#222" : "#fff",
                        color: leg.cat === c ? "#fff" : "#222",
                      }}
                    >
                      {capitalize(c)}
                    </button>
                  ))}
                </div>

                {/* Leg form */}
                {leg.cat === "game" && (
                  <GameLegForm state={leg as any} onChange={(p) => updateLeg(idx, p as any)} />
                )}
                {leg.cat === "player" && (
                  <PlayerLegForm state={leg as any} onChange={(p) => updateLeg(idx, p as any)} />
                )}
                {leg.cat === "season" && (
                  <SeasonLegForm state={leg as any} onChange={(p) => updateLeg(idx, p as any)} />
                )}
                {leg.cat === "other" && (
                  <OtherLegForm state={leg as any} onChange={(p) => updateLeg(idx, p as any)} />
                )}

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginTop: 8 }}>
                  <label>Odds (American)
                    <input value={leg.odds} onChange={(e) => updateLeg(idx, { odds: e.target.value } as any)} />
                  </label>
                  <label>Result
                    <select
                      value={leg.result}
                      onChange={(e) => updateLeg(idx, { result: e.target.value as BetResult })}
                    >
                      <option value="pending">Pending</option>
                      <option value="win">Win</option>
                      <option value="loss">Loss</option>
                      <option value="push">Push</option>
                      <option value="void">Void</option>
                    </select>
                  </label>
                  <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "end" }}>
                    <button onClick={() => removeLeg(idx)}>Remove</button>
                  </div>
                </div>
              </div>
            ))}

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
              <label>Stake
                <input value={stake} onChange={(e) => setStake(e.target.value)} />
              </label>
              <label>Result
                <select value={result} onChange={(e) => setResult(e.target.value as BetResult)}>
                  <option value="pending">Pending</option>
                  <option value="win">Win</option>
                  <option value="loss">Loss</option>
                  <option value="push">Push</option>
                  <option value="void">Void</option>
                </select>
              </label>
              <label>Notes
                <input value={notes} onChange={(e) => setNotes(e.target.value)} />
              </label>
            </div>
          </div>
        )}

        {/* Footer */}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button onClick={() => setOpen(false)}>Cancel</button>
          <button onClick={handleSubmit}>Save</button>
        </div>
      </div>
    </div>
  );
}

// ---------- Category Forms (Single) ----------
function GameForm({
  state,
  onChange,
}: {
  state: Extract<SingleCategoryState, { cat: "game" }>;
  onChange: (s: SingleCategoryState) => void;
}) {
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
        <label>Home Team
          <input value={state.homeTeam} onChange={(e) => onChange({ ...state, homeTeam: e.target.value })} />
        </label>
        <label>Away Team
          <input value={state.awayTeam} onChange={(e) => onChange({ ...state, awayTeam: e.target.value })} />
        </label>
        <label>Market
          <select value={state.market} onChange={(e) => onChange({ ...state, market: e.target.value })}>
            {GAME_MARKETS.map((m) => <option key={m}>{m}</option>)}
          </select>
        </label>
      </div>

      {state.market === "Moneyline" && (
        <div style={{ display: "flex", gap: 12 }}>
          <label>Pick
            <select value={state.pickTeam} onChange={(e) => onChange({ ...state, pickTeam: e.target.value as any })}>
              <option value="home">Home</option>
              <option value="away">Away</option>
            </select>
          </label>
        </div>
      )}

      {(state.market.includes("Spread")) && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <label>Pick Team
            <select value={state.pickTeam} onChange={(e) => onChange({ ...state, pickTeam: e.target.value as any })}>
              <option value="home">Home</option>
              <option value="away">Away</option>
            </select>
          </label>
          <label>Line
            <input type="number" step="0.5" value={state.line} onChange={(e) => onChange({ ...state, line: e.target.value })} />
          </label>
        </div>
      )}

      {(state.market.includes("Total")) && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <label>Side
            <select value={state.ouSide} onChange={(e) => onChange({ ...state, ouSide: e.target.value as any })}>
              {OULabels.map((o) => <option key={o}>{o}</option>)}
              <option value=""></option>
            </select>
          </label>
          <label>Total
            <input type="number" step="0.5" value={state.line} onChange={(e) => onChange({ ...state, line: e.target.value })} />
          </label>
        </div>
      )}
    </div>
  );
}

function PlayerForm({
  state,
  onChange,
}: {
  state: Extract<SingleCategoryState, { cat: "player" }>;
  onChange: (s: SingleCategoryState) => void;
}) {
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr", gap: 12 }}>
        <label>Player
          <input value={state.player} onChange={(e) => onChange({ ...state, player: e.target.value })} />
        </label>
        <label>Team
          <input value={state.team} onChange={(e) => onChange({ ...state, team: e.target.value })} />
        </label>
        <label>Opponent
          <input value={state.opponent} onChange={(e) => onChange({ ...state, opponent: e.target.value })} />
        </label>
        <label>Market
          <select value={state.market} onChange={(e) => onChange({ ...state, market: e.target.value })}>
            {PLAYER_MARKETS.map((m) => <option key={m}>{m}</option>)}
          </select>
        </label>
      </div>

      {state.market !== "Anytime TD" && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <label>Side
            <select value={state.ouSide} onChange={(e) => onChange({ ...state, ouSide: e.target.value as any })}>
              {OULabels.map((o) => <option key={o}>{o}</option>)}
              <option value=""></option>
            </select>
          </label>
          <label>Line
            <input type="number" step="0.5" value={state.line} onChange={(e) => onChange({ ...state, line: e.target.value })} />
          </label>
        </div>
      )}
    </div>
  );
}

function SeasonForm({
  state,
  onChange,
}: {
  state: Extract<SingleCategoryState, { cat: "season" }>;
  onChange: (s: SingleCategoryState) => void;
}) {
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr 2fr 1fr", gap: 12 }}>
        <label>Scope
          <select value={state.scope} onChange={(e) => onChange({ ...state, scope: e.target.value as SeasonScope })}>
            <option value="team">Team</option>
            <option value="player">Player</option>
          </select>
        </label>
        <label>{state.scope === "team" ? "Team" : "Player"}
          <input value={state.subject} onChange={(e) => onChange({ ...state, subject: e.target.value })} />
        </label>
        <label>Market
          <select value={state.market} onChange={(e) => onChange({ ...state, market: e.target.value })}>
            {SEASON_MARKETS.map((m) => <option key={m}>{m}</option>)}
          </select>
        </label>
        <label>Season Year
          <input type="number" value={state.seasonYear} onChange={(e) => onChange({ ...state, seasonYear: e.target.value })} />
        </label>
      </div>

      {state.market === "Season Wins" && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <label>Side
            <select value={state.ouSide} onChange={(e) => onChange({ ...state, ouSide: e.target.value as any })}>
              {OULabels.map((o) => <option key={o}>{o}</option>)}
              <option value=""></option>
            </select>
          </label>
          <label>Wins Total
            <input type="number" step="0.5" value={state.line} onChange={(e) => onChange({ ...state, line: e.target.value })} />
          </label>
        </div>
      )}
    </div>
  );
}

function OtherForm({
  state,
  onChange,
}: {
  state: Extract<SingleCategoryState, { cat: "other" }>;
  onChange: (s: SingleCategoryState) => void;
}) {
  return (
    <div style={{ display: "grid", gap: 12, gridTemplateColumns: "2fr 1fr 1fr" }}>
      <label>Selection
        <input value={state.selection} onChange={(e) => onChange({ ...state, selection: e.target.value })} />
      </label>
      <label>Market
        <input value={state.market} onChange={(e) => onChange({ ...state, market: e.target.value })} />
      </label>
      <label>Line
        <input type="number" step="0.5" value={state.line} onChange={(e) => onChange({ ...state, line: e.target.value })} />
      </label>
    </div>
  );
}

// ---------- Category Forms (Legs) ----------
function GameLegForm({
  state,
  onChange,
}: {
  state: Extract<LegCategoryState, { cat: "game" }>;
  onChange: (p: Partial<LegCategoryState>) => void;
}) {
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
        <label>Home Team
          <input value={state.homeTeam} onChange={(e) => onChange({ homeTeam: e.target.value } as any)} />
        </label>
        <label>Away Team
          <input value={state.awayTeam} onChange={(e) => onChange({ awayTeam: e.target.value } as any)} />
        </label>
        <label>Market
          <select value={state.market} onChange={(e) => onChange({ market: e.target.value } as any)}>
            {GAME_MARKETS.map((m) => <option key={m}>{m}</option>)}
          </select>
        </label>
      </div>

      {state.market === "Moneyline" && (
        <label>Pick
          <select value={state.pickTeam} onChange={(e) => onChange({ pickTeam: e.target.value as any } as any)}>
            <option value="home">Home</option>
            <option value="away">Away</option>
          </select>
        </label>
      )}

      {(state.market.includes("Spread")) && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <label>Pick Team
            <select value={state.pickTeam} onChange={(e) => onChange({ pickTeam: e.target.value as any } as any)}>
              <option value="home">Home</option>
              <option value="away">Away</option>
            </select>
          </label>
          <label>Line
            <input type="number" step="0.5" value={state.line} onChange={(e) => onChange({ line: e.target.value } as any)} />
          </label>
        </div>
      )}

      {(state.market.includes("Total")) && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <label>Side
            <select value={state.ouSide} onChange={(e) => onChange({ ouSide: e.target.value as any } as any)}>
              {OULabels.map((o) => <option key={o}>{o}</option>)}
              <option value=""></option>
            </select>
          </label>
          <label>Total
            <input type="number" step="0.5" value={state.line} onChange={(e) => onChange({ line: e.target.value } as any)} />
          </label>
        </div>
      )}
    </div>
  );
}

function PlayerLegForm({
  state,
  onChange,
}: {
  state: Extract<LegCategoryState, { cat: "player" }>;
  onChange: (p: Partial<LegCategoryState>) => void;
}) {
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr", gap: 8 }}>
        <label>Player
          <input value={state.player} onChange={(e) => onChange({ player: e.target.value } as any)} />
        </label>
        <label>Team
          <input value={state.team} onChange={(e) => onChange({ team: e.target.value } as any)} />
        </label>
        <label>Opponent
          <input value={state.opponent} onChange={(e) => onChange({ opponent: e.target.value } as any)} />
        </label>
        <label>Market
          <select value={state.market} onChange={(e) => onChange({ market: e.target.value } as any)}>
            {PLAYER_MARKETS.map((m) => <option key={m}>{m}</option>)}
          </select>
        </label>
      </div>

      {state.market !== "Anytime TD" && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <label>Side
            <select value={state.ouSide} onChange={(e) => onChange({ ouSide: e.target.value as any } as any)}>
              {OULabels.map((o) => <option key={o}>{o}</option>)}
              <option value=""></option>
            </select>
          </label>
          <label>Line
            <input type="number" step="0.5" value={state.line} onChange={(e) => onChange({ line: e.target.value } as any)} />
          </label>
        </div>
      )}
    </div>
  );
}

function SeasonLegForm({
  state,
  onChange,
}: {
  state: Extract<LegCategoryState, { cat: "season" }>;
  onChange: (p: Partial<LegCategoryState>) => void;
}) {
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr 2fr 1fr", gap: 8 }}>
        <label>Scope
          <select value={state.scope} onChange={(e) => onChange({ scope: e.target.value as any } as any)}>
            <option value="team">Team</option>
            <option value="player">Player</option>
          </select>
        </label>
        <label>{state.scope === "team" ? "Team" : "Player"}
          <input value={(state as any).subject || ""} onChange={(e) => onChange({ subject: e.target.value } as any)} />
        </label>
        <label>Market
          <select value={state.market} onChange={(e) => onChange({ market: e.target.value } as any)}>
            {SEASON_MARKETS.map((m) => <option key={m}>{m}</option>)}
          </select>
        </label>
        <label>Season Year
          <input type="number" value={(state as any).seasonYear || ""} onChange={(e) => onChange({ seasonYear: e.target.value } as any)} />
        </label>
      </div>

      {state.market === "Season Wins" && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <label>Side
            <select value={state.ouSide} onChange={(e) => onChange({ ouSide: e.target.value as any } as any)}>
              {OULabels.map((o) => <option key={o}>{o}</option>)}
              <option value=""></option>
            </select>
          </label>
          <label>Wins Total
            <input type="number" step="0.5" value={state.line} onChange={(e) => onChange({ line: e.target.value } as any)} />
          </label>
        </div>
      )}
    </div>
  );
}

function OtherLegForm({
  state,
  onChange,
}: {
  state: Extract<LegCategoryState, { cat: "other" }>;
  onChange: (p: Partial<LegCategoryState>) => void;
}) {
  return (
    <div style={{ display: "grid", gap: 8, gridTemplateColumns: "2fr 1fr 1fr" }}>
      <label>Selection
        <input value={(state as any).selection || ""} onChange={(e) => onChange({ selection: e.target.value } as any)} />
      </label>
      <label>Market
        <input value={state.market} onChange={(e) => onChange({ market: e.target.value } as any)} />
      </label>
      <label>Line
        <input type="number" step="0.5" value={state.line} onChange={(e) => onChange({ line: e.target.value } as any)} />
      </label>
    </div>
  );
}

// ---------- App ----------
const App: React.FC = () => {
  const [bets, setBets] = useState<Bet[]>(loadBets());
  const [editing, setEditing] = useState<Bet | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [status, setStatus] = useState("all");
  const urlParams = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  const [viewPublic, setViewPublic] = useState(urlParams.get("view") === "public");

  useEffect(() => { saveBets(bets); }, [bets]);

  // Expanded stats
  const { staked, profit, pendingExposure, pendingGross, pendingNet, roi, wins, losses, pushes } =
    useMemo(() => {
      let staked = 0,
        profit = 0,
        pendingExposure = 0,
        pendingGross = 0,
        pendingNet = 0,
        wins = 0,
        losses = 0,
        pushes = 0;

      for (const b of bets) {
        staked += b.stake;
        const dec = b.type === "parlay" ? parlayDecimalOdds(b.legs) : americanToDecimal(b.odds);

        if (b.result === "pending") {
          pendingExposure += b.stake;
          pendingGross += computeGrossReturn(b.stake, dec);
          pendingNet += computeNetProfit(b.stake, dec);
        } else if (b.result === "win") {
          profit += computeNetProfit(b.stake, dec);
          wins += 1;
        } else if (b.result === "loss") {
          profit -= b.stake;
          losses += 1;
        } else if (b.result === "push" || b.result === "void") {
          pushes += 1;
        }
      }

      const roi = staked ? profit / staked : 0;
      return { staked, profit, pendingExposure, pendingGross, pendingNet, roi, wins, losses, pushes };
    }, [bets]);

  // Search + status filter
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return bets.filter((b) => {
      const matchQ =
        !q ||
        [b.playerName, b.team, b.homeTeam, b.awayTeam, b.opponentTeam, b.notes, ...b.legs.map((l) => l.selection + " " + l.market)]
          .filter(Boolean)
          .some((s) => String(s).toLowerCase().includes(q));
      const matchStatus = status === "all" ? true : b.result === status;
      return matchQ && matchStatus;
    });
  }, [bets, filter, status]);

  // Handlers
  function onImportText(text: string) {
    try {
      const imported = parseCsvToBets(text);
      setBets((prev) => dedupeBets([...prev, ...imported]));
      alert(`Imported ${imported.length} bets`);
    } catch (e: any) {
      alert("Import failed: " + e.message);
    }
  }
  function onExportCsv() {
    const csv = serializeBetsToCsv(bets);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "bet-tracker-export.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function onAdd() {
    setEditing(null);
    setDialogOpen(true);
  }
  function onEdit(b: Bet) {
    setEditing(b);
    setDialogOpen(true);
  }
  function onDelete(id: string) {
    if (confirm("Delete this bet?")) setBets((prev) => prev.filter((b) => b.id !== id));
  }
  function onSubmit(bet: Bet) {
    setBets((prev) => dedupeBets([bet, ...prev.filter((b) => b.id !== bet.id)]));
    setDialogOpen(false);
  }

  return (
    <div style={{ maxWidth: 1100, margin: "0 auto", padding: 16 }}>
      <div style={{ marginBottom: 12 }}>
        <h1 style={{ margin: 0 }}>
          Bet Tracker <span style={{ color: "#888", fontWeight: 400 }}>(Parlay-first)</span>
        </h1>
        <div style={{ color: "#666", fontSize: 13 }}>
          Import CSV, edit parlays, and embed with <code>?view=public</code>.
        </div>
      </div>

      {!viewPublic && (
        <div style={{ border: "1px solid #eee", borderRadius: 12, padding: 12, marginBottom: 12 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <input
                type="file"
                accept=".csv"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const text = await f.text();
                  onImportText(text);
                }}
              />
              <button onClick={onExportCsv}>Export CSV</button>
              <button onClick={onAdd}>Add Bet</button>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input placeholder="Search" value={filter} onChange={(e) => setFilter(e.target.value)} />
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="all">All</option>
                <option value="pending">Pending</option>
                <option value="win">Win</option>
                <option value="loss">Loss</option>
                <option value="push">Push</option>
                <option value="void">Void</option>
              </select>
              <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" checked={viewPublic} onChange={(e) => setViewPublic(e.target.checked)} /> Embed mode
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Summary tiles */}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 8 }}>
        <Stat label="Total Staked" value={formatCurrency(Math.max(0, round2(staked)))} />
        <Stat label="Profit / Loss" value={formatCurrency(round2(profit))} />
        <Stat label="ROI" value={`${(roi * 100).toFixed(1)}%`} />
        <Stat label="Pending Stake" value={formatCurrency(round2(pendingExposure))} />
        <Stat label="Potential Payout" value={formatCurrency(round2(pendingGross))} />
        <Stat label="Net Upside" value={formatCurrency(round2(pendingNet))} />
        <Stat label="W-L-P" value={`${wins}-${losses}-${pushes}`} />
      </div>
      <div style={{ fontSize: 12, color: "#666", marginBottom: 12 }}>
        <strong>Pending Stake</strong> = sum of stakes on pending bets.{" "}
        <strong>Potential Payout</strong> = sum of gross returns if they all win.{" "}
        <strong>Net Upside</strong> = sum of profit (gross − stake) if they all win.
      </div>

      {/* Table */}
      <div style={{ border: "1px solid #eee", borderRadius: 12, overflow: "hidden" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead style={{ background: "#fafafa" }}>
            <tr>
              <th style={th}>Type</th>
              <th style={th}>Selection(s)</th>
              <th style={th}>Stake / Odds</th>
              <th style={th}>Returns</th>
              <th style={th}>Status</th>
              <th style={{ ...th, textAlign: "right" }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((bet) => (
              <BetRow key={bet.id} bet={bet} onEdit={onEdit} onDelete={onDelete} viewPublic={viewPublic} />
            ))}
          </tbody>
        </table>
        <div style={{ padding: 8, fontSize: 12, color: "#666" }}>{filtered.length} bet(s)</div>
      </div>

      <AddEditBetDialog open={dialogOpen} setOpen={setDialogOpen} initial={editing} onSubmit={onSubmit} />

      {viewPublic && (
        <div style={{ fontSize: 12, color: "#666", marginTop: 12 }}>
          Read-only embed. Remove <code>?view=public</code> to enable editing.
        </div>
      )}
    </div>
  );
};

// ---------- Utils ----------
function dedupeBets(input: Bet[]): Bet[] {
  const map = new Map<string, Bet>();
  for (const b of input) map.set(b.id, b);
  return Array.from(map.values()).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export default App;
