//+------------------------------------------------------------------+
//| ZoneTrading MT5 indicator bridge                                  |
//|                                                                  |
//| Read-only: runs custom indicators on charts of this terminal and |
//| publishes their buffers and chart objects to                     |
//| MQL5\Files\ZoneTradingBridge for ZoneTrading Core. It never      |
//| calls a trade function and never changes the user's own charts.  |
//+------------------------------------------------------------------+
#property copyright   "ZoneTrading"
#property version     "1.00"
#property description "ZoneTrading indicator bridge (read-only)"

#define ROOT            "ZoneTradingBridge\\"
// Script version (heartbeat): Core restarts an older running bridge.
#define BRIDGE_VERSION  4
// Snapshot file format (unchanged).
#define SNAPSHOT_VERSION 1
#define MAX_SUBS        32
#define LOOP_MS         5
#define OBJECTS_MS      250
#define OBJECTS_FOLLOW  60
#define RECHECK_MS      500
#define HOT_MS          300
#define TAIL_BARS       3
#define APPLY_TIMEOUT   20000
// Hidden object marking charts this bridge opened (indicator charts and the
// script's own host chart), so leftovers restored from the terminal profile
// after a restart are closed instead of piling up.
#define MARK            "ZoneTradingBridge.owned"
#define MARK_PREFIX     "ZoneTradingBridge."
#define ORPHAN_MS       5000

enum SubState
  {
   SUB_OPEN = 0,
   SUB_APPLY = 1,
   SUB_RUN = 2,
   SUB_ERROR = 3
  };

struct Sub
  {
   string            id;
   string            symbol;
   ENUM_TIMEFRAMES   period;
   string            path;
   string            tpl;
   int               bars;
   long              chart;
   int               handle;
   int               window;
   int               buffers;
   int               state;
   ulong             since;
   long              seq;
   long              tickMsc;
   int               calculated;
   double            checksum;
   double            tail;
   ulong             checkedAt;
   ulong             hotUntil;
   string            objects;
   ulong             objectsAt;
   ulong             objectsFollow;
   int               objectsTotal;
   string            comment;
   string            error;
   bool              saved;
  };

Sub subs[];

//+------------------------------------------------------------------+
//| Timeframe from minutes (MT5 has no second timeframes).           |
//+------------------------------------------------------------------+
ENUM_TIMEFRAMES TimeframeOf(int minutes)
  {
   switch(minutes)
     {
      case 1: return PERIOD_M1;
      case 2: return PERIOD_M2;
      case 3: return PERIOD_M3;
      case 4: return PERIOD_M4;
      case 5: return PERIOD_M5;
      case 6: return PERIOD_M6;
      case 10: return PERIOD_M10;
      case 12: return PERIOD_M12;
      case 15: return PERIOD_M15;
      case 20: return PERIOD_M20;
      case 30: return PERIOD_M30;
      case 60: return PERIOD_H1;
      case 120: return PERIOD_H2;
      case 180: return PERIOD_H3;
      case 240: return PERIOD_H4;
      case 360: return PERIOD_H6;
      case 480: return PERIOD_H8;
      case 720: return PERIOD_H12;
      case 1440: return PERIOD_D1;
      case 10080: return PERIOD_W1;
      case 43200: return PERIOD_MN1;
     }
   return PERIOD_CURRENT;
  }

//+------------------------------------------------------------------+
//| JSON string literal.                                             |
//+------------------------------------------------------------------+
string Json(string value)
  {
   string out = value;
   StringReplace(out, "\\", "\\\\");
   StringReplace(out, "\"", "\\\"");
   StringReplace(out, "\r", "\\r");
   StringReplace(out, "\n", "\\n");
   StringReplace(out, "\t", "\\t");
   return "\"" + out + "\"";
  }

string Num(double value)
  {
   if(value == EMPTY_VALUE || !MathIsValidNumber(value))
      return "null";
   return DoubleToString(value, 8);
  }

