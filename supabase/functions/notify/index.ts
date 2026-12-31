// Supabase Edge Function: notify
// TWF-meldingen. Draait elke minuut (pg_cron) en kijkt per gebruiker wat er te melden is:
// nieuwe trade, journal-herinnering, payout klaar, dagverlies, weekrapport, mijlpaal, funded-coach, Orion (TWF AI), MT5-wachter, dagbewaker (eigen regels uit jplan.guard),
// de vraag naar je forward-trade en ideeën uit je eigen cijfers (berekend in de app, kind 'jorion').
// iPhone/browsers krijgen een pushmelding (Web Push); de TWF Mac-app haalt ze op zolang hij openstaat (action 'pull').
// Instellingen staan in bt_items (kind 'jnotif', id 'prefs'), apparaten in bt_items (kind 'jpush').
// De pushsleutels maakt deze functie zelf aan en bewaart ze in notif_keys (alleen voor de server leesbaar).
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

type Any = Record<string, any>;
let KEYS: Any | null = null;
async function keys() {
  if (KEYS) return KEYS;
  let { data } = await admin.from("notif_keys").select("*").eq("id", 1).maybeSingle();
  if (!data) {
    const k = webpush.generateVAPIDKeys();
    await admin.from("notif_keys").insert({ id: 1, pub: k.publicKey, priv: k.privateKey, cron: crypto.randomUUID() + crypto.randomUUID() });
    ({ data } = await admin.from("notif_keys").select("*").eq("id", 1).maybeSingle());
  }
  KEYS = data;
  webpush.setVapidDetails("https://twfapp.github.io/twf/", data!.pub, data!.priv);
  return data!;
}

// ---------- tijd in de tijdzone van de gebruiker ----------
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function local(d: Date, tz: string) {
  const p: Any = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, wd: WD.indexOf(p.weekday), min: (+p.hour) * 60 + (+p.minute) };
}
const hm = (s: string, def: string) => { const [h, m] = String(s || def).split(":").map(Number); return (h || 0) * 60 + (m || 0); };
function isoWeek(day: string) {
  const d = new Date(day + "T12:00:00Z"); const wd = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - wd + 3);
  const y = d.getUTCFullYear(), first = new Date(Date.UTC(y, 0, 4)); const w = 1 + Math.round(((d.getTime() - first.getTime()) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}
const money = (v: number, sym: string, sign = false) => (sign && v > 0 ? "+" : v < 0 ? "−" : "") + sym + new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(v));

// De EA stuurt brokertijd (New York + 7 uur, dus GMT+2 en zomer +3) met een Z erachter; zo staat het ook in de database (nodig om dubbele trades te herkennen).
// Hier omrekenen naar echte tijd. Gelijk aan srvUtc/isSrv in index.html. Zomertijd VS: 2e zondag van maart 07:00 UTC t/m 1e zondag van november 06:00 UTC.
const srvOff = (u: number) => {
  const y = new Date(u).getUTCFullYear(), sun = (m: number, n: number, h: number) => Date.UTC(y, m, 1 + (7 - new Date(Date.UTC(y, m, 1)).getUTCDay()) % 7 + 7 * (n - 1), h);
  return (u >= sun(2, 2, 7) && u < sun(10, 1, 6) ? 3 : 2) * 3600000;
};
const srvUtc = (s: string) => { const w = +new Date(s); return new Date(w - srvOff(w - 3 * 3600000)).toISOString(); };
const isSrv = (t: Any) => t.setup === "MT5 auto-sync" || !!(t.raw && (t.raw.ea || t.raw.srv));

// ---------- versturen ----------
async function deliver(uid: string, key: string, title: string, body: string, silent: boolean, url?: string, push: Any = {}) {
  const { error } = await admin.from("notif_log").insert({ user_id: uid, key, title, body, sent: !silent, mac_seen: silent });
  if (error) return false; // al eerder gemeld (unieke sleutel)
  if (silent) return true;
  await keys();
  const { data: subs } = await admin.from("bt_items").select("id,data").eq("user_id", uid).eq("kind", "jpush");
  for (const s of subs || []) {
    const sub = s.data || {};
    if (sub.kind !== "web" || !sub.sub) continue;
    try { await webpush.sendNotification(sub.sub, JSON.stringify({ title, body, tag: key.split(":")[0], ...(url ? { url } : {}) }), { TTL: 86400, ...push }); }
    catch (e: any) { if (e && (e.statusCode === 404 || e.statusCode === 410)) await admin.from("bt_items").delete().eq("user_id", uid).eq("kind", "jpush").eq("id", s.id); }
  }
  return true;
}

const LEVELS: [number, string, string][] = [[1000, "1k", "1K"], [5000, "5k", "5K"], [10000, "10k", "10K"], [15000, "15k", "15K"], [25000, "25k", "25K"], [50000, "50k", "50K"], [100000, "100k", "100K"], [250000, "250k", "250K"], [500000, "500k", "500K"], [1000000, "1m", "1 miljoen"]];

