// Supabase Edge Function: log-trade
// Ontvangt trades vanuit de MT5 Expert Advisor en slaat ze op bij de juiste gebruiker en rekening,
// op basis van de API-sleutel. Hoofdsleutel (settings.api_key) = hoofdrekening (account_id leeg);
// sleutel van een extra live-rekening (live_accounts.api_key) = die rekening.
// v2: bewaart ook instap/uitstap/SL/TP/lots/openingstijd als de EA die meestuurt (verschillende veldnamen),
//     plus alles wat de EA stuurt in 'raw' (zonder de sleutel). Bestaande trades zonder prijzen worden aangevuld.
// v3: vult ook RR aan op bestaande trades zonder RR (EA v2 rekent RR = winst / risico tot de SL).
// v4: oude EA bewaarde tijden zonder seconden; een trade in dezelfde minuut met hetzelfde bedrag
//     wordt nu als dezelfde trade gezien en aangevuld i.p.v. dubbel opgeslagen.
// v5: bij het aanvullen van RR ook 'raw' bijwerken (EA v3: geschat risico uit koersverloop, rr_source 'mae').
// v10: EA v4 stuurt ook stortingen/opnames ({kind:"balance", type, amount, date, deal}). Die komen in
//      'adjustments' met notitie "MT5 #<deal>" (deposit / withdrawal / credit). Een zelf ingevoerde storting
//      of opname (of payout) met hetzelfde bedrag binnen 3 dagen wordt herkend en niet dubbel geteld.
import { createClient } from "npm:@supabase/supabase-js@2";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

type Body = Record<string, unknown>;
const pick = (b: Body, keys: string[]) => { for (const k of keys) { const v = b[k]; if (v !== undefined && v !== null && v !== "") return v; } return undefined; };
const num = (v: unknown) => { if (v === undefined) return null; const n = typeof v === "number" ? v : parseFloat(String(v).replace(",", ".")); return isFinite(n) && n !== 0 ? n : null; };
const time = (v: unknown) => {
  if (v === undefined) return null;
  if (typeof v === "number" || /^\d+$/.test(String(v))) { const n = Number(v); const ms = n > 1e12 ? n : n * 1000; const d = new Date(ms); return isNaN(d.getTime()) ? null : d.toISOString(); }
  const s = String(v).trim().replace(/^(\d{4})\.(\d{2})\.(\d{2})/, "$1-$2-$3"); // MT5-formaat 2026.11.12 19:51
  const d = new Date(s.includes("T") || s.includes("Z") ? s : s.replace(" ", "T") + (/[+-]\d\d:?\d\d$/.test(s) ? "" : "Z"));
  return isNaN(d.getTime()) ? null : d.toISOString();
};