//+------------------------------------------------------------------+
//| Small text files: write to .tmp, then replace atomically.        |
//+------------------------------------------------------------------+
void WriteText(string name, string text)
  {
   string tmp = name + ".tmp";
   int file = FileOpen(tmp, FILE_WRITE | FILE_BIN);
   if(file == INVALID_HANDLE)
      return;
   uchar bytes[];
   int size = StringToCharArray(text, bytes, 0, WHOLE_ARRAY, CP_UTF8);
   if(size > 0)
      FileWriteArray(file, bytes, 0, size - 1);
   FileClose(file);
   FileMove(tmp, 0, name, FILE_REWRITE);
  }

void WriteState(Sub &sub)
  {
   string state = sub.state == SUB_RUN ? "running" : sub.state == SUB_ERROR ? "error" : "loading";
   WriteText(ROOT + "out\\" + sub.id + ".state",
             "state=" + state +
             "\nwindow=" + IntegerToString(sub.window) +
             "\nbuffers=" + IntegerToString(sub.buffers) +
             "\nseq=" + IntegerToString(sub.seq) +
             "\nerror=" + sub.error + "\n");
  }

void Fail(Sub &sub, string error)
  {
   sub.state = SUB_ERROR;
   sub.error = error;
   WriteState(sub);
  }

int FindSub(string id)
  {
   for(int i = 0; i < ArraySize(subs); i++)
      if(subs[i].id == id)
         return i;
   return -1;
  }

void Mark(long chart)
  {
   if(chart <= 0 || ObjectFind(chart, MARK) >= 0)
      return;
   if(!ObjectCreate(chart, MARK, OBJ_LABEL, 0, 0, 0))
      return;
   ObjectSetInteger(chart, MARK, OBJPROP_TIMEFRAMES, OBJ_NO_PERIODS);
   ObjectSetInteger(chart, MARK, OBJPROP_HIDDEN, true);
   ObjectSetInteger(chart, MARK, OBJPROP_SELECTABLE, false);
   ObjectSetString(chart, MARK, OBJPROP_TEXT, " ");
  }

bool Tracked(long chart)
  {
   for(int i = 0; i < ArraySize(subs); i++)
      if(subs[i].chart == chart)
         return true;
   return false;
  }

//+------------------------------------------------------------------+
//| Close marked charts that are neither this script's chart nor a   |
//| current subscription: earlier host charts and indicator charts   |
//| the terminal restored from its profile. User charts carry no     |
//| mark and are never touched.                                      |
//+------------------------------------------------------------------+
void CloseOrphans()
  {
   long self = ChartID();
   long chart = ChartFirst();
   while(chart >= 0)
     {
      long next = ChartNext(chart);
      if(chart != self && ObjectFind(chart, MARK) >= 0 && !Tracked(chart))
         ChartClose(chart);
      chart = next;
     }
  }

void Release(Sub &sub)
  {
   if(sub.handle != INVALID_HANDLE)
      IndicatorRelease(sub.handle);
   if(sub.chart > 0)
      ChartClose(sub.chart);
   sub.handle = INVALID_HANDLE;
   sub.chart = 0;
  }

void Detach(string id)
  {
   int index = FindSub(id);
   if(index < 0)
      return;
   Release(subs[index]);
   FileDelete(ROOT + "out\\" + id + ".dat");
   FileDelete(ROOT + "out\\" + id + ".state");
   int last = ArraySize(subs) - 1;
   if(index != last)
      subs[index] = subs[last];
   ArrayResize(subs, last);
  }