// Wat staat er vandaag al in het journal? any = een dagboeknotitie of forward-trade (ook "geen goede setup") van vandaag;
// trades = live trades die in de app al beoordeeld zijn (plan-antwoord, setup of notitie bij de trade of bij de samengevoegde groep).
async function journaledToday(uid: string, tz: string, day: string, fwd: Any[]) {
  const { data } = await admin.from("bt_items").select("id,kind,data").eq("user_id", uid).in("kind", ["diary", "jchecks", "jgroups"]);
  const rows = (data || []) as Any[], on = (d: unknown) => !!d && !isNaN(+new Date(String(d))) && local(new Date(String(d)), tz).day === day;
  // een notitie met alleen de lege datumkop telt niet (zelfde regel als in de app)
  const filled = (d: Any) => !!d.mood || !!String(d.body || "").replace(/\*\*[^*]+:\*\*\s*[^\n]*\d{4}[^\n]*/g, "").trim();
  const any = rows.some((r) => r.kind === "diary" && String(r.data?.date || "").slice(0, 10) === day && filled(r.data)) || fwd.some((r) => on(r.data?.date) || on(r.data?.created));
  const trades = new Set<string>(), groups = new Map(rows.filter((r) => r.kind === "jgroups").map((r) => [String(r.id), r.data || {}]));
  const add = (id: string) => { const g = id.startsWith("g:") ? groups.get(id.slice(2)) : null; (g ? g.ids || [] : [id]).forEach((x: unknown) => trades.add(String(x))); };
  for (const r of rows) if (r.kind === "jchecks" && r.data && (r.data.ans !== null || r.data.setup || r.data.note)) add(String(r.id).split("|").slice(1).join("|"));
  groups.forEach((g, id) => { if (String(g.note || "").trim() || g.plan === true) add("g:" + id); });
  return { any, trades };
}

// ---------- dagbewaker: posities op hetzelfde idee ----------
// Zelfde paar en richting, geopend én gesloten binnen 5 minuten na elkaar, en geopend terwijl de vorige nog liep.
// Wie na een verlies meteen opnieuw instapt, doet dus een nieuwe trade. Gelijk aan sameIdea in index.html.
const IDEA_MS = 5 * 60000;
function sameIdea(list: Any[]) {
  const out: Any[] = [], open: Any[] = [];
  const rows = list.map((t) => ({ t, o: t.open_time && !t.grouped ? +new Date(t.open_time) : NaN, c: +new Date(t.date) }));
  rows.filter((r) => isNaN(r.o)).forEach((r) => out.push(r.t));
  for (const r of rows.filter((x) => !isNaN(x.o)).sort((a, b) => a.o - b.o || a.c - b.c)) {
    const key = r.t.pair + "|" + (/short|sell/i.test(r.t.dir || "") ? "short" : "long");
    const g = open.find((x) => x.key === key && r.o - x.o <= IDEA_MS && r.o < Math.min(...x.c) && x.c.some((c: number) => Math.abs(c - r.c) <= IDEA_MS));
    if (g) { g.o = r.o; g.c.push(r.c); g.m.push(r.t); } else open.push({ key, o: r.o, c: [r.c], m: [r.t] });
  }
  for (const g of open) {
    const last = g.m.reduce((a: Any, b: Any) => (+new Date(b.date) > +new Date(a.date) ? b : a));
    out.push(g.m.length < 2 ? g.m[0] : { ...last, pnl: g.m.reduce((s: number, t: Any) => s + t.pnl, 0), open_time: g.m[0].open_time });
  }
  return out;
}

// ---------- dagbewaker: welke eigen grenzen zijn vandaag bereikt? ----------
// Zelfde telling als guardState in index.html: trades die vandaag open of dicht gingen, samengevoegde trades en
// posities op hetzelfde idee (sameIdea) tellen als één.
// Pas je hier iets aan, doe het daar dan ook. De harde stop per trade is geen reden om te stoppen en geeft dus geen melding.
function guardStops(trades: Any[], groups: Any[], g: Any, tz: string, day: string, sym: string, T: (nl: string, e: string) => string) {
  const on = (d: unknown) => !!d && !isNaN(+new Date(String(d))) && local(new Date(String(d)), tz).day === day;
  const byId = new Map(trades.map((t) => [String(t.id), t])), used = new Set<string>(), list: Any[] = [];
  for (const G of groups) {
    const m = (G.ids || []).map((i: unknown) => byId.get(String(i))).filter(Boolean).sort((a: Any, b: Any) => +new Date(a.date) - +new Date(b.date));
    if (m.length < 2) continue;
    m.forEach((t: Any) => used.add(String(t.id)));
    list.push({ pnl: m.reduce((s: number, t: Any) => s + t.pnl, 0), date: m[m.length - 1].date, open_time: m[0].open_time || m[0].date, grouped: true });
  }
  trades.forEach((t) => { if (!used.has(String(t.id))) list.push(t); });
  const td = sameIdea(list).filter((t) => on(t.open_time || t.date) || on(t.date)).sort((a, b) => +new Date(a.date) - +new Date(b.date));
  // afronden op centen, anders mist 19,999999 de grens van 20
  const n = td.length, net = Math.round(td.reduce((s, t) => s + t.pnl, 0) * 100) / 100;
  let streak = 0; for (let i = n - 1; i >= 0 && td[i].pnl < 0; i--) streak++;
  const out: { k: string; t: string }[] = [];
  if (!n) return out;
  if (+g.dayLoss > 0 && -net >= +g.dayLoss) out.push({ k: "loss:" + +g.dayLoss, t: T(`Je staat vandaag op ${money(net, sym)}, je grens is ${money(+g.dayLoss, sym)}.`, `You are at ${money(net, sym)} today, your limit is ${money(+g.dayLoss, sym)}.`) });
  if (+g.streak > 0 && streak >= +g.streak) out.push({ k: "streak:" + +g.streak, t: streak === 1 ? T("Je laatste trade was verlies en dat is je grens.", "Your last trade was a loss and that is your limit.") : T(`${streak} verliezen op rij, je grens is ${+g.streak}.`, `${streak} losses in a row, your limit is ${+g.streak}.`) });
  if (+g.maxTrades > 0 && n >= +g.maxTrades) out.push({ k: "n:" + +g.maxTrades, t: T(`${n} ${n === 1 ? "trade" : "trades"} gedaan, je maximum is ${+g.maxTrades}.`, `${n} ${n === 1 ? "trade" : "trades"} done, your maximum is ${+g.maxTrades}.`) });
  return out;
}

