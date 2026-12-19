//+------------------------------------------------------------------+
//|                                          TWFJournal.mq5  (v4)    |
//|  Schrijft elke gesloten trade naar MQL5/Files/twf_outbox.jsonl.   |
//|  De Mac (twf_sync.command, elke 5 min) stuurt die naar TWF.       |
//|                                                                    |
//|  ALLEEN LEZEN: deze EA opent, wijzigt of sluit NOOIT een trade.   |
//|  Werkt dus ook met je investor-wachtwoord.                        |
//|                                                                    |
//|  v2: stuurt per trade ook mee: entry, exit, eerste SL, TP, lots,  |
//|  openingstijd, sluitreden (TP/SL/handmatig), risico in geld,      |
//|  geplande RR en behaalde R. Bij de eerste start van v2 worden ook |
//|  oudere trades opnieuw verstuurd, zodat TWF ze kan aanvullen.     |
//|                                                                    |
//|  v4: stuurt ook stortingen, opnames, kosten en credits mee, zodat  |
//|  de saldografiek in TWF weet wanneer er geld bij kwam of af ging. |
//|                                                                    |
//|  MEERDERE MT5-ACCOUNTS: AccountKeys = LOGIN1:SLEUTEL1,LOGIN2:...  |
//|  Eén account? Vul alleen ApiKey in.                               |
//+------------------------------------------------------------------+
#property strict
#property version "4.00"

input string ApiKey = "";        // API-sleutel (gebruikt als AccountKeys leeg is, of als fallback)
input string AccountKeys = "";   // Meerdere accounts: LOGIN1:SLEUTEL1,LOGIN2:SLEUTEL2
input int    CatchupLookbackDays = 365; // Hoe ver terugkijken bij de eerste start van v2

string OUTBOX_FILE = "twf_outbox.jsonl";

//--- sleutel bij het ingelogde account
string GetApiKeyForCurrentAccount()
{
   string cur = IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN));
   if(StringLen(AccountKeys) > 0)
   {
      string pairs[];
      int n = StringSplit(AccountKeys, ',', pairs);
      for(int i = 0; i < n; i++)
      {
         string p = pairs[i]; StringTrimLeft(p); StringTrimRight(p);
         int s = StringFind(p, ":"); if(s < 0) continue;
         string lg = StringSubstr(p, 0, s), ky = StringSubstr(p, s + 1);
         StringTrimLeft(lg); StringTrimRight(lg); StringTrimLeft(ky); StringTrimRight(ky);
         if(lg == cur) return ky;
      }
   }
   return ApiKey;
}

//--- "tot waar ben ik al", per account. v2 heeft een eigen bestand, zodat de eerste start alles opnieuw stuurt.
string SyncFile() { return "twf_v3_sync_" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ".txt"; }
datetime ReadLastSync()
{
   if(!FileIsExist(SyncFile())) return 0;
   int h = FileOpen(SyncFile(), FILE_READ|FILE_TXT|FILE_ANSI|FILE_SHARE_READ);
   if(h == INVALID_HANDLE) return 0;
   string c = FileIsEnding(h) ? "" : FileReadString(h); FileClose(h);
   return StringLen(c) ? (datetime)StringToInteger(c) : 0;
}
void WriteLastSync(datetime t)
{
   int h = FileOpen(SyncFile(), FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_SHARE_READ|FILE_SHARE_WRITE);
   if(h == INVALID_HANDLE) { Print("TWF Journal: kon sync-tijdstip niet opslaan (", GetLastError(), ")"); return; }
   FileWriteString(h, IntegerToString((long)t)); FileClose(h);
}