//+------------------------------------------------------------------+
//| attach: open a chart and load the indicator (defaults or a       |
//| template written by Core with the chosen inputs).                |
//+------------------------------------------------------------------+
void Attach(string id, string symbol, int minutes, string path, string tpl, int bars)
  {
   Detach(id);
   if(ArraySize(subs) >= MAX_SUBS)
     {
      WriteText(ROOT + "out\\" + id + ".state", "state=error\nerror=too_many\n");
      return;
     }
   int index = ArraySize(subs);
   ArrayResize(subs, index + 1);
   subs[index].id = id;
   subs[index].symbol = symbol;
   subs[index].period = TimeframeOf(minutes);
   subs[index].path = path;
   subs[index].tpl = tpl;
   subs[index].bars = MathMax(10, MathMin(bars, 20000));
   subs[index].chart = 0;
   subs[index].handle = INVALID_HANDLE;
   subs[index].window = -1;
   subs[index].buffers = 0;
   subs[index].state = SUB_OPEN;
   subs[index].since = GetTickCount64();
   subs[index].seq = 0;
   subs[index].tickMsc = 0;
   subs[index].calculated = 0;
   subs[index].checksum = 0;
   subs[index].tail = 0;
   subs[index].checkedAt = 0;
   subs[index].hotUntil = 0;
   subs[index].objects = "";
   subs[index].objectsAt = 0;
   subs[index].objectsFollow = 0;
   subs[index].objectsTotal = -1;
   subs[index].comment = "";
   subs[index].error = "";
   subs[index].saved = false;
   if(subs[index].period == PERIOD_CURRENT)
     {
      Fail(subs[index], "timeframe");
      return;
     }
   if(!SymbolSelect(symbol, true))
     {
      Fail(subs[index], "symbol:" + IntegerToString(GetLastError()));
      return;
     }
   WriteState(subs[index]);
  }

//+------------------------------------------------------------------+
//| The chart stays a normal, shown chart: some indicators draw their |
//| objects only for a shown chart with a size and visible bars (the  |
//| terminal runs minimised, so nothing is painted on screen). The    |
//| smallest scale shows the most bars; the account's trade history   |
//| arrows are not the indicator's objects. Templates may reset these |
//| properties, so they are set again once the indicator runs.       |
//+------------------------------------------------------------------+
void ChartSetup(long chart)
  {
   ChartSetInteger(chart, CHART_SHOW, true);
   ChartSetInteger(chart, CHART_SCALE, 0);
   ChartSetInteger(chart, CHART_AUTOSCROLL, true);
   ChartSetInteger(chart, CHART_SHOW_TRADE_HISTORY, false);
   ChartSetInteger(chart, CHART_SHOW_TRADE_LEVELS, false);
  }

void Open(Sub &sub)
  {
   ResetLastError();
   sub.chart = ChartOpen(sub.symbol, sub.period);
   if(sub.chart <= 0)
     {
      Fail(sub, "chart:" + IntegerToString(GetLastError()));
      return;
     }
   ChartSetup(sub.chart);
   Mark(sub.chart);
   if(sub.tpl != "")
     {
      ResetLastError();
      if(!ChartApplyTemplate(sub.chart, "\\Files\\" + ROOT + "tpl\\" + sub.tpl))
        {
         Fail(sub, "template:" + IntegerToString(GetLastError()));
         return;
        }
      sub.state = SUB_APPLY;
      sub.since = GetTickCount64();
      return;
     }
   ResetLastError();
   sub.handle = iCustom(sub.symbol, sub.period, sub.path);
   if(sub.handle == INVALID_HANDLE)
     {
      Fail(sub, "load:" + IntegerToString(GetLastError()));
      return;
     }
   int windows = (int)ChartGetInteger(sub.chart, CHART_WINDOWS_TOTAL);
   if(ChartIndicatorAdd(sub.chart, 0, sub.handle))
      sub.window = 0;
   else
      if(ChartIndicatorAdd(sub.chart, windows, sub.handle))
         sub.window = windows;
      else
        {
         Fail(sub, "add:" + IntegerToString(GetLastError()));
         return;
        }
   sub.state = SUB_APPLY;
   sub.since = GetTickCount64();
  }

