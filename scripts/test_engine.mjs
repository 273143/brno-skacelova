import fs from "node:fs";
import assert from "node:assert/strict";
import { SkacelovaEngine, dateKey, fmtHm } from "../engine.js";

const schedule = JSON.parse(fs.readFileSync(new URL("../schedule.json", import.meta.url), "utf8"));
const eng = new SkacelovaEngine();
eng.setScheduleData(schedule);

function parseIsoLocal(iso, hh = 12, mm = 0, ss = 0) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d, hh, mm, ss);
}

function addDaysIso(iso, delta) {
  const d = parseIsoLocal(iso, 12, 0, 0);
  d.setDate(d.getDate() + delta);
  return dateKey(d);
}

const availDates = Object.keys(schedule.date_to_group || {}).sort();
assert.ok(availDates.length >= 2, "Expected at least 2 dates in schedule.date_to_group");

// Prefer a Mon-Thu weekday followed immediately by another weekday in date_to_group
let day1 = null;
let day2 = null;
for (const iso of availDates) {
  const nextIso = addDaysIso(iso, 1);
  if (!schedule.date_to_group[nextIso]) continue;
  const wd = parseIsoLocal(iso).getDay();
  if (wd >= 1 && wd <= 4) {
    day1 = iso;
    day2 = nextIso;
    break;
  }
}
if (!day1) {
  for (const iso of availDates) {
    const nextIso = addDaysIso(iso, 1);
    if (schedule.date_to_group[nextIso]) {
      day1 = iso;
      day2 = nextIso;
      break;
    }
  }
}
assert.ok(day1 && day2, `Expected a consecutive day pair in schedule.date_to_group (${availDates[0]}..${availDates.at(-1)})`);

const prefsDefault = { walkToSkMin: 0, walkToN28Min: 0, walkCeskaMin: 10 };

// --- DOMŮ (Skácelova -> Nám. 28. října) ---
const s1600 = eng.buildState(prefsDefault, parseIsoLocal(day1, 16, 0, 0));
assert.equal(s1600.return_view.is_night, false);
assert.ok(s1600.return_view.immediate.direct_67 && s1600.return_view.immediate.tram_12);
assert.ok(!s1600.return_view.immediate.tram_12.chain.includes("L9"));

const s2245 = eng.buildState(prefsDefault, parseIsoLocal(day1, 22, 45, 0));
assert.equal(s2245.return_view.is_night, false);
assert.equal(s2245.return_view.now_verdict.winner, "direct_67");
assert.ok(s2245.return_view.immediate.direct_67.sched_hm >= "22:55");
assert.ok(s2245.return_view.immediate.night_n99 && s2245.return_view.immediate.night_n93_direct);

const s2350 = eng.buildState(prefsDefault, parseIsoLocal(day1, 23, 50, 0));
assert.equal(s2350.return_view.is_night, true);
assert.ok(s2350.return_view.immediate.night_n99.sched_hm.startsWith("00:"));
assert.ok(s2350.return_view.immediate.night_n93_direct.sched_hm.startsWith("00:"));
assert.ok(["night_n99", "night_n93_walk"].includes(s2350.return_view.now_verdict.winner));
assert.ok(s2350.return_view.options.some((o) => o.sched_hm.startsWith("00:4")));

const d0045 = parseIsoLocal(day2, 0, 45, 0);
const s0045 = eng.buildState(prefsDefault, d0045);
assert.ok(s0045.return_view.options.some((o) => o.sched_hm.startsWith("01:") && (o.line_label === "N93" || o.line_label === "N99")));
const s0045w5 = eng.buildState({ walkToSkMin: 5, walkToN28Min: 0, walkCeskaMin: 10 }, d0045);
const oNightRef = s0045.return_view.options.find((o) => o.line === 99 && o.sched_hm.startsWith("01:"));
assert.ok(oNightRef, "Expected an 01:xx N99 option in return_view");
const oNightShifted = s0045w5.return_view.options.find((o) => o.sched_hm === oNightRef.sched_hm && o.line === 99);
assert.ok(oNightShifted, "Expected matching N99 option when walkToSkMin=5");
assert.ok(Math.abs((oNightRef.leave_in_min - 5) - oNightShifted.leave_in_min) < 0.05);
const s0045w14 = eng.buildState({ walkToSkMin: 0, walkToN28Min: 0, walkCeskaMin: 14 }, d0045);
assert.equal(s0045w14.return_view.now_verdict.winner, "night_n93_direct");

// Live WS Domů N93 (+3m) & N99 (0m) dynamically matched against day2's first 00:xx rozjezd
const retGrp = schedule.groups[schedule.date_to_group[dateKey(d0045)]].ret;
const n93Ret = retGrp.find((t) => t.l === 93 && t.s.Skacelova != null && t.s.Skacelova < 2 * 3600);
const n99Ret = retGrp.find((t) => t.l === 99 && t.s.Skacelova != null && t.s.Skacelova < 2 * 3600);
assert.ok(n93Ret && n99Ret, "Expected post-midnight N93 and N99 return trips on day2");
const n93RetSk = n93Ret.s.Skacelova;
const tRetLive = Math.max(60, n93RetSk - 120); // ~2m before N93 at Skácelova (with +3m delay => imp = tRetLive - 180)
const n93RetStop = schedule.stops_by_id[n93Ret.id].reduce((best, p) => (
  Math.abs(p[1] - (tRetLive - 180)) < Math.abs(best[1] - (tRetLive - 180)) ? p : best
));
const n99RetSk = n99Ret.s.Skacelova;
const n99RetStop = schedule.stops_by_id[n99Ret.id].find((p) => p[1] >= n99RetSk - 480 && p[1] <= n99RetSk - 60)
  || schedule.stops_by_id[n99Ret.id][0];