//--- eerste SL/TP per open positie onthouden (voor als je SL later naar break-even schuift)
string SlFile() { return "twf_v2_sl_" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ".txt"; }
bool FindFirstSlTp(ulong pos, double &sl, double &tp)
{
   sl = 0; tp = 0;
   if(!FileIsExist(SlFile())) return false;
   int h = FileOpen(SlFile(), FILE_READ|FILE_TXT|FILE_ANSI|FILE_SHARE_READ|FILE_SHARE_WRITE);
   if(h == INVALID_HANDLE) return false;
   bool found = false;
   while(!FileIsEnding(h))
   {
      string ln = FileReadString(h), f[];
      if(StringSplit(ln, ';', f) < 3) continue;
      if((ulong)StringToInteger(f[0]) != pos) continue;
      double a = StringToDouble(f[1]), b = StringToDouble(f[2]);
      if(sl == 0 && a > 0) sl = a;
      if(tp == 0 && b > 0) tp = b;
      found = true;
   }
   FileClose(h);
   return found;
}
void RememberSlTp()
{
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong t = PositionGetTicket(i); if(t == 0) continue;
      ulong pos = (ulong)PositionGetInteger(POSITION_IDENTIFIER);
      double sl = PositionGetDouble(POSITION_SL), tp = PositionGetDouble(POSITION_TP);
      if(sl <= 0 && tp <= 0) continue;
      double s0, t0; bool known = FindFirstSlTp(pos, s0, t0);
      if(known && (s0 > 0 || sl <= 0) && (t0 > 0 || tp <= 0)) continue; // al bekend
      int h = FileOpen(SlFile(), FILE_READ|FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_SHARE_READ|FILE_SHARE_WRITE);
      if(h == INVALID_HANDLE) continue;
      FileSeek(h, 0, SEEK_END);
      FileWriteString(h, StringFormat("%I64u;%s;%s\n", pos, DoubleToString(s0 > 0 ? s0 : sl, 8), DoubleToString(t0 > 0 ? t0 : tp, 8)));
      FileClose(h);
   }
}

//--- tijd in hetzelfde formaat als v1 (servertijd + Z), zodat TWF bestaande trades herkent
string IsoTime(datetime t)
{
   string s = TimeToString(t, TIME_DATE|TIME_SECONDS);
   StringReplace(s, ".", "-"); StringReplace(s, " ", "T");
   return s + "Z";
}
string Esc(string s) { StringReplace(s, "\\", "\\\\"); StringReplace(s, "\"", "\\\""); return s; }

bool g_needRetry = false; int g_rateTries = 0;