//+------------------------------------------------------------------+
//| The indicator once it is on the chart.                           |
//+------------------------------------------------------------------+
void Locate(Sub &sub)
  {
   if(sub.handle == INVALID_HANDLE)
     {
      int windows = (int)ChartGetInteger(sub.chart, CHART_WINDOWS_TOTAL);
      for(int w = 0; w < windows && sub.handle == INVALID_HANDLE; w++)
        {
         int total = ChartIndicatorsTotal(sub.chart, w);
         for(int i = 0; i < total; i++)
           {
            string name = ChartIndicatorName(sub.chart, w, i);
            int handle = ChartIndicatorGet(sub.chart, w, name);
            if(handle != INVALID_HANDLE)
              {
               sub.handle = handle;
               sub.window = w;
               break;
              }
           }
        }
     }
   if(sub.handle == INVALID_HANDLE || BarsCalculated(sub.handle) <= 0)
     {
      if(GetTickCount64() - sub.since > APPLY_TIMEOUT)
         Fail(sub, sub.handle == INVALID_HANDLE ? "not_found" : "no_data");
      return;
     }
   double probe[];
   sub.buffers = 0;
   while(sub.buffers < 512 && CopyBuffer(sub.handle, sub.buffers, 0, 1, probe) == 1)
      sub.buffers++;
   if(!sub.saved)
     {
      // Plot styles, levels and inputs are read by Core from this template.
      ChartSaveTemplate(sub.chart, "ZoneTradingBridge_" + sub.id);
      sub.saved = true;
     }
   ChartSetup(sub.chart);
   ChartNavigate(sub.chart, CHART_END, 0);
   // A redraw sends CHARTEVENT_CHART_CHANGE to indicators that draw on it.
   ChartRedraw(sub.chart);
   sub.state = SUB_RUN;
   WriteState(sub);
  }

//+------------------------------------------------------------------+
//| Chart objects as JSON.                                           |
//+------------------------------------------------------------------+
int PointCount(int type)
  {
   switch(type)
     {
      case OBJ_VLINE:
      case OBJ_HLINE:
      case OBJ_TEXT:
      case OBJ_ARROW:
      case OBJ_ARROW_THUMB_UP:
      case OBJ_ARROW_THUMB_DOWN:
      case OBJ_ARROW_UP:
      case OBJ_ARROW_DOWN:
      case OBJ_ARROW_STOP:
      case OBJ_ARROW_CHECK:
      case OBJ_ARROW_LEFT_PRICE:
      case OBJ_ARROW_RIGHT_PRICE:
      case OBJ_ARROW_BUY:
      case OBJ_ARROW_SELL:
      case OBJ_BITMAP:
      case OBJ_EVENT:
         return 1;
      case OBJ_TRIANGLE:
      case OBJ_ELLIPSE:
      case OBJ_CHANNEL:
      case OBJ_PITCHFORK:
      case OBJ_EXPANSION:
      case OBJ_FIBOCHANNEL:
      case OBJ_ELLIOTWAVE3:
         return 3;
      case OBJ_ELLIOTWAVE5:
         return 5;
      case OBJ_LABEL:
      case OBJ_RECTANGLE_LABEL:
      case OBJ_BUTTON:
      case OBJ_EDIT:
      case OBJ_BITMAP_LABEL:
      case OBJ_CHART:
         return 0;
     }
   return 2;
  }

