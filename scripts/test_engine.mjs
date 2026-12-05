import fs from "node:fs";
import assert from "node:assert/strict";
import { SkacelovaEngine, dateKey } from "../engine.js";

const schedule = JSON.parse(fs.readFileSync(new URL("../schedule.json", import.meta.url), "utf8"));
const eng = new SkacelovaEngine();
eng.setScheduleData(schedule);

const prefsDefault = { walkToSkMin: 0, walkToN28Min: 0, walkCeskaMin: 10 };

// --- DOMŮ (Skácelova -> Nám. 28. října) ---
const s1600 = eng.buildState(prefsDefault, new Date(2026, 11, 7, 16, 0, 0));
assert.equal(s1600.return_view.is_night, false);
assert.ok(s1600.return_view.immediate.direct_67 && s1600.return_view.immediate.tram_12);
assert.ok(!s1600.return_view.immediate.tram_12.chain.includes("L9"));

const s2245 = eng.buildState(prefsDefault, new Date(2026, 11, 7, 22, 45, 0));
assert.equal(s2245.return_view.is_night, false);
assert.equal(s2245.return_view.now_verdict.winner, "direct_67");
assert.equal(s2245.return_view.immediate.direct_67.sched_hm, "23:04");
assert.ok(s2245.return_view.immediate.night_n99 && s2245.return_view.immediate.night_n93_direct);

const s2350 = eng.buildState(prefsDefault, new Date(2026, 11, 7, 23, 50, 0));
assert.equal(s2350.return_view.is_night, true);
assert.equal(s2350.return_view.immediate.night_n99.sched_hm, "00:13");
assert.equal(s2350.return_view.immediate.night_n93_direct.sched_hm, "00:13");
assert.ok(["night_n99", "night_n93_walk"].includes(s2350.return_view.now_verdict.winner));
assert.ok(s2350.return_view.options.some((o) => o.sched_hm === "00:43"));

const d0045 = new Date(2026, 11, 8, 0, 45, 0);
const s0045 = eng.buildState(prefsDefault, d0045);
assert.ok(s0045.return_view.options.some((o) => o.sched_hm === "01:43" && (o.line_label === "N93" || o.line_label === "N99")));
const s0045w5 = eng.buildState({ walkToSkMin: 5, walkToN28Min: 0, walkCeskaMin: 10 }, d0045);
const o143_0 = s0045.return_view.options.find((o) => o.sched_hm === "01:43" && o.line === 99);
const o143_5 = s0045w5.return_view.options.find((o) => o.sched_hm === "01:43" && o.line === 99);
assert.ok(Math.abs((o143_0.leave_in_min - 5) - o143_5.leave_in_min) < 0.05);
const s0045w14 = eng.buildState({ walkToSkMin: 0, walkToN28Min: 0, walkCeskaMin: 14 }, d0045);
assert.equal(s0045w14.return_view.now_verdict.winner, "night_n93_direct");

// Live WS Domů N93 (+3m) & N99 (0m)
const d0011 = new Date(2026, 11, 8, 0, 11, 0);
eng._ingestWs({ ID: 9301, LineID: 93, RouteID: 93, Delay: 3.0, LastStopID: 1217, FinalStopID: 1707, IsInactive: "false" }, 11 * 60);
const retGrp = schedule.groups[schedule.date_to_group[dateKey(d0011)]].ret;
const n99Ret = retGrp.find((t) => t.l === 99 && t.s.Skacelova === 13 * 60);
const n99Stop = schedule.stops_by_id[n99Ret.id].find((p) => p[1] >= 5 * 60 && p[1] <= 11 * 60);
eng._ingestWs({ ID: 9901, LineID: 99, RouteID: 99, Delay: 0.0, LastStopID: n99Stop[0], FinalStopID: 1208, IsInactive: "false" }, Math.max(11 * 60, n99Stop[1]));
const s0011 = eng.buildState(prefsDefault, new Date(2026, 11, 8, 0, 11, 0));
assert.equal(s0011.return_view.immediate.night_n93_direct.active, true);
assert.equal(s0011.return_view.immediate.night_n93_direct.delay_min, 3.0);
assert.equal(s0011.return_view.immediate.night_n99.active, true);

// --- TAM (Nám. 28. října -> Skácelova) ---
const s1425 = eng.buildState(prefsDefault, new Date(2026, 11, 7, 14, 25, 0));
assert.equal(s1425.outbound_view.is_night, false);
assert.ok(s1425.outbound_view.immediate.direct_67 && s1425.outbound_view.immediate.tram_combo);
assert.ok(s1425.outbound_view.options.some((o) => o.line === 9), "L9 should still be present before 15:00");

assert.equal(s1600.outbound_view.is_night, false);
assert.ok(s1600.outbound_view.stop_alert && s1600.outbound_view.stop_alert.includes("100 m"));
assert.ok(!s1600.outbound_view.options.some((o) => o.line === 9), "L9 must be absent after 15:00 diversion");

const s2340 = eng.buildState(prefsDefault, new Date(2026, 11, 7, 23, 40, 0));
assert.equal(s2340.outbound_view.is_night, true);
assert.ok(s2340.outbound_view.immediate.night_n93 && s2340.outbound_view.immediate.night_walk_n99);
assert.equal(s2340.outbound_view.immediate.night_n93.sched_hm, "23:50");
assert.equal(s2340.outbound_view.now_verdict.winner, "night_n93");

assert.ok(s0045.outbound_view.options.some((o) => o.sched_hm === "00:50" && o.line === 93));
assert.ok(s0045.outbound_view.options.some((o) => o.sched_hm === "01:50" && o.line === 93));

// Live WS Tam N93 (FinalStopID=1258) & N99 (FinalStopID=1659) at 00:51 (trip 00:50 / N99 01:03)
eng._ingestWs({ ID: 9302, LineID: 93, RouteID: 93, Delay: 1.0, LastStopID: 1418, FinalStopID: 1258, IsInactive: "false" }, 51 * 60);
const outGrp = schedule.groups[schedule.date_to_group[dateKey(d0045)]].out;
const n99Out = outGrp.find((t) => t.l === 99 && t.s.Ceska === 63 * 60);
const n99OutStop = schedule.stops_by_id[n99Out.id].find((p) => p[1] >= 49 * 60 && p[1] <= 51 * 60);
eng._ingestWs({ ID: 9902, LineID: 99, RouteID: 99, Delay: 0.0, LastStopID: n99OutStop[0], FinalStopID: 1659, IsInactive: "false" }, n99OutStop[1]);
const t0051 = new Date(2026, 11, 8, 0, 51, 0);
const s0051 = eng.buildState(prefsDefault, t0051);
assert.equal(s0051.outbound_view.immediate.night_n93.active, true);
assert.equal(s0051.outbound_view.immediate.night_walk_n99.active, true);

// Far-future date fallback beyond valid_until
const sFuture = eng.buildState(prefsDefault, new Date(2027, 5, 15, 16, 0, 0));
assert.ok(sFuture.return_view.options.length > 0 && sFuture.outbound_view.options.length > 0);

console.log("STANDALONE ENGINE TESTS: ALL PASSED");