// ---------- alle controles voor één gebruiker ----------
async function runUser(uid: string, P: Any) {
  const tz = P.tz || "Europe/Amsterdam", en = P.lang === "en", T = (nl: string, e: string) => (en ? e : nl);
  const { data: init } = await admin.from("notif_log").select("id").eq("user_id", uid).eq("key", "init").maybeSingle();
  const silent = !init; // eerste keer: alles wat al zo is stil vastleggen, alleen nieuwe dingen melden
  const send = (key: string, title: string, body: string, url?: string) => deliver(uid, key, title, body, silent, url);

  const [{ data: st }, { data: las }, { data: trades }, { data: pays }, { data: fc }, { data: syr }, { data: fwd }, { data: idr }, { data: plr }, { data: grr }] = await Promise.all([
    admin.from("settings").select("currency,capital").eq("user_id", uid).maybeSingle(),
    admin.from("live_accounts").select("id,name,currency,capital").eq("user_id", uid),
    admin.from("trades").select("id,pair,dir,pnl,rr,date,note,setup,had_plan,account_id,created_at,open_time,raw").eq("user_id", uid).order("date", { ascending: true }),
    admin.from("payouts").select("id,amount,date,account_id").eq("user_id", uid).order("date", { ascending: true }),
    admin.from("bt_items").select("id,data").eq("user_id", uid).eq("kind", "jfunded"),
    admin.from("bt_items").select("data").eq("user_id", uid).eq("kind", "jsync").eq("id", "mac").maybeSingle(),
    admin.from("bt_items").select("id,data,updated_at").eq("user_id", uid).eq("kind", "jfwd"),
    admin.from("bt_items").select("data").eq("user_id", uid).eq("kind", "jorion").eq("id", "ideas").maybeSingle(),
    admin.from("bt_items").select("data").eq("user_id", uid).eq("kind", "jplan").eq("id", "main").maybeSingle(),
    admin.from("bt_items").select("data").eq("user_id", uid).eq("kind", "jgroups"),
  ]);
  const fcfg: Any = {}; (fc || []).forEach((r: Any) => (fcfg[r.id] = r.data || {}));
  const accts = [{ key: "live", id: null as string | null, name: "Live", sym: st?.currency || "€", capital: +(st?.capital || 0) },
    ...(las || []).map((a: Any) => ({ key: a.id, id: a.id, name: a.name || "Live", sym: a.currency || "€", capital: +(a.capital || 0) }))];
  const multi = accts.length > 1;
  const now = new Date(), L = local(now, tz), weekday = L.wd >= 1 && L.wd <= 5;
  const TR = (trades || []).map((t: Any) => (isSrv(t) ? { ...t, date: srvUtc(t.date), open_time: t.open_time ? srvUtc(t.open_time) : null } : t))
    .sort((a: Any, b: Any) => +new Date(a.date) - +new Date(b.date))
    .map((t: Any) => ({ ...t, pnl: +t.pnl || 0, day: local(new Date(t.date), tz).day }));

  // 1. nieuwe trade binnen
  if (P.trade?.on !== false) {
    const since = Date.now() - 3 * 3600000;
    for (const t of TR) {
      if (new Date(t.created_at).getTime() < since) continue;
      const a = accts.find((x) => x.id === (t.account_id || null)) || accts[0];
      const rr = t.rr != null ? ` · ${t.raw?.rr_source === "mae" ? "≈" : ""}${(+t.rr).toFixed(2)}R` : "";
      await send("trade:" + t.id, T("Nieuwe trade binnen", "New trade synced"), `${t.pair} ${t.dir} ${money(t.pnl, a.sym, true)}${rr}${multi ? " · " + a.name : ""}`);
    }
  }

  // 12. dagbewaker: je eigen grens voor vandaag is bereikt (na de losse trademeldingen, zodat deze bovenaan staat)
  const guard: Any = plr?.data?.guard || null;
  if (P.guard?.on !== false && guard) {
    for (const a of accts) {
      const groups = (grr || []).map((r: Any) => r.data || {}).filter((g: Any) => g.acct === (a.id ? "live:" + a.id : "live"));
      const stops = guardStops(TR.filter((t: Any) => (t.account_id || null) === a.id), groups, guard, tz, L.day, a.sym, T);
      if (!stops.length) continue;
      // elke grens één keer per dag; meerdere tegelijk worden samen één melding
      const pre = `guard:${a.key}:${L.day}:`;
      const { data: had, error } = await admin.from("notif_log").select("key").eq("user_id", uid).like("key", pre + "%");
      if (error) continue;
      const seen = new Set((had || []).map((x: Any) => x.key)), fresh = stops.filter((x) => !seen.has(pre + x.k));
      if (!fresh.length) continue;
      const ok = await deliver(uid, pre + fresh[0].k, T("Stop voor vandaag ✋", "Stop for today ✋"), fresh.map((x) => x.t).join(" ") + (multi ? ` (${a.name})` : ""), silent, undefined, { TTL: 4 * 3600, urgency: "high" });
      if (ok) for (const x of fresh.slice(1)) await deliver(uid, pre + x.k, "", "", true);
    }
  }

  // 2. journal-herinnering: elke handelsdag op de gekozen tijd (ook zonder trades), maar niet als je vandaag al iets invulde
  const journaled = (P.journal?.on !== false && weekday && L.min >= hm(P.journal?.time, "21:00")) ? await journaledToday(uid, tz, L.day, fwd || []) : null;
  if (journaled && !journaled.any) {
    const open = TR.filter((t: Any) => t.day === L.day && !(t.note || "").trim() && (!t.setup || t.setup === "MT5 auto-sync") && !t.had_plan && !journaled.trades.has(String(t.id)));
    const nToday = TR.filter((t: Any) => t.day === L.day).length;
    if (!nToday) await send("journal:" + L.day, T("Tijd om te journallen ✍️", "Time to journal ✍️"), T("Geen live trades vandaag. Noteer je back- of forwardtest en wat je in de markt zag.", "No live trades today. Log your back- or forward test and what you saw in the market."));
    else if (open.length) await send("journal:" + L.day, T("Vergeet niet te journallen ✍️", "Don't forget to journal ✍️"), T(`${open.length} trade${open.length > 1 ? "s" : ""} van vandaag ${open.length > 1 ? "hebben" : "heeft"} nog geen notitie of setup.`, `${open.length} trade${open.length > 1 ? "s" : ""} from today still need${open.length > 1 ? "" : "s"} a note or setup.`));
  }

  for (const a of accts) {
    const cfg = fcfg[a.id || "live"] || null, funded = cfg && cfg.type === "funded";
    const aT = TR.filter((t: Any) => (t.account_id || null) === a.id);
    const aP = (pays || []).filter((p: Any) => (p.account_id || null) === a.id);
    const lastPay = aP.length ? aP[aP.length - 1] : null;
    const since = Math.max(lastPay ? new Date(lastPay.date).getTime() : 0, funded && cfg.since ? new Date(cfg.since).getTime() : 0);
    const cyc = aT.filter((t: Any) => new Date(t.date).getTime() > since), profit = cyc.reduce((s: number, t: Any) => s + t.pnl, 0);
    const nm = multi ? " " + T("op", "on") + " " + a.name : "";

    // 3. payout klaar (jouw deel na winstdeling haalt het gekozen bedrag)
    if (P.payout?.on !== false) {
      const amt = +(P.payout?.amt || 1000), split = funded ? (+cfg.split || 80) : 100, share = profit * split / 100;
      if (amt > 0 && share >= amt) await send(`payout:${a.key}:${lastPay ? lastPay.id : "0"}:${amt}`, T("Klaar voor een payout 💸", "Ready for a payout 💸"), T(`Je hebt ${money(profit, a.sym)} winst${nm} sinds je laatste payout${split < 100 ? `, jouw deel ≈ ${money(share, a.sym)}` : ""}. Genoeg voor je ${money(amt, a.sym)}-payout.`, `You made ${money(profit, a.sym)} profit${nm} since your last payout${split < 100 ? `, your share ≈ ${money(share, a.sym)}` : ""}. Enough for your ${money(amt, a.sym)} payout.`));
    }

    if (!funded) continue;
    const size = +cfg.size || a.capital || 0, days: Any = {};
    cyc.forEach((t: Any) => (days[t.day] = (days[t.day] || 0) + t.pnl));
    const today = days[L.day] || 0, dv = Object.values(days) as number[], bestDay = dv.length ? Math.max(0, ...dv) : 0;
    const dLim = cfg.daily ? size * cfg.daily / 100 : 0, dRoom = dLim ? dLim + Math.min(0, today) : null;
    const breached = dRoom != null && dRoom <= 0, n = cfg.notif || {};

    // 4. dagverlies
    if (P.daily?.on !== false && dLim && n.risk !== false) {
      if (breached) await send(`breach:${a.key}:${L.day}`, T("Daglimiet bereikt ⛔", "Daily limit hit ⛔"), T(`Je daglimiet${nm} is bereikt. Stop vandaag met traden.`, `Your daily limit${nm} is reached. Stop trading today.`));
      else if (dRoom! < dLim * 0.35) await send(`daily:${a.key}:${L.day}`, T("Daglimiet dichtbij ⚠️", "Daily limit close ⚠️"), T(`Nog maar ${money(dRoom!, a.sym)} ruimte tot je daglimiet${nm}. Neem rust.`, `Only ${money(dRoom!, a.sym)} left before your daily limit${nm}. Take a break.`));
    }

    // 7. funded-coach
    if (P.coach?.on !== false) {
      if (n.remind !== false && weekday && L.min >= hm(n.time, "15:00") && !aT.some((t: Any) => t.day === L.day) && !breached)
        await send(`remind:${a.key}:${L.day}`, T("Vergeet niet te traden 📈", "Don't forget to trade 📈"), T(`Nog geen trade vandaag${nm}.`, `No trade yet today${nm}.`));
      const c = +cfg.consistency || 0, consPct = profit > 0 ? bestDay / profit * 100 : 0;
      if (n.cons !== false && c && profit > 0 && consPct > c + 1e-9)
        await send(`cons:${a.key}:${L.day}`, T("Consistency-regel", "Consistency rule"), T(`Je beste dag is ${Math.round(consPct)}% van je winst (max ${c}%). Verspreid je winst over meer dagen.`, `Your best day is ${Math.round(consPct)}% of your profit (max ${c}%). Spread your profit over more days.`));
      const tAmt = cfg.phase !== "funded" && cfg.target ? size * cfg.target / 100 : 0;
      if (n.target !== false && tAmt) {
        if (profit >= tAmt) await send(`target:${a.key}:${cfg.since || "0"}`, T("Winstdoel gehaald! 🎉", "Profit target hit! 🎉"), T(`Je hebt het winstdoel van ${money(tAmt, a.sym)} gehaald${nm}.`, `You hit the ${money(tAmt, a.sym)} profit target${nm}.`));
        else if (profit >= tAmt * 0.75) await send(`near:${a.key}:${cfg.since || "0"}`, T("Bijna bij je winstdoel", "Almost at your target"), T(`Nog ${money(tAmt - profit, a.sym)} tot je winstdoel${nm}. Rustig blijven.`, `${money(tAmt - profit, a.sym)} to your profit target${nm}. Stay calm.`));
      }
      const last = aT.length ? aT[aT.length - 1] : null, idle = last ? Math.floor((Date.now() - new Date(last.date).getTime()) / 86400000) : null, inact = +cfg.inactive || 30;
      if (n.remind !== false && idle != null && idle >= Math.max(3, inact - 7))
        await send(`idle:${a.key}:${last.id}`, T("Inactiviteit", "Inactivity"), T(`Al ${idle} dagen geen trade${nm}. Veel firms sluiten je account na ${inact} dagen zonder trade.`, `No trade${nm} for ${idle} days. Many firms close your account after ${inact} days without a trade.`));
    }
  }

  // 5. weekrapport (zondag vanaf 18:00, of maandagochtend als het zondag niet lukte); tik = rapport in TWF
  if (P.week?.on !== false && ((L.wd === 0 && L.min >= 18 * 60) || (L.wd === 1 && L.min < 12 * 60))) {
    const wk = isoWeek(L.wd === 1 ? local(new Date(now.getTime() - 86400000), tz).day : L.day), wT = TR.filter((t: Any) => isoWeek(t.day) === wk);
    if (wT.length) {
      const sym = accts[0].sym, pnl = wT.reduce((s: number, t: Any) => s + t.pnl, 0), wins = wT.filter((t: Any) => t.pnl > 0).length, plan = wT.filter((t: Any) => t.had_plan).length;
      const best = wT.reduce((a: Any, b: Any) => (b.pnl > a.pnl ? b : a));
      const d0 = new Date(wT[0].day + "T12:00:00Z"), prevWk = isoWeek(new Date(d0.getTime() - 7 * 86400000).toISOString().slice(0, 10));
      const pT = TR.filter((t: Any) => isoWeek(t.day) === prevWk), prev = pT.reduce((s: number, t: Any) => s + t.pnl, 0);
      const cmp = pT.length ? T(` (vorige week ${money(prev, sym, true)})`, ` (last week ${money(prev, sym, true)})`) : "";
      const bestTxt = best.pnl > 0 ? T(` · beste: ${best.pair} ${money(best.pnl, sym, true)}`, ` · best: ${best.pair} ${money(best.pnl, sym, true)}`) : "";
      await send("wrep:" + wk, T("Je weekrapport 📊", "Your weekly report 📊"),
        T(`${money(pnl, sym, true)}${cmp} · ${wT.length} trades · winrate ${Math.round(wins / wT.length * 100)}% · plan ${Math.round(plan / wT.length * 100)}%${bestTxt}`,
          `${money(pnl, sym, true)}${cmp} · ${wT.length} trades · win rate ${Math.round(wins / wT.length * 100)}% · plan ${Math.round(plan / wT.length * 100)}%${bestTxt}`),
        "./?wr=" + wk);
    }
  }

  // 9. MT5-wachter: koppeling valt stil op een handelsdag (binnen de gekozen tijden), en weer verbonden
  const sy: Any = syr?.data || null;
  if (P.mt5?.on !== false && sy?.at && weekday) {
    const from = hm(P.mt5?.from, "08:00"), to = hm(P.mt5?.to, "18:00"), inWin = L.min >= from && L.min < to;
    const age = (Date.now() - new Date(sy.at).getTime()) / 60000, lastL = local(new Date(sy.at), tz);
    const stalled = inWin && age >= 120 && lastL.day === L.day && lastL.min >= from; // Mac synchroniseerde vandaag binnen je tijden en stopte toen
    const nolink = inWin && sy.mt5 === "nolink" && age < 30 && sy.nolink_since && Date.now() - new Date(sy.nolink_since).getTime() >= 20 * 60000;
    if (stalled) await send("mt5:" + L.day, T("MT5-koppeling staat stil 🔌", "MT5 connection stalled 🔌"), T(`Al ${Math.floor(age / 60)} uur geen sync van je Mac. Staat je Mac aan (niet in slaap) en is TWF-sync actief?`, `No sync from your Mac for ${Math.floor(age / 60)} hours. Is your Mac on (not asleep) and is TWF sync running?`));
    else if (nolink) await send("mt5:" + L.day, T("MT5 geeft geen antwoord 🔌", "MT5 is not responding 🔌"), T("Je Mac synct, maar MT5 reageert niet. Staat MT5 open, ben je ingelogd en staat Algo Trading aan?", "Your Mac is syncing, but MT5 does not respond. Is MT5 open, are you logged in and is Algo Trading on?"));
    else if (age < 15 && sy.mt5 === "ok") {
      const { data: hit } = await admin.from("notif_log").select("id").eq("user_id", uid).eq("key", "mt5:" + L.day).maybeSingle();
      if (hit) await send("mt5ok:" + L.day, T("MT5 weer verbonden ✅", "MT5 connected again ✅"), T("De koppeling werkt weer. Gemiste trades komen vanzelf binnen.", "The connection works again. Missed trades come in automatically."));
    }
  }

  // 6. mijlpalen (totaal uitbetaald)
  if (P.milestone?.on !== false && (pays || []).length) {
    const total = (pays || []).reduce((s: number, p: Any) => s + (+p.amount || 0), 0), sym = accts[0].sym;
    await send("lvl:first", T("Mijlpaal: 1st Payout 🏆", "Milestone: 1st Payout 🏆"), T("Je eerste payout staat erin. Je certificaat staat klaar in TWF.", "Your first payout is in. Your certificate is ready in TWF."));
    for (const [amt, id, lab] of LEVELS) if (total >= amt) await send("lvl:" + id, T(`Mijlpaal: ${lab} uitbetaald 🏆`, `Milestone: ${lab} paid out 🏆`), T(`In totaal ${money(total, sym)} uitbetaald. Je certificaat staat klaar in TWF.`, `${money(total, sym)} paid out in total. Your certificate is ready in TWF.`));
  }

  // 8. Orion, jouw TWF AI: schouderklopjes als het goed gaat
  if (P.orion?.on !== false && TR.length) {
    const OT = T("Orion, jouw TWF AI", "Orion, your TWF AI"), sym = accts[0].sym;
    const ori = (key: string, nl: string, e: string) => send("orion:" + key, OT, T(nl, e));
    // a. winstreeks (net binnengekomen trade)
    let streak = 0; for (let i = TR.length - 1; i >= 0 && TR[i].pnl > 0; i--) streak++;
    const lastT = TR[TR.length - 1];
    if (streak >= 3 && Date.now() - new Date(lastT.created_at).getTime() < 3 * 3600000) {
      const lvl = [20, 15, 10, 5, 3].find((n) => streak >= n)!, first = TR[TR.length - streak];
      await ori(`streak:${lvl}:${first.id}`, `${streak} winnende trades op rij. Blijf bij je plan, dit is precies hoe het moet. 🔥`, `${streak} winning trades in a row. Stick to your plan, this is exactly how it's done. 🔥`);
    }
    // per dag en per week
    const dayP: Any = {}, wkP: Any = {};
    TR.forEach((t: Any) => { dayP[t.day] = (dayP[t.day] || 0) + t.pnl; const w = isoWeek(t.day); wkP[w] = (wkP[w] || 0) + t.pnl; });
    // b. beste dag ooit (vanaf de journal-tijd)
    if (weekday && L.min >= hm(P.journal?.time, "21:00") && dayP[L.day] > 0) {
      const prev = Object.keys(dayP).filter((d) => d < L.day);
      if (prev.length >= 5 && dayP[L.day] > Math.max(...prev.map((d) => dayP[d])))
        await ori(`bestday:${L.day}`, `Je beste dag ooit: ${money(dayP[L.day], sym, true)}. Geniet ervan en neem morgen dezelfde rust mee. 🏆`, `Your best day ever: ${money(dayP[L.day], sym, true)}. Enjoy it and bring the same calm tomorrow. 🏆`);
    }
    // c-e. weekafsluiting (vrijdag vanaf 21:00 of in het weekend)
    if ((L.wd === 5 && L.min >= 21 * 60) || L.wd === 6 || L.wd === 0) {
      const wk = isoWeek(L.day), wT = TR.filter((t: Any) => isoWeek(t.day) === wk);
      if (wT.length >= 3 && wT.every((t: Any) => t.pnl >= 0))
        await ori(`noloss:${wk}`, `Een hele week zonder verliezende trade (${wT.length} trades). Sterk gedaan, dit is discipline. 💪`, `A whole week without a losing trade (${wT.length} trades). Well done, this is discipline. 💪`);
      if (wT.length >= 3 && wT.every((t: Any) => (t.note || "").trim() || t.had_plan))
        await ori(`journal:${wk}`, `Al je trades van deze week staan netjes in je journal. Zo leer je het snelst. ✍️`, `All your trades this week are in your journal. That's how you learn fastest. ✍️`);
      let green = 0; const d0 = new Date(L.day + "T12:00:00Z");
      for (let k = 0; k < 52; k++) { const w = isoWeek(new Date(d0.getTime() - k * 7 * 86400000).toISOString().slice(0, 10)); if ((wkP[w] || 0) > 0) green++; else break; }
      if (green >= 3)
        await ori(`green:${wk}`, `${green} weken op rij in de plus. Consistentie is je grootste kracht. 📈`, `${green} weeks in a row in profit. Consistency is your biggest strength. 📈`);
    }
  }

  // 10. Orion vraagt naar je forward-trade (handelsdagen, niet als je vandaag al iets logde of live handelde)
  if (P.fwd?.on !== false && weekday && !/-(12-25|01-01)$/.test(L.day) && L.min >= hm(P.fwd?.time, "20:00")) {
    const F = (fwd || []).map((r: Any) => ({ ...r.data, at: r.updated_at })).filter((x: Any) => x.date).sort((a: Any, b: Any) => String(a.date).localeCompare(String(b.date)));
    const tr = F.filter((x: Any) => x.type !== "none"), open = tr.filter((x: Any) => x.r == null).pop(), last = tr.filter((x: Any) => x.r != null).slice(-5);
    const today = F.some((x: Any) => local(new Date(x.date), tz).day === L.day), live = TR.some((t: Any) => t.day === L.day);
    if (open || (!today && !live)) {
      // al 5 keer gevraagd zonder reactie: dan alleen nog maandag, woensdag en vrijdag
      const lastAct = F.reduce((m: string, x: Any) => (String(x.at) > m ? String(x.at) : m), "1970-01-01T00:00:00Z");
      const { count } = await admin.from("notif_log").select("id", { count: "exact", head: true }).eq("user_id", uid).like("key", "fwdq:%").gt("created_at", lastAct);
      if ((count || 0) < 5 || [1, 3, 5].includes(L.wd)) {
        const R = last.reduce((s: number, x: Any) => s + +x.r, 0), pl = last.filter((x: Any) => x.plan === true).length, rt = (R > 0 ? "+" : R < 0 ? "−" : "") + new Intl.NumberFormat(en ? "en-GB" : "nl-NL", { maximumFractionDigits: 1 }).format(Math.abs(R)) + "R";
        await send("fwdq:" + L.day, "Orion 🎯",
          open ? T(`Hoe is je ${open.pair}-forwardtrade afgelopen? Vul je resultaat in.`, `How did your ${open.pair} forward trade end? Enter your result.`)
            : last.length ? T(`Heb je vandaag nog een goede forward-trade gemaakt? Je laatste ${last.length}: ${rt}, ${pl} volgens plan.`, `Did you make a good forward trade today? Your last ${last.length}: ${rt}, ${pl} by the plan.`)
            : T("Heb je vandaag nog een goede forward-trade gemaakt? Log hem, dan houd ik je vorm bij. Geen goede setup is ook een antwoord.", "Did you make a good forward trade today? Log it and I will track your form. No good setup is an answer too."),
          "./?orion=vraag");
      }
    }
  }

  // 11. Orion: idee uit je eigen cijfers (dinsdag en vrijdag vanaf 16:00, elk idee één keer, hooguit één per dag)
  const ideas = Array.isArray(idr?.data?.list) ? idr!.data.list : [];
  if (P.idea?.on !== false && ideas.length && (L.wd === 2 || L.wd === 5) && L.min >= 16 * 60) {
    const { data: had } = await admin.from("notif_log").select("key,created_at").eq("user_id", uid).like("key", "idea:%");
    const seen = new Set((had || []).map((x: Any) => x.key)), did = (had || []).some((x: Any) => local(new Date(x.created_at), tz).day === L.day);
    const it = did ? null : ideas.find((x: Any) => x && x.id && x.t && !seen.has("idea:" + String(x.id).slice(0, 80)));
    // zoveel hele zinnen als er in een melding passen
    let txt = String(it?.t || "").slice(0, 140) + "."; for (const z of String(it?.b || "").split(/(?<=[.!?])\s+/)) { if ((txt + " " + z).length > 230) break; txt += " " + z; }
    if (it) await send("idea:" + String(it.id).slice(0, 80), T("Idee van Orion 💡", "Idea from Orion 💡"), txt, "./?orion=idee");
  }

  if (silent) await admin.from("notif_log").insert({ user_id: uid, key: "init", sent: false, mac_seen: true });
}