string ObjectJson(long chart, string name)
  {
   int type = (int)ObjectGetInteger(chart, name, OBJPROP_TYPE);
   string json = "{\"n\":" + Json(name) +
                 ",\"t\":" + IntegerToString(type) +
                 ",\"w\":" + IntegerToString(ObjectFind(chart, name)) +
                 ",\"c\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_COLOR)) +
                 ",\"s\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_STYLE)) +
                 ",\"wd\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_WIDTH)) +
                 ",\"bk\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_BACK)) +
                 ",\"z\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_ZORDER));
   int points = PointCount(type);
   if(points > 0)
     {
      json += ",\"p\":[";
      for(int i = 0; i < points; i++)
        {
         if(i > 0)
            json += ",";
         json += "[" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_TIME, i)) + "," +
                 Num(ObjectGetDouble(chart, name, OBJPROP_PRICE, i)) + "]";
        }
      json += "]";
     }
   else
     {
      json += ",\"co\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_CORNER)) +
              ",\"x\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_XDISTANCE)) +
              ",\"y\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_YDISTANCE)) +
              ",\"xs\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_XSIZE)) +
              ",\"ys\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_YSIZE)) +
              ",\"bg\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_BGCOLOR)) +
              ",\"bc\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_BORDER_COLOR)) +
              ",\"bt\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_BORDER_TYPE));
     }
   if(type == OBJ_TREND || type == OBJ_TRENDBYANGLE || type == OBJ_CHANNEL ||
      type == OBJ_STDDEVCHANNEL || type == OBJ_REGRESSION || type == OBJ_ARROWED_LINE ||
      type == OBJ_FIBO || type == OBJ_FIBOCHANNEL || type == OBJ_EXPANSION)
      json += ",\"rl\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_RAY_LEFT)) +
              ",\"rr\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_RAY_RIGHT));
   if(type == OBJ_RECTANGLE || type == OBJ_TRIANGLE || type == OBJ_ELLIPSE ||
      type == OBJ_CHANNEL || type == OBJ_STDDEVCHANNEL || type == OBJ_REGRESSION)
      json += ",\"f\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_FILL));
   string text = ObjectGetString(chart, name, OBJPROP_TEXT);
   if(text != "")
      json += ",\"tx\":" + Json(text);
   if(type == OBJ_TEXT || type == OBJ_LABEL || type == OBJ_BUTTON || type == OBJ_EDIT ||
      type == OBJ_ARROW || type == OBJ_BITMAP || type == OBJ_BITMAP_LABEL || type == OBJ_RECTANGLE_LABEL)
      json += ",\"fn\":" + Json(ObjectGetString(chart, name, OBJPROP_FONT)) +
              ",\"fs\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_FONTSIZE)) +
              ",\"an\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_ANCHOR)) +
              ",\"ang\":" + Num(ObjectGetDouble(chart, name, OBJPROP_ANGLE));
   if(type == OBJ_ARROW)
      json += ",\"ac\":" + IntegerToString(ObjectGetInteger(chart, name, OBJPROP_ARROWCODE));
   if(type == OBJ_BITMAP || type == OBJ_BITMAP_LABEL)
      json += ",\"img\":" + Json(ObjectGetString(chart, name, OBJPROP_BMPFILE, 0));
   int levels = (int)ObjectGetInteger(chart, name, OBJPROP_LEVELS);
   if(levels > 0)
     {
      json += ",\"lv\":[";
      for(int i = 0; i < levels && i < 64; i++)
        {
         if(i > 0)
            json += ",";
         json += "[" + Num(ObjectGetDouble(chart, name, OBJPROP_LEVELVALUE, i)) + "," +
                 IntegerToString(ObjectGetInteger(chart, name, OBJPROP_LEVELCOLOR, i)) + "," +
                 IntegerToString(ObjectGetInteger(chart, name, OBJPROP_LEVELSTYLE, i)) + "," +
                 IntegerToString(ObjectGetInteger(chart, name, OBJPROP_LEVELWIDTH, i)) + "," +
                 Json(ObjectGetString(chart, name, OBJPROP_LEVELTEXT, i)) + "]";
        }
      json += "]";
     }
   return json + "}";
  }

