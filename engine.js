// Standalone live KORDIS WS + GTFS prediction engine for Brno MHD:
// Náměstí 28. října ↔ Skácelova (daytime, evening, and midnight rozjezdy N93/N99).

export const WS_URL = "wss://gis.brno.cz/geoevent/ws/services/Kordis_stream/StreamServer/subscribe";
export const TARGET_LINES = new Set([3, 5, 9, 12, 67, 93, 99]);

const RET_FINALS = {
  67: new Set([7524, 1361, 1146]),   // Avion Shopping Park, Mariánské nám., Hl. nádr.
  12: new Set([1256, 1343]),         // Komárov, Vozovna Pisárky / ARENA BRNO
  3: new Set([1611]),                // Stará osada
  5: new Set([1646]),                // Štefánikova čtvrť
  9: new Set([1069]),                // Čertova rokle
  93: new Set([1707, 13187, 1235]),  // Útěchov, Vranov smyčka, Klarisky
  99: new Set([1208, 1146]),         // Jírova, Hl. nádr.
};

const OUT_FINALS = {
  67: new Set([1213]),               // Jundrov
  3: new Set([1102, 1217, 1537]),    // Ečerova, Komín smyčka, Rakovecká
  5: new Set([1343, 1378, 1706]),    // Vozovna Pisárky, Mendlovo nám., Ústřední hřbitov
  9: new Set([1212, 1343]),          // Juliánov, Vozovna Pisárky
  12: new Set([1659, 1072]),         // Technologický park, Červinkova
  93: new Set([1258]),               // Komín, sídliště
  99: new Set([1659]),               // Technologický park
};

const RET_ANCHOR = { 67: "Skacelova", 12: "Skacelova", 3: "Konecneho", 5: "Ceska", 9: "Ceska", 93: "Skacelova", 99: "Skacelova" };
const OUT_ANCHOR = { 67: "Nam28rijna", 3: "Nam28rijna", 5: "Nam28rijna", 9: "Nam28rijna", 12: "Ceska", 93: "Nam28rijna", 99: "Ceska" };

const RET_PLATFORMS = { 67: "Z6 (bus)", 12: "Z2 (šalina)", 93: "Z4 (bus)", 99: "Z2 (šalina)" };
const OUT_PLATFORMS = { 67: "Z3 (bus)", 3: "Z2 (šalina)", 5: "Z2 (šalina)", 9: "Z2 (šalina)", 93: "Z2 (bus)", 99: "Česká Z4" };

const KEY_NODES = {
  1567: "Skacelova",
  1262: "Konecneho",
  1073: "Ceska",
  1146: "HlavniNadrazi",
  1418: "Nam28rijna",
};

const FALLBACK_NAMES = {
  1567: "Skácelova",
  1262: "Konečného náměstí",
  1073: "Česká",
  1146: "Hlavní nádraží",
  1418: "Náměstí 28. října",
};

const WALK_RET_KON_S = 20;
const WALK_RET_CES_35_S = 90;
const WALK_RET_CES_9_S = 130;

const WALK_OUT_L3_S = 20;
const WALK_OUT_L5_S = 75;
const WALK_OUT_L9_S = 150;

export function fmtLineLabel(ln) {
  return ln === 93 || ln === 99 ? `N${ln}` : `L${ln}`;
}

export function secOfDay(d = new Date()) {
  return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
}