async function runAll() {
  const { data } = await admin.from("bt_items").select("user_id,data").eq("kind", "jnotif").eq("id", "prefs");
  let n = 0;
  for (const r of data || []) { if (r.data?.on === false) continue; try { await runUser(r.user_id, r.data || {}); n++; } catch (e) { console.error("notify", r.user_id, e); } }
  return n;
}

async function userFromJwt(req: Request) {
  const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return null;
  const { data } = await admin.auth.getUser(jwt);
  return data?.user?.id || null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = new URL(req.url);
    if (url.searchParams.get("action") === "pubkey") return json({ pub: (await keys()).pub });
    const body: Any = req.method === "POST" ? await req.json().catch(() => ({})) : {};

    // elke minuut vanuit pg_cron
    const cronHdr = req.headers.get("x-cron");
    if (cronHdr) { if (cronHdr !== (await keys()).cron) return json({ error: "nee" }, 401); return json({ ok: true, users: await runAll() }); }

    // Mac: sync-taak haalt nieuwe meldingen op met zijn apparaatcode
    if (body.action === "mac") {
      const tok = String(body.token || ""); if (tok.length < 20) return json({ error: "geen code" }, 400);
      const { data: dev } = await admin.from("bt_items").select("user_id").eq("kind", "jpush").eq("id", "mac").eq("data->>token", tok).maybeSingle();
      if (!dev) return json({ error: "onbekend apparaat" }, 401);
      const { data: rows } = await admin.from("notif_log").select("id,title,body").eq("user_id", dev.user_id).eq("mac_seen", false).gte("created_at", new Date(Date.now() - 86400000).toISOString()).order("id");
      await admin.from("notif_log").update({ mac_seen: true }).eq("user_id", dev.user_id).eq("mac_seen", false);
      return json({ items: (rows || []).filter((r: Any) => r.title) });
    }

    // Mac: sync-taak meldt dat hij net gesynct heeft (ook als er geen nieuwe trades waren)
    if (body.action === "synced") {
      const tok = String(body.token || ""); if (tok.length < 20) return json({ error: "geen code" }, 400);
      const { data: dev } = await admin.from("bt_items").select("user_id").eq("kind", "jpush").eq("id", "mac").eq("data->>token", tok).maybeSingle();
      if (!dev) return json({ error: "onbekend apparaat" }, 401);
      const mt5 = ["ok", "open", "weekend", "nolink"].includes(body.mt5) ? body.mt5 : "ok";
      const { data: prev } = await admin.from("bt_items").select("data").eq("user_id", dev.user_id).eq("kind", "jsync").eq("id", "mac").maybeSingle();
      const nowIso = new Date().toISOString(), nolink_since = mt5 === "nolink" ? (prev?.data?.mt5 === "nolink" && prev?.data?.nolink_since) || nowIso : null;
      await admin.from("bt_items").upsert({ user_id: dev.user_id, kind: "jsync", id: "mac", data: { at: nowIso, mt5, sent: +body.sent || 0, failed: +body.failed || 0, nolink_since }, updated_at: nowIso }, { onConflict: "user_id,kind,id" });
      return json({ ok: true });
    }

    // vanuit de app (ingelogd): testmelding of nu meteen controleren
    const uid = await userFromJwt(req);
    if (!uid) return json({ error: "niet ingelogd" }, 401);
    if (body.action === "test") {
      const en = body.lang === "en";
      await deliver(uid, "test:" + Date.now(), en ? "Test notification ✓" : "Testmelding ✓", en ? "Notifications are on. This is what they look like." : "Meldingen staan aan. Zo zien ze eruit.", false);
      return json({ ok: true });
    }
    // TWF Mac-app (open): haalt nieuwe meldingen op, alleen recente worden getoond
    if (body.action === "pull") {
      const { data: rows } = await admin.from("notif_log").select("id,key,title,body").eq("user_id", uid).eq("mac_seen", false).gte("created_at", new Date(Date.now() - 3 * 3600000).toISOString()).order("id");
      await admin.from("notif_log").update({ mac_seen: true }).eq("user_id", uid).eq("mac_seen", false);
      return json({ items: (rows || []).filter((r: Any) => r.title).slice(-5) });
    }
    if (body.action === "run") {
      const { data } = await admin.from("bt_items").select("data").eq("user_id", uid).eq("kind", "jnotif").eq("id", "prefs").maybeSingle();
      if (data?.data) await runUser(uid, data.data);
      return json({ ok: true });
    }
    return json({ error: "onbekende actie" }, 400);
  } catch (e) {
    return json({ error: "fout", details: e instanceof Error ? e.message : String(e) }, 500);
  }
});