//+------------------------------------------------------------------+
//| OBJPROP_TIMEFRAMES flag of a period (objects hidden on it, such   |
//| as collapsed dashboards, are not shown by MT5 either).            |
//+------------------------------------------------------------------+
long PeriodFlag(ENUM_TIMEFRAMES period)
  {
   switch(period)
     {
      case PERIOD_M1:  return OBJ_PERIOD_M1;
      case PERIOD_M2:  return OBJ_PERIOD_M2;
      case PERIOD_M3:  return OBJ_PERIOD_M3;
      case PERIOD_M4:  return OBJ_PERIOD_M4;
      case PERIOD_M5:  return OBJ_PERIOD_M5;
      case PERIOD_M6:  return OBJ_PERIOD_M6;
      case PERIOD_M10: return OBJ_PERIOD_M10;
      case PERIOD_M12: return OBJ_PERIOD_M12;
      case PERIOD_M15: return OBJ_PERIOD_M15;
      case PERIOD_M20: return OBJ_PERIOD_M20;
      case PERIOD_M30: return OBJ_PERIOD_M30;
      case PERIOD_H1:  return OBJ_PERIOD_H1;
      case PERIOD_H2:  return OBJ_PERIOD_H2;
      case PERIOD_H3:  return OBJ_PERIOD_H3;
      case PERIOD_H4:  return OBJ_PERIOD_H4;
      case PERIOD_H6:  return OBJ_PERIOD_H6;
      case PERIOD_H8:  return OBJ_PERIOD_H8;
      case PERIOD_H12: return OBJ_PERIOD_H12;
      case PERIOD_D1:  return OBJ_PERIOD_D1;
      case PERIOD_W1:  return OBJ_PERIOD_W1;
      case PERIOD_MN1: return OBJ_PERIOD_MN1;
     }
   return OBJ_ALL_PERIODS;
  }

string ObjectsJson(long chart)
  {
   string json = "[";
   long flag = PeriodFlag(ChartPeriod(chart));
   int total = ObjectsTotal(chart, -1, -1);
   int written = 0;
   for(int i = 0; i < total && written < 5000; i++)
     {
      string name = ObjectName(chart, i, -1, -1);
      // Skip the terminal's own trade history/level objects.
      if(name == "" || StringFind(name, "autotrade #") == 0 ||
         StringFind(name, MARK_PREFIX) == 0)
         continue;
      if((ObjectGetInteger(chart, name, OBJPROP_TIMEFRAMES) & flag) == 0)
         continue;
      if(written > 0)
         json += ",";
      json += ObjectJson(chart, name);
      written++;
     }
   return json + "]";
  }

//+------------------------------------------------------------------+
//| Weighted sum of the last TAIL_BARS values of every buffer.       |
//+------------------------------------------------------------------+
double TailWeight(double value, int fromEnd, int buffer)
  {
   if(value == EMPTY_VALUE || !MathIsValidNumber(value))
      return 0;
   return value * (1.0 + fromEnd * 0.37 + buffer * 0.01);
  }

double ProbeTail(Sub &sub)
  {
   double values[];
   double tail = 0;
   for(int b = 0; b < sub.buffers; b++)
     {
      int copied = CopyBuffer(sub.handle, b, 0, TAIL_BARS, values);
      for(int i = 0; i < copied; i++)
         tail += TailWeight(values[i], copied - 1 - i, b);
     }
   return tail;
  }