//--- één gesloten deal (DEAL_ENTRY_OUT) omzetten naar een JSON-regel met alle details
string BuildTradeJson(string apiKey, ulong outDeal)
{
   // gegevens van de sluitende deal (eerst ophalen: HistorySelectByPosition verandert de selectie)
   if(!HistoryDealSelect(outDeal)) return "";
   ulong    pos     = (ulong)HistoryDealGetInteger(outDeal, DEAL_POSITION_ID);
   string   sym     = HistoryDealGetString(outDeal, DEAL_SYMBOL);
   long     dtype   = HistoryDealGetInteger(outDeal, DEAL_TYPE);
   datetime ctime   = (datetime)HistoryDealGetInteger(outDeal, DEAL_TIME);
   double   pnl     = HistoryDealGetDouble(outDeal, DEAL_PROFIT) + HistoryDealGetDouble(outDeal, DEAL_SWAP) + HistoryDealGetDouble(outDeal, DEAL_COMMISSION);
   double   exitPx  = HistoryDealGetDouble(outDeal, DEAL_PRICE);
   double   lots    = HistoryDealGetDouble(outDeal, DEAL_VOLUME);
   double   slClose = HistoryDealGetDouble(outDeal, DEAL_SL);
   double   tpClose = HistoryDealGetDouble(outDeal, DEAL_TP);
   long     reason  = HistoryDealGetInteger(outDeal, DEAL_REASON);
   string   dir     = (dtype == DEAL_TYPE_SELL) ? "long" : "short";

   // openingsdeal en -order van dezelfde positie
   double entry = 0, slOpen = 0, tpOpen = 0, commIn = 0; datetime otime = 0;
   if(HistorySelectByPosition(pos))
   {
      for(int i = 0; i < HistoryDealsTotal(); i++)
      {
         ulong d = HistoryDealGetTicket(i);
         if(HistoryDealGetInteger(d, DEAL_ENTRY) != DEAL_ENTRY_IN) continue;
         if(otime == 0 || (datetime)HistoryDealGetInteger(d, DEAL_TIME) < otime)
         {
            otime = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
            entry = HistoryDealGetDouble(d, DEAL_PRICE);
            ulong ord = (ulong)HistoryDealGetInteger(d, DEAL_ORDER);
            if(ord > 0 && HistoryOrderSelect(ord)) { slOpen = HistoryOrderGetDouble(ord, ORDER_SL); tpOpen = HistoryOrderGetDouble(ord, ORDER_TP); }
         }
      }
   }

   // eerste SL/TP: bij openen > onthouden tijdens de trade > bij sluiten
   double slMem, tpMem; FindFirstSlTp(pos, slMem, tpMem);
   double sl = slOpen > 0 ? slOpen : (slMem > 0 ? slMem : slClose);
   double tp = tpOpen > 0 ? tpOpen : (tpMem > 0 ? tpMem : tpClose);

   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS); if(digits <= 0) digits = 5;

   // risico in geld (verlies als de eerste SL geraakt was), geplande RR en behaalde R
   double risk = 0, planned = 0, rmult = 0;
   if(sl > 0 && entry > 0 && MathAbs(entry - sl) > 0)
   {
      ENUM_ORDER_TYPE ot = (dir == "long") ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
      double atSl = 0;
      if(OrderCalcProfit(ot, sym, lots, entry, sl, atSl)) risk = MathAbs(atSl);
      bool slOnLossSide = (dir == "long") ? (sl < entry) : (sl > entry);
      if(!slOnLossSide) risk = 0; // SL op break-even/winst bij openen: geen echt risico bekend
      if(tp > 0) planned = MathAbs(tp - entry) / MathAbs(entry - sl);
      if(risk > 0) rmult = pnl / risk;
   }

   // Geen (bruikbare) SL? Dan het risico schatten: hoe ver ging de prijs tussen openen en sluiten
   // maximaal tegen je in (minuutkoersen). R = winst / dat bedrag.
   bool estimated = false; double worst = 0;
   if(risk <= 0 && entry > 0 && otime > 0 && ctime >= otime)
   {
      MqlRates r[];
      int got = CopyRates(sym, PERIOD_M1, otime - (otime % 60), ctime, r);
      if(got <= 0)
      {
         // minuutkoersen nog niet binnen: later opnieuw proberen (na 8 rondes zonder schatting doorgaan)
         if(g_rateTries < 8) { g_needRetry = true; return ""; }
      }
      else
      {
         double point = SymbolInfoDouble(sym, SYMBOL_POINT);
         bool isLong = (dir == "long");
         worst = isLong ? r[0].low : r[0].high + r[0].spread * point;
         for(int b = 0; b < got; b++)
         {
            if(isLong) worst = MathMin(worst, r[b].low);
            else       worst = MathMax(worst, r[b].high + r[b].spread * point);
         }
         if(isLong) worst = MathMin(worst, exitPx); else worst = MathMax(worst, exitPx);
         double adverse = isLong ? entry - worst : worst - entry;
         double minDist = MathMax(2.0 * SymbolInfoInteger(sym, SYMBOL_SPREAD) * point, 10.0 * point);
         if(adverse < minDist) { adverse = minDist; worst = isLong ? entry - adverse : entry + adverse; }
         ENUM_ORDER_TYPE ot2 = isLong ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
         double atWorst = 0;
         if(OrderCalcProfit(ot2, sym, lots, entry, worst, atWorst) && MathAbs(atWorst) > 0)
         {
            risk = MathAbs(atWorst); rmult = pnl / risk; estimated = true;
         }
      }
   }

   string why = "manual";
   if(reason == DEAL_REASON_TP) why = "tp";
   else if(reason == DEAL_REASON_SL) why = "sl";
   else if(reason == DEAL_REASON_SO) why = "stopout";
   else if(reason == DEAL_REASON_EXPERT) why = "expert";

   string j = StringFormat("{\"api_key\":\"%s\",\"pair\":\"%s\",\"dir\":\"%s\",\"pnl\":%.2f,\"date\":\"%s\",\"setup\":\"MT5 auto-sync\",\"had_plan\":false",
                           Esc(apiKey), Esc(sym), dir, pnl, IsoTime(ctime));
   if(entry > 0) j += ",\"entry\":" + DoubleToString(entry, digits);
   if(exitPx > 0) j += ",\"exit\":" + DoubleToString(exitPx, digits);
   if(sl > 0) j += ",\"sl\":" + DoubleToString(sl, digits);
   if(tp > 0) j += ",\"tp\":" + DoubleToString(tp, digits);
   if(lots > 0) j += ",\"lots\":" + DoubleToString(lots, 2);
   if(otime > 0) j += ",\"open_time\":\"" + IsoTime(otime) + "\"";
   if(risk > 0) j += ",\"risk\":" + DoubleToString(risk, 2) + ",\"rr\":" + DoubleToString(rmult, 2);
   if(estimated) j += ",\"rr_source\":\"mae\",\"worst\":" + DoubleToString(worst, digits);
   if(planned > 0) j += ",\"planned_rr\":" + DoubleToString(planned, 2);
   if(slClose > 0) j += ",\"sl_close\":" + DoubleToString(slClose, digits);
   j += ",\"close_reason\":\"" + why + "\",\"position\":" + StringFormat("%I64u", pos) + ",\"ea\":\"v3\"}";
   return j;
}