export function fmtHm(sec) {
  const m = ((Math.round(sec / 60) % 1440) + 1440) % 1440;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export function fmtHmFloor(sec) {
  const s = ((Math.floor(sec) % 86400) + 86400) % 86400;
  return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
}

export function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isRecentAge(tNow, tObs, maxAgeSec = 120) {
  const age = ((tNow - tObs) % 86400 + 86400) % 86400;
  return age <= maxAgeSec || age >= 86395;
}

function circErr(a, b) {
  return Math.min(Math.abs(a - b), Math.abs(a - b - 86400), Math.abs(a - b + 86400));
}

export class SkacelovaEngine {
  constructor() {
    this.scheduleData = null;
    this.ws = null;
    this.running = false;
    this.reconnectTimer = null;
    this.wsState = "connecting"; // connecting | live | reconnecting
    this.wsVehicles = new Map();
    this.wsCount = 0;
    this.lastMsgAt = 0;
    this.onUpdate = null;
    this._lastUiNotify = 0;
    this._connectingSince = 0;
  }

  async loadSchedule() {
    try {
      const resp = await fetch("./schedule.json", { cache: "no-store" });
      if (resp.ok) {
        const data = await resp.json();
        this.setScheduleData(data);
        return true;
      }
    } catch (_) {}
    if (!this.scheduleData && typeof localStorage !== "undefined") {
      try {
        const raw = localStorage.getItem("brno_skacelova_schedule_v1");
        if (raw) this.scheduleData = JSON.parse(raw);
      } catch (_) {}
    }
    return Boolean(this.scheduleData);
  }

  setScheduleData(data) {
    if (data && data.groups) {
      this.scheduleData = data;
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem("brno_skacelova_schedule_v1", JSON.stringify(data));
        }
      } catch (_) {}
    }
  }

  nodeName(sid) {
    if (sid == null || sid < 0) return "neaktivní/konečná";
    return this.scheduleData?.node_names?.[String(sid)] || FALLBACK_NAMES[sid] || `#${sid}`;
  }

  _groupForDate(d) {
    if (!this.scheduleData) return null;
    const dk = dateKey(d);
    const gid = this.scheduleData.date_to_group?.[dk];
    if (gid && this.scheduleData.groups?.[gid]) return this.scheduleData.groups[gid];
    const dow = d.getDay();
    const prof = dow === 6 ? "saturday" : dow === 0 ? "sunday" : "weekday";
    const pgid = this.scheduleData.profile_groups?.[prof];
    return pgid ? this.scheduleData.groups?.[pgid] : null;
  }

  getTripsWithRollover(dirKey, d = new Date()) {
    const grpCur = this._groupForDate(d);
    if (!grpCur) return [];
    const anchorMap = dirKey === "ret" ? RET_ANCHOR : OUT_ANCHOR;
    const out = [];

    const cloneShift = (ct, shift, suffix) => {
      const s = {};
      for (const [k, v] of Object.entries(ct.s || {})) s[k] = v + shift;
      return { id: `${ct.id}${suffix}`, base_id: ct.id, shift, l: ct.l, h: ct.h, s };
    };

    for (const ct of (grpCur[dirKey] || [])) out.push(cloneShift(ct, 0, ""));

    const dNext = new Date(d.getTime() + 86400 * 1000);
    const grpNext = this._groupForDate(dNext);
    for (const ct of (grpNext?.[dirKey] || [])) {
      const scA = ct.s?.[anchorMap[ct.l]];
      if (scA != null && scA < 5 * 3600) out.push(cloneShift(ct, 86400, "__next"));
    }

    if (secOfDay(d) < 3600) {
      const dPrev = new Date(d.getTime() - 86400 * 1000);
      const grpPrev = this._groupForDate(dPrev);
      for (const ct of (grpPrev?.[dirKey] || [])) {
        if (Object.values(ct.s || {}).some((v) => v >= 86400)) {
          out.push(cloneShift(ct, -86400, "__prev"));
        }
      }
    }
    return out;
  }

  start(onUpdate) {
    this.onUpdate = onUpdate;
    if (this.running) {
      this.ensureConnected();
      return;
    }
    this.running = true;
    this._connect();
  }

  stop() {
    this.running = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try { this.ws.close(); } catch (_) {}
      this.ws = null;
    }
  }

  ensureConnected() {
    if (!this.running) return;
    const nowMs = Date.now();
    const stale = this.lastMsgAt > 0 && (nowMs - this.lastMsgAt > 20000);
    const stuckConnecting = !this.ws || (this.ws.readyState === 0 && nowMs - this._connectingSince > 8000);
    if (!this.ws || this.ws.readyState >= 2 || stale || stuckConnecting) {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this.ws) {
        try { this.ws.close(); } catch (_) {}
        this.ws = null;
      }
      this._connect();
    }
  }

  _connect() {
    if (!this.running) return;
    this.wsState = this.wsCount > 0 ? "reconnecting" : "connecting";
    this._connectingSince = Date.now();
    try {
      const ws = new WebSocket(WS_URL);
      this.ws = ws;
      ws.onopen = () => {
        if (this.onUpdate) this.onUpdate();
      };
      ws.onmessage = (ev) => {
        try {
          const d = JSON.parse(ev.data);
          const a = d?.attributes;
          if (!a || !TARGET_LINES.has(Number(a.LineID))) return;
          this.wsState = "live";
          this.lastMsgAt = Date.now();
          this._ingestWs(a);
          if (this.onUpdate && (this.wsCount <= 3 || Date.now() - this._lastUiNotify >= 2000)) {
            this._lastUiNotify = Date.now();
            this.onUpdate();
          }
        } catch (_) {}
      };
      ws.onclose = () => {
        this.ws = null;
        if (this.running) {
          this.wsState = "reconnecting";
          this.reconnectTimer = setTimeout(() => this._connect(), 2500);
        }
      };
      ws.onerror = () => {
        try { ws.close(); } catch (_) {}
      };
    } catch (_) {
      if (this.running) {
        this.wsState = "reconnecting";
        this.reconnectTimer = setTimeout(() => this._connect(), 3500);
      }
    }
  }

  _ingestWs(a, tObsOverride = null) {
    const tObs = tObsOverride ?? secOfDay();
    const vid = Number(a.ID);
    const rec = {
      obs_sec: tObs,
      ID: vid,
      LineID: Number(a.LineID),
      RouteID: Number(a.RouteID || -1),
      Course: String(a.Course || ""),
      Delay: Number(a.Delay || 0),
      LastStopID: Number(a.LastStopID || -1),
      FinalStopID: Number(a.FinalStopID || -1),
      IsInactive: String(a.IsInactive || "").toLowerCase() === "true",
    };
    this.wsVehicles.set(vid, rec);
    this.wsCount += 1;
  }

  _matchStopTimes(baseTripId, shift, schedMap, lastSid) {
    const full = this.scheduleData?.stops_by_id?.[baseTripId];
    if (full && full.length) {
      const hits = [];
      for (const pair of full) {
        if (pair[0] === lastSid) hits.push(pair[1] + shift);
      }
      if (hits.length) return hits;
    }
    const role = KEY_NODES[lastSid];
    if (role && schedMap?.[role] != null) return [schedMap[role]];
    return [];
  }

  _matchDirTrips(dirKey, finalsMap, anchorMap, nowDate, tNow) {
    const rawTrips = this.getTripsWithRollover(dirKey, nowDate);
    const activeByLine = new Map();
    for (const wv of this.wsVehicles.values()) {
      if (!isRecentAge(tNow, wv.obs_sec)) continue;
      if (wv.IsInactive) continue;
      if (!finalsMap[wv.LineID]?.has(wv.FinalStopID)) continue;
      if (!activeByLine.has(wv.LineID)) activeByLine.set(wv.LineID, []);
      activeByLine.get(wv.LineID).push(wv);
    }

    const matchedVids = new Set();
    const out = [];
    for (const ct of rawTrips) {
      const ln = ct.l;
      const scAnchor = ct.s[anchorMap[ln]];
      if (scAnchor == null || scAnchor < tNow - 15 * 60 || scAnchor > tNow + 115 * 60) continue;

      let bestWv = null;
      let bestErr = 1e9;
      for (const cand of (activeByLine.get(ln) || [])) {
        if (matchedVids.has(cand.ID)) continue;
        const stopTimes = this._matchStopTimes(ct.base_id, ct.shift || 0, ct.s, cand.LastStopID);
        if (!stopTimes.length) continue;
        const imp = cand.obs_sec - cand.Delay * 60;
        const err = Math.min(...stopTimes.map((st) => circErr(st, imp)));
        if (err <= 180 && err < bestErr) {
          bestErr = err;
          bestWv = cand;
        }
      }
      if (bestWv) matchedVids.add(bestWv.ID);

      out.push({
        ct,
        ln,
        scAnchor,
        active: Boolean(bestWv),
        vehId: bestWv ? bestWv.ID : null,
        delayMin: bestWv ? bestWv.Delay : 0,
        lastSid: bestWv ? bestWv.LastStopID : -1,
        lastName: bestWv ? this.nodeName(bestWv.LastStopID) : "neaktivní/konečná",
      });
    }
    return out;
  }

  _regimeFlags(scAnchor, isWeekend) {
    const tMod = ((scAnchor % 86400) + 86400) % 86400;
    return {
      tMod,
      isPre15: !isWeekend && tMod >= 14 * 3600 && tMod < 15 * 3600,
      isPeak: !isWeekend && tMod >= 15 * 3600 && tMod <= 18 * 3600,
      isDay: !isWeekend && tMod >= 7 * 3600 && tMod < 15 * 3600,
      isEveEarly: !isWeekend && tMod > 18 * 3600 && tMod < 20 * 3600,
      isEvening: isWeekend || tMod >= 18 * 3600 || tMod < 5 * 3600,
    };
  }

  _predictReturnTrips(nowDate, tNow) {
    const isWeekend = nowDate.getDay() === 0 || nowDate.getDay() === 6;
    const matched = this._matchDirTrips("ret", RET_FINALS, RET_ANCHOR, nowDate, tNow);
    return matched.map(({ ct, ln, scAnchor, active, vehId, delayMin, lastName }) => {
      const { isPeak, isDay, isEvening } = this._regimeFlags(scAnchor, isWeekend);
      const stops = {};
      const skSched = ct.s.Skacelova;
      let depSkModel = null;

      if (skSched != null) {
        const naiveSk = skSched + delayMin * 60;
        let boardSk;
        if (ln === 67) {
          depSkModel = active ? naiveSk + 20 : skSched + (isPeak || isDay ? 1.5 : 0.5) * 60;
          boardSk = active ? Math.max(skSched, naiveSk - 15) : skSched;
        } else if (ln === 12) {
          depSkModel = active ? naiveSk + 20 : skSched + 0.5 * 60;
          boardSk = active ? Math.max(skSched, naiveSk - 15) : skSched;
        } else if (ln === 93) {
          depSkModel = active ? naiveSk + 20 : skSched + 2.0 * 60;
          boardSk = active ? Math.max(skSched, naiveSk - 15) : skSched;
        } else {
          depSkModel = active ? naiveSk + 20 : skSched + 0.3 * 60;
          boardSk = active ? Math.max(skSched, naiveSk - 15) : skSched;
        }
        stops.Skacelova = { sched: skSched, naive: naiveSk, board: boardSk, model: depSkModel };
      }

      for (const [role, scT] of Object.entries(ct.s)) {
        if (role === "Skacelova") continue;
        const naiveT = scT + delayMin * 60;
        let modelT;
        if (ln === 67 && role === "Nam28rijna" && depSkModel != null && skSched != null) {
          const enroute = isPeak ? 2.5 : (isDay ? 1.2 : 0.0);
          modelT = depSkModel + (scT - skSched) + enroute * 60;
        } else if (ln === 12 && depSkModel != null && skSched != null) {
          modelT = depSkModel + (scT - skSched) + (!isEvening ? 30 : 0);
        } else if (ln === 93 && role === "Ceska" && depSkModel != null) {
          modelT = depSkModel + 7.5 * 60;
        } else if (ln === 93 && role === "Nam28rijna" && depSkModel != null) {
          modelT = Math.max(scT + 30, depSkModel + 18.5 * 60);
        } else if (ln === 99 && role === "Ceska" && depSkModel != null) {
          modelT = depSkModel + 8.0 * 60;
        } else if (ln === 3 || ln === 5 || ln === 9) {
          modelT = (active ? naiveT : scT) + (active ? 0.33 : (!isEvening ? 1.5 : 0.8)) * 60;
        } else {
          modelT = (active ? naiveT : scT) + 30;
        }
        stops[role] = { sched: scT, naive: naiveT, model: modelT };
      }

      if ((ln === 3 || ln === 5 || ln === 9) && stops.Nam28rijna) {
        const spN = stops.Nam28rijna;
        const arrs = [spN.model];
        if (stops.Ceska) {
          arrs.push(stops.Ceska.model + Math.max(spN.sched - stops.Ceska.sched, (!isEvening ? 4.0 : 3.5) * 60));
        }
        if (ln === 3 && stops.Konecneho) {
          arrs.push(stops.Konecneho.model + Math.max(spN.sched - stops.Konecneho.sched, (!isEvening ? 7.0 : 6.5) * 60));
        }
        spN.model = Math.max(...arrs);
      }

      return {
        trip_id: ct.id, line: ln, line_label: fmtLineLabel(ln), headsign: ct.h,
        veh_id: vehId, active, delay_min: delayMin, last_name: lastName, stops,
      };
    });
  }

  _evalRetL12(trips, tr12, walkCeskaMin) {
    const spKn = tr12.stops.Konecneho;
    const spCe = tr12.stops.Ceska;
    const depSk = tr12.stops.Skacelova.model;
    const cands = [];

    const findPair = (lines, role, ready) => {
      const arr = [];
      for (const t of trips) {
        if (lines.has(t.line) && t.stops[role]?.model >= ready) arr.push([t.stops[role].model, t]);
      }
      arr.sort((a, b) => a[0] - b[0]);
      return [arr[0] || null, arr[1] || null];
    };

    const tryHub = (role, arrT, walkS, hubLbl, lines) => {
      const ready = arrT + walkS;
      const [first, backup] = findPair(lines, role, ready);
      if (!first) return;
      const [depC, trC] = first;
      const waitM = Math.max(0, (depC - ready) / 60);
      if (waitM > 18) return;
      const arrN28 = trC.stops.Nam28rijna.model;
      const bWait = backup ? (backup[0] - ready) / 60 : 99;
      const prefArr = arrN28 + (role === "Konecneho" ? 0 : 60);
      const isTight = waitM < 1.2;
      const hasBkp = bWait <= 6.5;
      const status = (waitM <= 5.5 && (!isTight || hasBkp)) ? "green" : (waitM <= 8.5 ? "yellow" : "red");
      cands.push([prefArr, arrN28, {
        mode: "tram", hub_label: hubLbl, conn_line_label: trC.line_label, conn_dep_hm: fmtHm(depC),
        xfer_wait_min: Number(waitM.toFixed(1)),
        backup_line_label: backup ? backup[1].line_label : null,
        backup_wait_min: Number(bWait.toFixed(1)),
        arr_sec: arrN28, walk_end_min: 0, status,
        badge: role === "Konecneho" ? "0m PŘESTUP" : `ČESKÁ → ${trC.line_label}`,
      }]);
    };

    if (spKn) tryHub("Konecneho", spKn.model, WALK_RET_KON_S, "Konečného nám. (0m)", new Set([3]));
    if (spCe) {
      tryHub("Ceska", spCe.model, WALK_RET_CES_35_S, "Česká", new Set([3, 5]));
      tryHub("Ceska", spCe.model, WALK_RET_CES_9_S, "Česká", new Set([9]));
    }

    const arrWalk = spCe ? spCe.model + walkCeskaMin * 60 : depSk + (11.5 + walkCeskaMin) * 60;
    const walkCand = {
      mode: "walk", hub_label: "Česká", conn_line_label: null,
      conn_dep_hm: spCe ? fmtHm(spCe.model) : fmtHm(depSk + 11.5 * 60),
      xfer_wait_min: 0, backup_line_label: null, backup_wait_min: 99,
      arr_sec: arrWalk, walk_end_min: Number(walkCeskaMin.toFixed(1)),
      status: "yellow", badge: `ČESKÁ + ${Math.round(walkCeskaMin)}m PĚŠKY`,
    };

    if (cands.length) {
      cands.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      if (arrWalk > cands[0][2].arr_sec - 120) return cands[0][2];
    }
    return walkCand;
  }

  buildReturnView(nowDate, tNow, walkToSkMin = 0, walkCeskaMin = 10) {
    const trips = this._predictReturnTrips(nowDate, tNow);
    const readySk = tNow + walkToSkMin * 60;

    const makeRow = (key, tr, arrSec, walkEndMin, chain, detail, status, badge, isNight, altNote = "") => {
      const spSk = tr.stops.Skacelova;
      const depSk = spSk.model;
      const boardSk = spSk.board ?? spSk.sched;
      const waitSk = Math.max(0, (depSk - readySk) / 60);
      const leaveIn = (boardSk - tNow) / 60 - walkToSkMin;
      return {
        key, line: tr.line, line_label: tr.line_label,
        platform: RET_PLATFORMS[tr.line] || "Skácelova", headsign: tr.headsign,
        dep_hm: fmtHm(depSk), sched_hm: fmtHm(spSk.sched),
        wait_sk_min: Number(waitSk.toFixed(1)),
        leave_in_min: Number(leaveIn.toFixed(1)),
        leave_hm: fmtHm(tNow + leaveIn * 60),
        active: Boolean(tr.active), delay_min: Number(tr.delay_min.toFixed(1)), last_name: tr.last_name,
        arr_sec: Number(arrSec.toFixed(1)), arr_hm: fmtHm(arrSec),
        total_min: Number(((arrSec - tNow) / 60).toFixed(1)),
        walk_end_min: Number(walkEndMin.toFixed(1)),
        chain, detail, alt_note: altNote, status, badge, is_night: isNight,
      };
    };

    const evalBuckets = (minBoard, maxDep) => {
      const b = { direct_67: [], tram_12: [], night_n99: [], night_n93_walk: [], night_n93_direct: [], list: [] };
      const skTrips = trips
        .filter((t) => (t.line === 67 || t.line === 12 || t.line === 93 || t.line === 99) && t.stops.Skacelova && t.stops.Skacelova.board >= minBoard && t.stops.Skacelova.model <= maxDep)
        .sort((x, y) => x.stops.Skacelova.model - y.stops.Skacelova.model);

      for (const tr of skTrips) {
        const depSk = tr.stops.Skacelova.model;
        if (tr.line === 67 && tr.stops.Nam28rijna) {
          const arr = tr.stops.Nam28rijna.model;
          const wM = Math.max(0, (depSk - readySk) / 60);
          const row = makeRow("direct_67", tr, arr, 0, `L67 (${fmtHm(depSk)} · Z6) → Nám. 28. října`, `Přímo bez přestupu · jízda ~${Math.round((arr - depSk) / 60)}m`, wM <= 6 ? "green" : (wM <= 14 ? "yellow" : "red"), "PŘÍMO 0m CHŮZE", false);
          b.direct_67.push(row); b.list.push(row);
        } else if (tr.line === 12) {
          const cont = this._evalRetL12(trips, tr, walkCeskaMin);
          const chain = cont.mode === "tram"
            ? `L12 (${fmtHm(depSk)}) → ${cont.hub_label} → ${cont.conn_line_label} (${cont.conn_dep_hm})`
            : `L12 (${fmtHm(depSk)}) → Česká (${cont.conn_dep_hm}) + pěšky ${Math.round(walkCeskaMin)}m`;
          const bkpTxt = cont.backup_line_label ? ` · pojistka ${cont.backup_line_label} za ${cont.backup_wait_min.toFixed(1)}m` : "";
          const detail = cont.mode === "tram" ? `Přestup ${cont.hub_label}: čekání ~${cont.xfer_wait_min.toFixed(1)}m${bkpTxt}` : "Bez navazující šaliny · pěšky z České";
          const row = makeRow("tram_12", tr, cont.arr_sec, cont.walk_end_min, chain, detail, cont.status, cont.badge, false);
          b.tram_12.push(row); b.list.push(row);
        } else if (tr.line === 99 && tr.stops.Ceska) {
          const arrCe = tr.stops.Ceska.model;
          const arrW = arrCe + walkCeskaMin * 60;
          const row = makeRow("night_n99", tr, arrW, walkCeskaMin, `N99 (${fmtHm(depSk)} · Z2) → Česká (${fmtHm(arrCe)}) + pěšky ${Math.round(walkCeskaMin)}m`, "Rozjezd ze zastávky šaliny Z2 · včasný odjezd", "green", `ROZJEZD + ${Math.round(walkCeskaMin)}m PĚŠKY`, true);
          b.night_n99.push(row); b.list.push(row);
        } else if (tr.line === 93 && tr.stops.Ceska && tr.stops.Nam28rijna) {
          const arrCe = tr.stops.Ceska.model;
          const arrW = arrCe + walkCeskaMin * 60;
          const arrD = tr.stops.Nam28rijna.model;
          const alt = `Nebo zůstaň v N93 přes Hl. nádr. → Nám. 28. října v ${fmtHm(arrD)} (0m chůze)`;
          const rowW = makeRow("night_n93_walk", tr, arrW, walkCeskaMin, `N93 (${fmtHm(depSk)} · Z4) → Česká (${fmtHm(arrCe)}) + pěšky ${Math.round(walkCeskaMin)}m`, alt, "green", `ROZJEZD + ${Math.round(walkCeskaMin)}m PĚŠKY`, true, alt);
          const rowD = makeRow("night_n93_direct", tr, arrD, 0, `N93 (${fmtHm(depSk)} · Z4) → Hl. nádr. → Nám. 28. října`, `Zůstaneš v buse (přestup Hl. nádr., bez chůze) · Česká v ${fmtHm(arrCe)}`, arrD > arrW + 60 ? "yellow" : "green", "NOČNÍ PŘÍMO 0m CHŮZE", true);
          b.night_n93_walk.push(rowW); b.night_n93_direct.push(rowD); b.list.push(rowW);
        }
      }
      return b;
    };

    const immB = evalBuckets(readySk - 15, readySk + 110 * 60);
    const listB = evalBuckets(readySk - 60, readySk + 95 * 60);
    const immediate = {
      direct_67: immB.direct_67[0] || null,
      tram_12: immB.tram_12[0] || null,
      night_n99: immB.night_n99[0] || null,
      night_n93_walk: immB.night_n93_walk[0] || null,
      night_n93_direct: immB.night_n93_direct[0] || null,
    };

    const scoreOpt = (o) => o.arr_sec - (o.key === "direct_67" ? 90 : (o.key === "night_n93_direct" ? 15 : 0)) + o.walk_end_min * 0.01;
    const winner = Object.values(immediate).filter(Boolean).sort((a, b) => scoreOpt(a) - scoreOpt(b))[0] || null;
    const isNight = Boolean(winner && winner.is_night);

    let verdictKey = "none", headline = "Žádné blízké spoje ze Skácelovy", reason = "V příštích ~2 hodinách nejede ze Skácelovy žádný vhodný spoj.", status = "yellow";
    if (winner) {
      verdictKey = winner.key;
      status = winner.status;
      if (verdictKey === "direct_67") {
        headline = `PŘÍMO L67 (Z6) v ${winner.dep_hm}`;
        reason = `Cíl Nám. 28. října v ${winner.arr_hm} (${Math.round(winner.total_min)} min, 0m chůze)${immediate.tram_12 ? ` · L12+přestup by dojela v ${immediate.tram_12.arr_hm}.` : "."}`;
      } else if (verdictKey === "tram_12") {
        headline = winner.chain;
        reason = `Cíl Nám. 28. října v ${winner.arr_hm} (${Math.round(winner.total_min)} min)${immediate.direct_67 ? ` (L67 v ${immediate.direct_67.dep_hm} by dojela v ${immediate.direct_67.arr_hm})` : ""}.`;
      } else if (verdictKey === "night_n99") {
        headline = `ROZJEZD N99 (Z2) v ${winner.dep_hm} → Česká + pěšky`;
        reason = `Na České + ${Math.round(walkCeskaMin)}m pěšky → cíl ${winner.arr_hm} (${Math.round(winner.total_min)} min)${immediate.night_n93_direct ? ` · Nebo N93 (Z4) přes Hl. nádr. přímo do ${immediate.night_n93_direct.arr_hm} (0m chůze).` : "."}`;
      } else if (verdictKey === "night_n93_walk") {
        headline = `ROZJEZD N93 (Z4) v ${winner.dep_hm} → Česká + pěšky`;
        reason = `Výstup na České + ${Math.round(walkCeskaMin)}m pěšky → cíl ${winner.arr_hm}${immediate.night_n93_direct ? ` · Nebo zůstaň v N93 přímo do ${immediate.night_n93_direct.arr_hm} (0m chůze).` : "."}`;
      } else {
        headline = `ROZJEZD N93 (Z4) v ${winner.dep_hm} PŘÍMO přes Hl. nádr.`;
        reason = `Bez chůze až na Nám. 28. října v ${winner.arr_hm} (${Math.round(winner.total_min)} min)${immediate.night_n99 ? ` (Česká + ${Math.round(walkCeskaMin)}m pěšky by byla ${immediate.night_n99.arr_hm})` : ""}.`;
      }
    }

    const stopAlert = isNight
      ? "Rozjezd N99 staví na Z2 (šalina), N93 na Z4 (bus +64 m) a noční 67 na Z6."
      : null;

    return {
      is_night: isNight,
      stop_alert: stopAlert,
      now_verdict: { winner: verdictKey, headline, reason, status, arr_hm: winner?.arr_hm || "--:--", total_min: winner?.total_min ?? null },
      immediate,
      options: listB.list.slice(0, 14),
      active_radar: this._buildRadar(trips, RET_ANCHOR, tNow),
    };
  }

  _predictOutboundTrips(nowDate, tNow) {
    const isWeekend = nowDate.getDay() === 0 || nowDate.getDay() === 6;
    const matched = this._matchDirTrips("out", OUT_FINALS, OUT_ANCHOR, nowDate, tNow);
    return matched.map(({ ct, ln, scAnchor, active, vehId, delayMin, lastName }) => {
      const { isPre15, isPeak, isDay, isEveEarly, isEvening } = this._regimeFlags(scAnchor, isWeekend);
      const stops = {};

      if (ln === 67 || ln === 3 || ln === 5 || ln === 9 || ln === 93) {
        const scN = ct.s.Nam28rijna;
        if (scN != null) {
          const naiveN = scN + delayMin * 60;
          let depN, boardN;
          if (ln === 67) {
            const pr67 = isPeak ? 6.0 : (isDay ? 4.5 : (isEveEarly ? 3.0 : 1.0));
            depN = active ? naiveN + 20 : scN + pr67 * 60;
            boardN = active ? Math.max(scN, naiveN - 15) : scN;
          } else if (ln === 93) {
            depN = active ? naiveN + 20 : scN + 1.0 * 60;
            boardN = active ? Math.max(scN, naiveN - 15) : scN;
          } else {
            depN = active ? naiveN + 20 : scN + (!isEvening ? 1.5 : 0.8) * 60;
            boardN = active ? Math.max(scN, naiveN - 15) : scN;
          }
          stops.Nam28rijna = { sched: scN, naive: naiveN, board: boardN, model: depN };

          for (const [role, scT] of Object.entries(ct.s)) {
            if (role === "Nam28rijna") continue;
            const naiveT = scT + delayMin * 60;
            let modelT;
            if (ln === 67 && role === "Skacelova") {
              const enroute = isPeak ? 2.5 : (isPre15 ? 1.5 : (isDay ? 0.5 : 0.0));
              modelT = depN + (scT - scN) + enroute * 60;
            } else if (ln === 93 && role === "Skacelova") {
              modelT = Math.max(scT + 30, depN + 18.5 * 60);
            } else if (ln === 93 && role === "Ceska") {
              modelT = depN + 11.5 * 60;
            } else {
              modelT = depN + (scT - scN) + (!isEvening ? 15 : 0);
            }
            stops[role] = { sched: scT, naive: naiveT, model: modelT };
          }
        }
      } else if (ln === 12 || ln === 99) {
        const scCe = ct.s.Ceska;
        if (scCe != null) {
          const naiveCe = scCe + delayMin * 60;
          const pr12 = isPeak ? 3.5 : (isDay ? 2.5 : (isEveEarly ? 1.5 : 0.8));
          const depCe = ln === 12
            ? (active ? naiveCe + 20 : scCe + pr12 * 60)
            : (active ? naiveCe + 20 : scCe + 0.3 * 60);
          stops.Ceska = { sched: scCe, naive: naiveCe, model: depCe };
          for (const [role, scT] of Object.entries(ct.s)) {
            if (role === "Ceska") continue;
            const naiveT = scT + delayMin * 60;
            if (ln === 99 && role === "Skacelova") {
              stops.Skacelova = { sched: scT, naive: naiveT, model: depCe + 7.0 * 60 };
            } else if (ln === 12 && role === "Skacelova") {
              stops.Skacelova = { sched: scT, naive: naiveT, model: depCe + Math.max(scT - scCe, (isDay || isPeak ? 11.5 : 11.0) * 60) };
            } else {
              stops[role] = { sched: scT, naive: naiveT, model: depCe + (scT - scCe) };
            }
          }
        }
      }

      return {
        trip_id: ct.id, line: ln, line_label: fmtLineLabel(ln), headsign: ct.h,
        veh_id: vehId, active, delay_min: delayMin, last_name: lastName, stops,
      };
    });
  }

  _evalOutTram(trips, trFeeder) {
    const ln = trFeeder.line;
    const spCe = trFeeder.stops.Ceska;
    const spKn = trFeeder.stops.Konecneho;
    const find12 = (role, ready) => {
      const cands = [];
      for (const t of trips) {
        if (t.line === 12 && t.stops[role]?.model >= ready) cands.push([t.stops[role].model, t]);
      }
      cands.sort((a, b) => a[0] - b[0]);
      return [cands[0] || null, cands[1] || null];
    };

    const hubs = [];
    const walkCe = ln === 3 ? WALK_OUT_L3_S : (ln === 5 ? WALK_OUT_L5_S : WALK_OUT_L9_S);
    if (spCe) hubs.push(["Ceska", "Česká", spCe.model, walkCe]);
    if (ln === 3 && spKn) hubs.push(["Konecneho", "Konečného nám. (0m)", spKn.model, 20]);

    const cands = [];
    for (const [role, lbl, arrT, walkS] of hubs) {
      const ready = arrT + walkS;
      const [first, backup] = find12(role, ready);
      if (!first) continue;
      const [dep12, tr12] = first;
      const waitM = Math.max(0, (dep12 - ready) / 60);
      if (waitM > 20) continue;
      const arrSk = tr12.stops.Skacelova.model;
      const bWait = backup ? (backup[0] - ready) / 60 : 99;
      const pref = arrSk + (ln === 3 ? 0 : 30);
      const isTight = waitM < 1.2;
      const hasBkp = bWait <= 7.5;
      const status = (waitM <= 5.5 && (!isTight || hasBkp)) ? "green" : (waitM <= 8.5 ? "yellow" : "red");
      cands.push([pref, arrSk, {
        hub_label: lbl, dep12_hm: fmtHm(dep12), wait_min: Number(waitM.toFixed(1)),
        backup_wait_min: Number(bWait.toFixed(1)), has_backup: Boolean(backup),
        arr_sec: arrSk, status, badge: ln === 3 ? "0m PŘESTUP → L12" : "ČESKÁ → L12",
      }]);
    }
    if (!cands.length) return null;
    cands.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return cands[0][2];
  }

  buildOutboundView(nowDate, tNow, walkToN28Min = 0, walkCeskaMin = 10) {
    const trips = this._predictOutboundTrips(nowDate, tNow);
    const readyN28 = tNow + walkToN28Min * 60;
    const readyCeWalk = tNow + (walkToN28Min + walkCeskaMin) * 60;

    const makeRow = (key, tr, depSec, boardSec, arrSec, walkMinTotal, chain, detail, status, badge, isNight, altNote = "") => {
      const waitM = Math.max(0, (depSec - readyN28) / 60);
      const leaveIn = (boardSec - tNow) / 60 - walkToN28Min;
      return {
        key, line: tr.line, line_label: tr.line_label,
        platform: OUT_PLATFORMS[tr.line] || "Nám. 28. října", headsign: tr.headsign,
        dep_hm: fmtHm(depSec), sched_hm: fmtHm(tr.stops[tr.line === 99 ? "Ceska" : "Nam28rijna"].sched),
        wait_sk_min: Number(waitM.toFixed(1)),
        leave_in_min: Number(leaveIn.toFixed(1)),
        leave_hm: fmtHm(tNow + leaveIn * 60),
        active: Boolean(tr.active), delay_min: Number(tr.delay_min.toFixed(1)), last_name: tr.last_name,
        arr_sec: Number(arrSec.toFixed(1)), arr_hm: fmtHm(arrSec),
        total_min: Number(((arrSec - tNow) / 60).toFixed(1)),
        walk_end_min: Number(walkMinTotal.toFixed(1)),
        chain, detail, alt_note: altNote, status, badge, is_night: isNight,
      };
    };

    const evalBuckets = (minBoard, maxDep) => {
      const b = { direct_67: [], tram_combo: [], walk_ceska_12: [], night_n93: [], night_walk_n99: [], list: [] };
      const candsN28 = trips
        .filter((t) => (t.line === 67 || t.line === 3 || t.line === 5 || t.line === 9 || t.line === 93) && t.stops.Nam28rijna && t.stops.Nam28rijna.board >= minBoard && t.stops.Nam28rijna.model <= maxDep)
        .sort((x, y) => x.stops.Nam28rijna.model - y.stops.Nam28rijna.model);

      for (const tr of candsN28) {
        const spN = tr.stops.Nam28rijna;
        if (tr.line === 67 && tr.stops.Skacelova) {
          const arr = tr.stops.Skacelova.model;
          const wM = Math.max(0, (spN.model - readyN28) / 60);
          const row = makeRow("direct_67", tr, spN.model, spN.board, arr, 0, `L67 (${fmtHm(spN.model)} · Z3) → Skácelova`, `Přímo bez přestupu · jízda ~${Math.round((arr - spN.model) / 60)}m`, wM <= 6 ? "green" : (wM <= 14 ? "yellow" : "red"), "PŘÍMO 0m CHŮZE", false);
          b.direct_67.push(row); b.list.push(row);
        } else if (tr.line === 3 || tr.line === 5 || tr.line === 9) {
          const conn = this._evalOutTram(trips, tr);
          if (!conn) continue;
          const bkpTxt = conn.has_backup ? ` · další L12 za ${conn.backup_wait_min.toFixed(1)}m` : "";
          const row = makeRow("tram_combo", tr, spN.model, spN.board, conn.arr_sec, 0, `${tr.line_label} (${fmtHm(spN.model)} · Z2) → ${conn.hub_label} → L12 (${conn.dep12_hm})`, `Přestup ${conn.hub_label}: čekání ~${conn.wait_min.toFixed(1)}m${bkpTxt}`, conn.status, conn.badge, false);
          b.tram_combo.push(row); b.list.push(row);
        } else if (tr.line === 93 && tr.stops.Skacelova) {
          const arr = tr.stops.Skacelova.model;
          const ceStr = tr.stops.Ceska ? ` · Česká v ${fmtHm(tr.stops.Ceska.model)}` : "";
          const row = makeRow("night_n93", tr, spN.model, spN.board, arr, 0, `N93 (${fmtHm(spN.model)} · Z2) → Hl. nádr. → Skácelova`, `Přímý rozjezd bez chůze${ceStr}`, "green", "NOČNÍ PŘÍMO 0m CHŮZE", true);
          b.night_n93.push(row); b.list.push(row);
        }
      }

      // Walk to Česká -> L12 (day) or N99 (night)
      const c12 = trips.filter((t) => t.line === 12 && t.stops.Ceska && t.stops.Skacelova && t.stops.Ceska.model >= readyCeWalk && t.stops.Ceska.model <= readyCeWalk + 65 * 60)
        .sort((x, y) => x.stops.Ceska.model - y.stops.Ceska.model);
      if (c12.length) {
        const t12 = c12[0];
        const row = {
          key: "walk_ceska_12", line: 12, line_label: "L12", platform: "Česká Z4", headsign: t12.headsign,
          dep_hm: fmtHm(t12.stops.Ceska.model), sched_hm: fmtHm(t12.stops.Ceska.sched),
          wait_sk_min: 0, leave_in_min: 0, leave_hm: fmtHm(tNow),
          active: Boolean(t12.active), delay_min: Number(t12.delay_min.toFixed(1)), last_name: t12.last_name,
          arr_sec: Number(t12.stops.Skacelova.model.toFixed(1)), arr_hm: fmtHm(t12.stops.Skacelova.model),
          total_min: Number(((t12.stops.Skacelova.model - tNow) / 60).toFixed(1)),
          walk_end_min: Number(walkCeskaMin.toFixed(1)),
          chain: `Pěšky ${Math.round(walkCeskaMin)}m na Českou → L12 (${fmtHm(t12.stops.Ceska.model)})`,
          detail: "Záložní varianta pěšky na Českou", alt_note: "", status: "yellow", badge: `PĚŠKY ${Math.round(walkCeskaMin)}m`, is_night: false,
        };
        b.walk_ceska_12.push(row);
      }

      const c99 = trips.filter((t) => t.line === 99 && t.stops.Ceska && t.stops.Skacelova && t.stops.Ceska.model >= readyCeWalk - 15 && t.stops.Ceska.model <= readyCeWalk + 110 * 60)
        .sort((x, y) => x.stops.Ceska.model - y.stops.Ceska.model);
      for (const t99 of c99) {
        const depCe = t99.stops.Ceska.model;
        const arrSk = t99.stops.Skacelova.model;
        const leaveIn = (t99.stops.Ceska.sched - tNow) / 60 - walkToN28Min - walkCeskaMin;
        const row = {
          key: "night_walk_n99", line: 99, line_label: "N99", platform: "Česká Z4", headsign: t99.headsign,
          dep_hm: fmtHm(depCe), sched_hm: fmtHm(t99.stops.Ceska.sched),
          wait_sk_min: Number(Math.max(0, (depCe - readyCeWalk) / 60).toFixed(1)),
          leave_in_min: Number(leaveIn.toFixed(1)), leave_hm: fmtHm(tNow + leaveIn * 60),
          active: Boolean(t99.active), delay_min: Number(t99.delay_min.toFixed(1)), last_name: t99.last_name,
          arr_sec: Number(arrSk.toFixed(1)), arr_hm: fmtHm(arrSk),
          total_min: Number(((arrSk - tNow) / 60).toFixed(1)),
          walk_end_min: Number(walkCeskaMin.toFixed(1)),
          chain: `Pěšky ${Math.round(walkCeskaMin)}m na Českou → N99 (${fmtHm(depCe)}) → Skácelova`,
          detail: "Noční rozjezd z České (směr Technologický park)", alt_note: "",
          status: "green", badge: `PĚŠKY + N99`, is_night: true,
        };
        b.night_walk_n99.push(row);
        if (!b.night_n93.length) b.list.push(row);
      }
      return b;
    };

    const immB = evalBuckets(readyN28 - 15, readyN28 + 110 * 60);
    const listB = evalBuckets(readyN28 - 60, readyN28 + 95 * 60);
    const immediate = {
      direct_67: immB.direct_67[0] || null,
      tram_combo: immB.tram_combo[0] || null,
      walk_ceska_12: immB.walk_ceska_12[0] || null,
      night_n93: immB.night_n93[0] || null,
      night_walk_n99: immB.night_walk_n99[0] || null,
    };

    const scoreOpt = (o) => o.arr_sec - (o.key === "direct_67" || o.key === "night_n93" ? 90 : 0) + o.walk_end_min * 0.01;
    const winner = Object.values(immediate).filter(Boolean).sort((a, b) => scoreOpt(a) - scoreOpt(b))[0] || null;
    const isNight = Boolean(winner && winner.is_night);

    let verdictKey = "none", headline = "Žádné blízké spoje z Nám. 28. října", reason = "V příštích ~2 hodinách nejede žádný vhodný spoj.", status = "yellow";
    if (winner) {
      verdictKey = winner.key;
      status = winner.status;
      if (verdictKey === "direct_67") {
        headline = `PŘÍMO L67 (Z3) v ${winner.dep_hm}`;
        reason = `Skácelova kolem ${winner.arr_hm} (${Math.round(winner.total_min)} min, bez přestupu)${immediate.tram_combo ? ` · Šalina+L12 by dojela v ${immediate.tram_combo.arr_hm}.` : "."}`;
      } else if (verdictKey === "tram_combo") {
        headline = winner.chain;
        reason = `Skácelova kolem ${winner.arr_hm} (${Math.round(winner.total_min)} min)${immediate.direct_67 ? ` · L67 (Z3) v ${immediate.direct_67.dep_hm} by dojela v ${immediate.direct_67.arr_hm}.` : "."}`;
      } else if (verdictKey === "night_n93") {
        headline = `ROZJEZD N93 (Z2) v ${winner.dep_hm} PŘÍMO`;
        reason = `Bez chůze až na Skácelovu v ${winner.arr_hm} (${Math.round(winner.total_min)} min)${immediate.night_walk_n99 ? ` · Nebo pěšky na Českou na N99 (${immediate.night_walk_n99.dep_hm}) → ${immediate.night_walk_n99.arr_hm}.` : "."}`;
      } else if (verdictKey === "night_walk_n99") {
        headline = `PĚŠKY NA ČESKOU → N99 (${winner.dep_hm})`;
        reason = `Odjezd z České Z4 v ${winner.dep_hm} → Skácelova v ${winner.arr_hm}${immediate.night_n93 ? ` · Přímá N93 z Z2 jede v ${immediate.night_n93.dep_hm}.` : "."}`;
      } else {
        headline = winner.chain;
        reason = `Skácelova kolem ${winner.arr_hm} (${Math.round(winner.total_min)} min).`;
      }
    }

    const stopAlert = (!isNight && immediate.direct_67 && immediate.tram_combo)
      ? "Pozor na Nám. 28. října: bus 67 (Z3) a šaliny 3/5/9 (Z2) jsou od sebe 100 m (~1,2 min) — mrkni před křižovatkou."
      : (isNight ? "Noční N93 staví přímo na Z2 (zastávka šalin směr Česká)." : null);

    return {
      is_night: isNight,
      stop_alert: stopAlert,
      now_verdict: { winner: verdictKey, headline, reason, status, arr_hm: winner?.arr_hm || "--:--", total_min: winner?.total_min ?? null },
      immediate,
      options: listB.list.slice(0, 14),
      active_radar: this._buildRadar(trips, OUT_ANCHOR, tNow),
    };
  }

  _buildRadar(trips, anchorMap, tNow) {
    return trips
      .filter((t) => t.active && t.stops[anchorMap[t.line]])
      .map((t) => {
        const sp = t.stops[anchorMap[t.line]];
        return {
          line: t.line,
          line_label: t.line_label,
          veh_id: t.veh_id,
          delay_min: Number(t.delay_min.toFixed(1)),
          last_name: t.last_name,
          headsign: t.headsign,
          stop_role: anchorMap[t.line],
          eta_min: Number(((sp.model - tNow) / 60).toFixed(1)),
        };
      })
      .filter((r) => r.eta_min >= -5 && r.eta_min <= 55)
      .sort((a, b) => a.eta_min - b.eta_min || a.line - b.line)
      .slice(0, 20);
  }

  buildState(prefs = {}, nowOverride = null) {
    const now = nowOverride instanceof Date ? nowOverride : new Date();
    const tNow = secOfDay(now);
    const walkToSk = Number(prefs.walkToSkMin ?? 0);
    const walkToN28 = Number(prefs.walkToN28Min ?? 0);
    const walkCeska = Number(prefs.walkCeskaMin ?? 10);

    return {
      meta: {
        obs_hm: fmtHmFloor(tNow),
        ws_state: this.wsCount > 0 ? "live" : this.wsState,
        ws_count: this.wsCount,
      },
      schedule_info: {
        valid_from: this.scheduleData?.valid_from || "--",
        valid_until: this.scheduleData?.valid_until || "--",
      },
      return_view: this.buildReturnView(now, tNow, walkToSk, walkCeska),
      outbound_view: this.buildOutboundView(now, tNow, walkToN28, walkCeska),
    };
  }
}