const dRetLiveSec = Math.max(tRetLive, n99RetStop[1]);
const dRetLiveDate = parseIsoLocal(day2, Math.floor(dRetLiveSec / 3600), Math.floor((dRetLiveSec % 3600) / 60), Math.floor(dRetLiveSec % 60));
eng._ingestWs({ ID: 9301, LineID: 93, RouteID: 93, Delay: 3.0, LastStopID: n93RetStop[0], FinalStopID: 1707, IsInactive: "false" }, dRetLiveSec);
eng._ingestWs({ ID: 9901, LineID: 99, RouteID: 99, Delay: 0.0, LastStopID: n99RetStop[0], FinalStopID: 1208, IsInactive: "false" }, n99RetStop[1]);
const sRetLive = eng.buildState(prefsDefault, dRetLiveDate);
assert.equal(sRetLive.return_view.immediate.night_n93_direct.active, true);
assert.equal(sRetLive.return_view.immediate.night_n93_direct.delay_min, 3.0);
assert.equal(sRetLive.return_view.immediate.night_n99.active, true);

// --- TAM (Nám. 28. října -> Skácelova) ---
const outGrpDay1 = schedule.groups[schedule.date_to_group[day1]].out;
const hasL9Pre15 = outGrpDay1.some((t) => t.l === 9 && t.s.Nam28rijna >= 14 * 3600 + 25 * 60 && t.s.Nam28rijna <= 15 * 3600 + 45 * 60);
const hasL9Post15 = outGrpDay1.some((t) => t.l === 9 && t.s.Nam28rijna >= 16 * 3600 && t.s.Nam28rijna <= 17 * 3600 + 30 * 60);

const s1425 = eng.buildState(prefsDefault, parseIsoLocal(day1, 14, 25, 0));
assert.equal(s1425.outbound_view.is_night, false);
assert.ok(s1425.outbound_view.immediate.direct_67 && s1425.outbound_view.immediate.tram_combo);
assert.equal(s1425.outbound_view.options.some((o) => o.line === 9), hasL9Pre15);

assert.equal(s1600.outbound_view.is_night, false);
assert.ok(s1600.outbound_view.stop_alert && s1600.outbound_view.stop_alert.includes("100 m"));
assert.equal(s1600.outbound_view.options.some((o) => o.line === 9), hasL9Post15);

const s2340 = eng.buildState(prefsDefault, parseIsoLocal(day1, 23, 40, 0));
assert.equal(s2340.outbound_view.is_night, true);
assert.ok(s2340.outbound_view.immediate.night_n93 && s2340.outbound_view.immediate.night_walk_n99);
assert.ok(s2340.outbound_view.immediate.night_n93.sched_hm.startsWith("23:"));
assert.equal(s2340.outbound_view.now_verdict.winner, "night_n93");

assert.ok(s0045.outbound_view.options.some((o) => o.sched_hm.startsWith("00:") && o.line === 93));
assert.ok(s0045.outbound_view.options.some((o) => o.sched_hm.startsWith("01:") && o.line === 93));

// Live WS Tam N93 (FinalStopID=1258) & N99 (FinalStopID=1659) dynamically from day2 outGrp
const outGrp = schedule.groups[schedule.date_to_group[dateKey(d0045)]].out;
const n93Out = outGrp.find((t) => t.l === 93 && t.s.Nam28rijna != null && t.s.Nam28rijna >= 45 * 60 && t.s.Nam28rijna < 2 * 3600);
assert.ok(n93Out, "Expected post-midnight N93 outbound trip on day2");
const tOutSec = n93Out.s.Nam28rijna + 60; // 1 min after N93 scheduled @ 28. října with +1m delay => imp == sched!
const n99Out = outGrp.find((t) => t.l === 99 && t.s.Ceska != null && t.s.Ceska >= tOutSec + 300 && t.s.Ceska <= tOutSec + 1800);
assert.ok(n99Out, "Expected catching N99 outbound trip on day2");
const n99OutStop = schedule.stops_by_id[n99Out.id].reduce((best, p) => (
  Math.abs(p[1] - tOutSec) < Math.abs(best[1] - tOutSec) ? p : best
));
const tOutLiveSec = Math.max(tOutSec, n99OutStop[1]);
const tOutDate = parseIsoLocal(day2, Math.floor(tOutLiveSec / 3600), Math.floor((tOutLiveSec % 3600) / 60), Math.floor(tOutLiveSec % 60));
eng._ingestWs({ ID: 9302, LineID: 93, RouteID: 93, Delay: 1.0, LastStopID: 1418, FinalStopID: 1258, IsInactive: "false" }, tOutSec);
eng._ingestWs({ ID: 9902, LineID: 99, RouteID: 99, Delay: 0.0, LastStopID: n99OutStop[0], FinalStopID: 1659, IsInactive: "false" }, n99OutStop[1]);
const sOutLive = eng.buildState(prefsDefault, tOutDate);
assert.equal(sOutLive.outbound_view.immediate.night_n93.active, true, `Expected N93 (${fmtHm(n93Out.s.Nam28rijna)}) active`);
assert.equal(sOutLive.outbound_view.immediate.night_walk_n99.active, true, "Expected N99 active");

// Far-future date fallback beyond valid_until
const sFuture = eng.buildState(prefsDefault, new Date(2027, 5, 15, 16, 0, 0));
assert.ok(sFuture.return_view.options.length > 0 && sFuture.outbound_view.options.length > 0);

console.log(`STANDALONE ENGINE TESTS (${day1} -> ${day2}): ALL PASSED`);