//+------------------------------------------------------------------+
//| Snapshot: header, bar times, every buffer, then objects JSON     |
//| (only when they changed).                                        |
//|                                                                  |
//| Latency: a new tick makes the run "hot" for HOT_MS; while hot    |
//| only the last bars are probed each loop (the indicator computes  |
//| asynchronously after the tick), and the full copy happens as     |
//| soon as they change. Older repaints are caught by RECHECK_MS.    |
//| Objects are rescanned when their count changes, shortly after    |
//| each data change and every OBJECTS_MS.                           |
//+------------------------------------------------------------------+
void Publish(Sub &sub, bool force)
  {
   ulong now = GetTickCount64();
   long tick = SymbolInfoInteger(sub.symbol, SYMBOL_TIME_MSC);
   int calculated = BarsCalculated(sub.handle);
   if(calculated <= 0)
      return;
   if(tick != sub.tickMsc)
     {
      sub.tickMsc = tick;
      sub.hotUntil = now + HOT_MS;
     }
   bool due = force || calculated != sub.calculated || now - sub.checkedAt >= RECHECK_MS;
   if(!due && now < sub.hotUntil)
      due = ProbeTail(sub) != sub.tail;
   int total = ObjectsTotal(sub.chart, -1, -1);
   bool objectsDue = force || total != sub.objectsTotal ||
                     now - sub.objectsAt >= OBJECTS_MS ||
                     (sub.objectsFollow > 0 && now >= sub.objectsFollow);
   if(!due && !objectsDue)
      return;
   bool dataChanged = false;
   int count = 0;
   datetime times[];
   double all[];
   if(due)
     {
      count = MathMin(sub.bars, calculated);
      if(CopyTime(sub.symbol, sub.period, 0, count, times) <= 0)
         return;
      count = ArraySize(times);
      double values[];
      double checksum = 0;
      double tail = 0;
      ArrayResize(all, count * sub.buffers);
      for(int b = 0; b < sub.buffers; b++)
        {
         int copied = CopyBuffer(sub.handle, b, 0, count, values);
         for(int i = 0; i < count; i++)
           {
            // Missing older values stay empty; buffers end on the current bar.
            int at = i - (count - copied);
            double value = at >= 0 && copied > 0 ? values[at] : EMPTY_VALUE;
            all[b * count + i] = value;
            if(value != EMPTY_VALUE && MathIsValidNumber(value))
               checksum += value * (1.0 + (i % 97) * 0.001 + b * 0.01);
            if(i >= count - TAIL_BARS)
               tail += TailWeight(value, count - 1 - i, b);
           }
        }
      checksum += (double)times[count - 1];
      sub.calculated = calculated;
      sub.checkedAt = now;
      sub.tail = tail;
      dataChanged = force || checksum != sub.checksum;
      sub.checksum = checksum;
      if(dataChanged)
         // Indicators usually redraw their objects in the same calculation.
         sub.objectsFollow = now + OBJECTS_FOLLOW;
     }
   string objects = sub.objects;
   string comment = sub.comment;
   if(objectsDue)
     {
      objects = ObjectsJson(sub.chart);
      comment = ChartGetString(sub.chart, CHART_COMMENT);
      sub.objectsAt = now;
      sub.objectsTotal = total;
      if(sub.objectsFollow > 0 && now >= sub.objectsFollow)
         sub.objectsFollow = 0;
     }
   bool objectsChanged = objects != sub.objects || comment != sub.comment;
   if(!force && !dataChanged && !objectsChanged)
      return;
   if(!due)
     {
      // Objects changed alone: resend the current data with them.
      count = MathMin(sub.bars, calculated);
      if(CopyTime(sub.symbol, sub.period, 0, count, times) <= 0)
         return;
      count = ArraySize(times);
      double values[];
      ArrayResize(all, count * sub.buffers);
      for(int b = 0; b < sub.buffers; b++)
        {
         int copied = CopyBuffer(sub.handle, b, 0, count, values);
         for(int i = 0; i < count; i++)
           {
            int at = i - (count - copied);
            all[b * count + i] = at >= 0 && copied > 0 ? values[at] : EMPTY_VALUE;
           }
        }
     }
   sub.seq++;
   string name = ROOT + "out\\" + sub.id + ".dat";
   int file = FileOpen(name + ".tmp", FILE_WRITE | FILE_BIN);
   if(file == INVALID_HANDLE)
      return;
   FileWriteInteger(file, 0x3142545A);
   FileWriteInteger(file, SNAPSHOT_VERSION);
   FileWriteLong(file, sub.seq);
   FileWriteInteger(file, sub.window);
   FileWriteInteger(file, count);
   FileWriteInteger(file, sub.buffers);
   FileWriteInteger(file, objectsChanged || force ? 1 : 0);
   long stamps[];
   ArrayResize(stamps, count);
   for(int i = 0; i < count; i++)
      stamps[i] = (long)times[i];
   FileWriteArray(file, stamps);
   if(sub.buffers > 0)
      FileWriteArray(file, all);
   if(objectsChanged || force)
     {
      uchar bytes[];
      string body = "{\"objects\":" + objects + ",\"comment\":" + Json(comment) + "}";
      int size = StringToCharArray(body, bytes, 0, WHOLE_ARRAY, CP_UTF8) - 1;
      FileWriteInteger(file, size);
      if(size > 0)
         FileWriteArray(file, bytes, 0, size);
     }
   FileClose(file);
   FileMove(name + ".tmp", 0, name, FILE_REWRITE);
   sub.objects = objects;
   sub.comment = comment;
   if(sub.seq == 1)
      WriteState(sub);
  }