//--- v4: stortingen/opnames (balans-deals). Eigen bestand, zodat ook oudere stortingen één keer meegaan.
string BalFile() { return "twf_v4_bal_" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ".txt"; }
datetime ReadBalSync()
{
   if(!FileIsExist(BalFile())) return 0;
   int h = FileOpen(BalFile(), FILE_READ|FILE_TXT|FILE_ANSI|FILE_SHARE_READ);
   if(h == INVALID_HANDLE) return 0;
   string c = FileIsEnding(h) ? "" : FileReadString(h); FileClose(h);
   return StringLen(c) ? (datetime)StringToInteger(c) : 0;
}
void WriteBalSync(datetime t)
{
   int h = FileOpen(BalFile(), FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_SHARE_READ|FILE_SHARE_WRITE);
   if(h == INVALID_HANDLE) return;
   FileWriteString(h, IntegerToString((long)t)); FileClose(h);
}
void RunBalanceSync(string apiKey)
{
   datetime from = ReadBalSync();
   if(from == 0) from = TimeCurrent() - (datetime)CatchupLookbackDays * 86400;
   if(!HistorySelect(from, TimeCurrent() + 86400)) return;
   datetime newest = from; int written = 0;
   for(int i = 0; i < HistoryDealsTotal(); i++)
   {
      ulong d = HistoryDealGetTicket(i); if(d == 0) continue;
      long ty = HistoryDealGetInteger(d, DEAL_TYPE);
      string kind = "";
      if(ty == DEAL_TYPE_BALANCE) kind = "balance";
      else if(ty == DEAL_TYPE_CREDIT) kind = "credit";
      else if(ty == DEAL_TYPE_CHARGE) kind = "charge";
      else if(ty == DEAL_TYPE_CORRECTION) kind = "correction";
      else if(ty == DEAL_TYPE_BONUS) kind = "bonus";
      if(kind == "") continue;
      datetime t = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
      if(t <= from) continue;
      double amt = HistoryDealGetDouble(d, DEAL_PROFIT);
      if(amt == 0) { if(t > newest) newest = t; continue; }
      string j = StringFormat("{\"api_key\":\"%s\",\"kind\":\"balance\",\"type\":\"%s\",\"amount\":%.2f,\"date\":\"%s\",\"deal\":%I64u,\"comment\":\"%s\",\"ea\":\"v4\"}",
                              Esc(apiKey), kind, amt, IsoTime(t), d, Esc(HistoryDealGetString(d, DEAL_COMMENT)));
      if(AppendOutbox(j)) { written++; if(t > newest) newest = t; }
      else break;
   }
   if(newest > from) WriteBalSync(newest);
   if(written > 0) Print("TWF Journal v4: ", written, " storting(en)/opname(s) klaargezet voor TWF.");
}