// deno-lint-ignore no-explicit-any
async function logBalance(admin: any, userId: string, accountId: string | null, body: Body) {
  const amount = num(body.amount);
  const iso = time(body.date);
  if (amount === null || !iso) return json({ success: true, skipped: "geen bedrag of datum" });
  const type = String(body.type || "balance").toLowerCase();
  const isCredit = type === "credit" || type === "bonus";
  if (isCredit && amount < 0) return json({ success: true, skipped: "credit eraf telt niet mee" });
  const kind = isCredit ? "credit" : amount > 0 ? "deposit" : "withdrawal";
  const abs = Math.round(Math.abs(amount) * 100) / 100;
  const tag = `MT5 #${String(body.deal ?? iso)}`;
  const comment = String(body.comment ?? "").trim().slice(0, 120);
  // deno-lint-ignore no-explicit-any
  const acc = (q: any) => accountId ? q.eq("account_id", accountId) : q.is("account_id", null);

  // al eerder ontvangen?
  const { data: seen } = await acc(admin.from("adjustments").select("note").eq("user_id", userId).like("note", "MT5 #%"));
  if ((seen || []).some((r: { note: string }) => r.note === tag || r.note.startsWith(tag + " "))) return json({ success: true, duplicate: true });

  const t = new Date(iso).getTime(), lo = new Date(t - 3 * 86400000).toISOString(), hi = new Date(t + 3 * 86400000).toISOString();
  // zelf ingevoerd? dan die koppelen in plaats van dubbel tellen
  const { data: man } = await acc(admin.from("adjustments").select("id,note").eq("user_id", userId).eq("kind", kind).eq("amount", abs).gte("date", lo).lte("date", hi));
  const m = (man || []).find((r: { note: string | null }) => !String(r.note || "").startsWith("MT5 #"));
  if (m) {
    const { error } = await admin.from("adjustments").update({ note: tag + (m.note ? " · " + m.note : comment ? " · " + comment : ""), date: iso }).eq("id", m.id);
    if (error) return json({ error: error.message }, 500);
    return json({ success: true, merged: true });
  }
  // opname die al als payout is vastgelegd? dan niets toevoegen
  if (kind === "withdrawal") {
    const { data: po } = await acc(admin.from("payouts").select("id").eq("user_id", userId).eq("amount", abs).gte("date", lo).lte("date", hi)).limit(1);
    if (po && po.length) return json({ success: true, payout: true });
  }
  const { error } = await admin.from("adjustments").insert({ user_id: userId, account_id: accountId, kind, amount: abs, date: iso, note: tag + (comment ? " · " + comment : "") });
  if (error) return json({ error: error.message }, 500);
  return json({ success: true, kind });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = await req.json() as Body;
    const { api_key, pair, dir, pnl, rr, date, setup, note, had_plan } = body as Record<string, any>;
    const isBalance = body.kind === "balance";
    if (!api_key || (!isBalance && (!pair || !dir || pnl === undefined || !date))) {
      return json({ error: "Verplichte velden ontbreken (api_key, pair, dir, pnl, date)." }, 400);
    }
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    let userId: string | null = null;
    let accountId: string | null = null;
    const { data: s } = await admin.from("settings").select("user_id").eq("api_key", api_key).maybeSingle();
    if (s) userId = s.user_id;
    else {
      const { data: a } = await admin.from("live_accounts").select("id,user_id").eq("api_key", api_key).maybeSingle();
      if (a) { userId = a.user_id; accountId = a.id; }
    }
    if (!userId) return json({ error: "Ongeldige API-sleutel." }, 401);
    if (isBalance) return await logBalance(admin, userId, accountId, body);

    // extra velden (optioneel) — gangbare namen uit MT5/EA's
    const extra = {
      entry: num(pick(body, ["entry", "entry_price", "open_price", "price_open", "openPrice", "priceOpen", "open"])),
      exit_price: num(pick(body, ["exit", "exit_price", "close_price", "price_close", "closePrice", "priceClose", "close"])),
      sl: num(pick(body, ["sl", "stop_loss", "stoploss", "stopLoss", "price_sl"])),
      tp: num(pick(body, ["tp", "take_profit", "takeprofit", "takeProfit", "price_tp"])),
      lots: num(pick(body, ["lots", "volume", "lot", "size", "qty"])),
      open_time: time(pick(body, ["open_time", "time_open", "openTime", "timeOpen", "entry_time", "opened_at", "open_date"])),
    };
    const rrNum = num(rr);
    const raw: Body = { ...body }; delete raw.api_key;
    const fill = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== null));

    // Zelfde trade al opgeslagen door de oude EA (tijd zonder seconden)? Dan die aanvullen.
    const iso = time(date);
    if (iso && iso.slice(17, 19) !== "00") {
      const { data: exact } = await admin.from("trades").select("id").eq("user_id", userId).eq("pair", pair).eq("dir", dir).eq("pnl", pnl).eq("date", iso).limit(1);
      if (!exact || !exact.length) {
        const minute = iso.slice(0, 17) + "00.000Z";
        const { data: old } = await admin.from("trades").select("id,rr,entry").eq("user_id", userId).eq("pair", pair).eq("dir", dir).eq("pnl", pnl).eq("date", minute).limit(2);
        if (old && old.length === 1) {
          const o = old[0];
          const upd: Record<string, unknown> = { date: iso };
          if (o.entry === null) Object.assign(upd, fill, { raw });
          if (o.rr === null && rrNum !== null) Object.assign(upd, { rr: rrNum, raw });
          const { error: e2 } = await admin.from("trades").update(upd).eq("id", o.id);
          if (e2) return json({ error: e2.message }, 500);
          return json({ success: true, merged: true, account: accountId ? "extra" : "main" });
        }
      }
    }

    const { error } = await admin.from("trades").upsert({
      user_id: userId, account_id: accountId, pair, dir, pnl, rr: rrNum, date,
      setup: setup ?? null, note: note ?? null, had_plan: had_plan ?? false,
      ...extra, raw,
    }, { onConflict: "user_id,pair,dir,pnl,date", ignoreDuplicates: true });
    if (error) return json({ error: error.message }, 500);

    // bestaande trade (dubbel verstuurd) zonder prijzen? dan aanvullen met wat de EA nu meestuurt
    if (Object.keys(fill).length) {
      await admin.from("trades").update({ ...fill, raw }).eq("user_id", userId).eq("pair", pair).eq("dir", dir).eq("pnl", pnl).eq("date", date).is("entry", null);
    }
    // RR ontbreekt nog? aanvullen, met de nieuwste EA-gegevens (een zelf ingevulde RR blijft staan)
    if (rrNum !== null) {
      await admin.from("trades").update({ rr: rrNum, raw }).eq("user_id", userId).eq("pair", pair).eq("dir", dir).eq("pnl", pnl).eq("date", date).is("rr", null);
    }
    return json({ success: true, account: accountId ? "extra" : "main" });
  } catch (e) {
    return json({ error: "Ongeldig verzoek.", details: e instanceof Error ? e.message : String(e) }, 400);
  }
});