//+------------------------------------------------------------------+
//| Commands: one key=value text file per command in cmd\.           |
//+------------------------------------------------------------------+
string Field(string &lines[], string key)
  {
   for(int i = 0; i < ArraySize(lines); i++)
      if(StringFind(lines[i], key + "=") == 0)
         return StringSubstr(lines[i], StringLen(key) + 1);
   return "";
  }

bool Handle(string file)
  {
   int handle = FileOpen(ROOT + "cmd\\" + file, FILE_READ | FILE_TXT | FILE_ANSI);
   if(handle == INVALID_HANDLE)
      return true;
   string lines[];
   while(!FileIsEnding(handle))
     {
      string line = FileReadString(handle);
      StringTrimRight(line);
      int size = ArraySize(lines);
      ArrayResize(lines, size + 1);
      lines[size] = line;
     }
   FileClose(handle);
   FileDelete(ROOT + "cmd\\" + file);
   string op = Field(lines, "op");
   string id = Field(lines, "sub");
   if(op == "attach")
      Attach(id, Field(lines, "symbol"), (int)StringToInteger(Field(lines, "minutes")),
             Field(lines, "path"), Field(lines, "template"),
             (int)StringToInteger(Field(lines, "bars")));
   else
      if(op == "detach")
         Detach(id);
      else
         if(op == "refresh")
           {
            int index = FindSub(id);
            if(index >= 0 && subs[index].state == SUB_RUN)
               Publish(subs[index], true);
           }
         else
            if(op == "stop")
               return false;
   return true;
  }

bool Commands()
  {
   string names[];
   string name;
   long search = FileFindFirst(ROOT + "cmd\\*.txt", name);
   if(search == INVALID_HANDLE)
      return true;
   do
     {
      int size = ArraySize(names);
      ArrayResize(names, size + 1);
      names[size] = name;
     }
   while(FileFindNext(search, name));
   FileFindClose(search);
   ArraySort(names);
   for(int i = 0; i < ArraySize(names); i++)
      if(!Handle(names[i]))
         return false;
   return true;
  }

//+------------------------------------------------------------------+
void OnStart()
  {
   FolderCreate(ROOT);
   FolderCreate(ROOT + "cmd");
   FolderCreate(ROOT + "out");
   FolderCreate(ROOT + "tpl");
   Mark(ChartID());
   CloseOrphans();
   ulong beat = 0;
   ulong swept = GetTickCount64();
   while(!IsStopped())
     {
      if(!Commands())
         break;
      for(int i = 0; i < ArraySize(subs); i++)
        {
         if(subs[i].state == SUB_OPEN)
            Open(subs[i]);
         else
            if(subs[i].state == SUB_APPLY)
               Locate(subs[i]);
            else
               if(subs[i].state == SUB_RUN)
                  Publish(subs[i], subs[i].seq == 0);
        }
      ulong now = GetTickCount64();
      if(now - swept >= ORPHAN_MS)
        {
         swept = now;
         CloseOrphans();
        }
      if(now - beat >= 1000)
        {
         beat = now;
         // Templates or indicators may delete every object: mark again.
         Mark(ChartID());
         for(int i = 0; i < ArraySize(subs); i++)
            Mark(subs[i].chart);
         WriteText(ROOT + "heartbeat.txt",
                   "version=" + IntegerToString(BRIDGE_VERSION) +
                   "\ntime=" + IntegerToString((long)TimeGMT()) +
                   "\nsubs=" + IntegerToString(ArraySize(subs)) + "\n");
        }
      Sleep(LOOP_MS);
     }
   for(int i = 0; i < ArraySize(subs); i++)
      Release(subs[i]);
   ArrayResize(subs, 0);
   FileDelete(ROOT + "heartbeat.txt");
  }
//+------------------------------------------------------------------+