bool AppendOutbox(string json)
{
   int h = FileOpen(OUTBOX_FILE, FILE_READ|FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_SHARE_READ|FILE_SHARE_WRITE);
   if(h == INVALID_HANDLE) { Print("TWF Journal: kon outbox niet openen (", GetLastError(), ")"); return false; }
   FileSeek(h, 0, SEEK_END); FileWriteString(h, json + "\n"); FileClose(h);
   return true;
}

//--- alle gesloten deals sinds de laatste keer wegschrijven
void RunCatchup()
{
   string apiKey = GetApiKeyForCurrentAccount();
   if(StringLen(apiKey) == 0) { Print("TWF Journal: geen API-sleutel ingevuld."); return; }
   RunBalanceSync(apiKey);

   datetime from = ReadLastSync();
   if(from == 0) from = TimeCurrent() - (datetime)CatchupLookbackDays * 86400;
   datetime to = TimeCurrent() + 86400;
   if(!HistorySelect(from, to)) { Print("TWF Journal: kon historie niet ophalen."); return; }

   // eerst de tickets verzamelen (BuildTradeJson wijzigt de historie-selectie)
   ulong tickets[]; datetime times[]; int n = 0;
   for(int i = 0; i < HistoryDealsTotal(); i++)
   {
      ulong d = HistoryDealGetTicket(i); if(d == 0) continue;
      if(HistoryDealGetInteger(d, DEAL_ENTRY) != DEAL_ENTRY_OUT && HistoryDealGetInteger(d, DEAL_ENTRY) != DEAL_ENTRY_OUT_BY) continue;
      datetime t = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
      if(t <= from) continue;
      ArrayResize(tickets, n + 1); ArrayResize(times, n + 1); tickets[n] = d; times[n] = t; n++;
   }

   datetime newest = from; int written = 0;
   g_needRetry = false;
   for(int k = 0; k < n; k++)
   {
      string j = BuildTradeJson(apiKey, tickets[k]);
      if(g_needRetry) break; // wachten op koersen; de rest volgt bij de volgende ronde
      if(j != "" && AppendOutbox(j)) { written++; if(times[k] > newest) newest = times[k]; }
   }
   if(g_needRetry) g_rateTries++; else g_rateTries = 0;
   if(newest > from) WriteLastSync(newest);
   if(written > 0) Print("TWF Journal v4: ", written, " trade(s) klaargezet voor TWF (account ", AccountInfoInteger(ACCOUNT_LOGIN), ").");
}

int OnInit()
{
   Print("TWF Journal v4 gestart (alleen lezen) voor account ", AccountInfoInteger(ACCOUNT_LOGIN), ".");
   RememberSlTp();
   RunCatchup();
   EventSetTimer(15);
   return(INIT_SUCCEEDED);
}
void OnDeinit(const int reason) { EventKillTimer(); }

// Seintje voor het sync-script op de Mac: "ik ben verbonden en heb alles nagekeken".
// Pas na twee verbonden rondes, zodat de geschiedenis van de broker zeker binnen is.
int g_connectedRounds = 0;
void WriteAlive()
{
   if(!TerminalInfoInteger(TERMINAL_CONNECTED) || AccountInfoInteger(ACCOUNT_LOGIN) <= 0) { g_connectedRounds = 0; return; }
   if(g_needRetry) return; // nog bezig met koersen ophalen
   g_connectedRounds++;
   if(g_connectedRounds < 2) return;
   int h = FileOpen("twf_v2_alive.txt", FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_SHARE_READ|FILE_SHARE_WRITE);
   if(h == INVALID_HANDLE) return;
   FileWriteString(h, IntegerToString((long)TimeLocal()));
   FileClose(h);
}
void OnTimer() { RememberSlTp(); RunCatchup(); WriteAlive(); }
void OnTradeTransaction(const MqlTradeTransaction& trans, const MqlTradeRequest& request, const MqlTradeResult& result)
{
   if(trans.type == TRADE_TRANSACTION_DEAL_ADD) { RememberSlTp(); RunCatchup(); }
   else if(trans.type == TRADE_TRANSACTION_POSITION) RememberSlTp();
}
