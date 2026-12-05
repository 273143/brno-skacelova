#!/usr/bin/env python3
"""Stdlib-only GTFS -> compact bidirectional schedule.json builder for Náměstí 28. října ↔ Skácelova."""
from __future__ import annotations

import argparse
import csv
import datetime as dt_mod
import io
import json
import os
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path

GTFS_ZIP_URL = "https://kordis-jmk.cz/gtfs/gtfs.zip"

TARGET_LINES = {3, 5, 9, 12, 67, 93, 99}

KEY_NODES: dict[int, str] = {
    1567: "Skacelova",
    1262: "Konecneho",
    1073: "Ceska",
    1146: "HlavniNadrazi",
    1418: "Nam28rijna",
}

RET_ANCHORS: dict[int, tuple[int, int]] = {
    67: (1567, 1418),
    12: (1567, 1073),
    3: (1262, 1418),
    5: (1073, 1418),
    9: (1073, 1418),
    93: (1567, 1418),
    99: (1567, 1073),
}

RET_ARR_ROLES = {
    (67, "Nam28rijna"),
    (12, "Konecneho"),
    (12, "Ceska"),
    (3, "Nam28rijna"),
    (5, "Nam28rijna"),
    (9, "Nam28rijna"),
    (93, "Ceska"),
    (93, "Nam28rijna"),
    (99, "Ceska"),
}

OUT_ANCHORS: dict[int, tuple[int, int]] = {
    67: (1418, 1567),
    3: (1418, 1262),
    5: (1418, 1073),
    9: (1418, 1073),
    12: (1073, 1567),
    93: (1418, 1567),
    99: (1073, 1567),
}

OUT_ARR_ROLES = {
    (67, "Skacelova"),
    (3, "Ceska"),
    (3, "Konecneho"),
    (5, "Ceska"),
    (9, "Ceska"),
    (12, "Skacelova"),
    (93, "Skacelova"),
    (99, "Skacelova"),
}


def parse_line(short: str) -> int | None:
    s = short.strip()
    if s == "N93":
        return 93
    if s == "N99":
        return 99
    if s.isdigit():
        val = int(s)
        return val if val in TARGET_LINES else None
    return None


def t2sec(t: str) -> int:
    h, m, s = map(int, t.split(":"))
    return h * 3600 + m * 60 + s


def stop_node(sid: str) -> int:
    if not sid.startswith("U"):
        return -1
    digits = []
    for ch in sid[1:]:
        if ch.isdigit():
            digits.append(ch)
        else:
            break
    return int("".join(digits)) if digits else -1


def active_services(
    cal_rows: list[dict[str, str]],
    exc_rows: list[dict[str, str]],
    d: dt_mod.date,
) -> set[str]:
    d8 = d.strftime("%Y%m%d")
    dow = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"][d.weekday()]
    sids = {
        r["service_id"]
        for r in cal_rows
        if r.get(dow) == "1" and r["start_date"] <= d8 <= r["end_date"]
    }
    for r in exc_rows:
        if r["date"] == d8:
            if r["exception_type"] == "1":
                sids.add(r["service_id"])
            elif r["exception_type"] == "2":
                sids.discard(r["service_id"])
    return sids


def extract_entry(
    ln: int,
    tid: str,
    headsign: str,
    seq: list[tuple[int, str, int, int]],
    anchors: dict[int, tuple[int, int]],
    arr_roles: set[tuple[int, str]],
    t_min_s: int = 0,
    t_max_s: int = 26 * 3600,
) -> dict | None:
    if ln not in anchors:
        return None
    nodes = [stop_node(s[1]) for s in seq]
    a0, a1 = anchors[ln]
    if a0 not in nodes or a1 not in nodes:
        return None
    i0 = nodes.index(a0)
    i1 = next((k for k in range(i0 + 1, len(nodes)) if nodes[k] == a1), None)
    if i1 is None or (i1 - i0) > 35:
        return None

    sched: dict[str, int] = {}
    for k in range(i0, i1 + 1):
        _sq, _sid, arr_s, dep_s = seq[k]
        nd = nodes[k]
        if nd in KEY_NODES:
            role = KEY_NODES[nd]
            if role not in sched:
                sched[role] = arr_s if (ln, role) in arr_roles else dep_s

    anchor_t = seq[i0][3]
    if not (t_min_s <= anchor_t <= t_max_s):
        return None
    return {
        "id": tid,
        "l": ln,
        "h": headsign,
        "s": sched,
        "_a": anchor_t,
    }


def download_gtfs(dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".zip.tmp")
    req = urllib.request.Request(GTFS_ZIP_URL, headers={"User-Agent": "BrnoSkacelovaPWA/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = resp.read()
    tmp.write_bytes(data)
    with zipfile.ZipFile(tmp) as zf:
        if "stops.txt" not in zf.namelist() or "stop_times.txt" not in zf.namelist():
            tmp.unlink(missing_ok=True)
            raise RuntimeError("Downloaded gtfs.zip missing required files")
    tmp.replace(dest)
    return dest


def build_schedule(gtfs_path: Path, out_path: Path, days: int = 28) -> Path:
    today = dt_mod.datetime.now(dt_mod.timezone(dt_mod.timedelta(hours=1))).date()
    day_list = [today + dt_mod.timedelta(days=offset) for offset in range(days)]

    with zipfile.ZipFile(gtfs_path) as zf:
        node_names: dict[int, str] = {}
        with zf.open("stops.txt") as f:
            for r in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig")):
                nd = stop_node(r["stop_id"])
                if nd > 0:
                    node_names[nd] = r["stop_name"]

        routes: dict[str, int] = {}
        with zf.open("routes.txt") as f:
            for r in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig")):
                ln = parse_line(r["route_short_name"])
                if ln is not None:
                    routes[r["route_id"]] = ln

        cal_rows = list(csv.DictReader(io.TextIOWrapper(zf.open("calendar.txt"), encoding="utf-8-sig")))
        exc_rows = (
            list(csv.DictReader(io.TextIOWrapper(zf.open("calendar_dates.txt"), encoding="utf-8-sig")))
            if "calendar_dates.txt" in zf.namelist()
            else []
        )

        cal_max = max((r["end_date"] for r in cal_rows), default=today.strftime("%Y%m%d"))
        active_by_date: dict[dt_mod.date, set[str]] = {}
        all_active: set[str] = set()
        for d in day_list:
            sids = active_services(cal_rows, exc_rows, d)
            active_by_date[d] = sids
            all_active |= sids

        trips: dict[str, dict] = {}
        with zf.open("trips.txt") as f:
            for r in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig")):
                if r["route_id"] in routes and r["service_id"] in all_active:
                    trips[r["trip_id"]] = {
                        "trip_id": r["trip_id"],
                        "service_id": r["service_id"],
                        "line": routes[r["route_id"]],
                        "headsign": r["trip_headsign"],
                    }

        trip_stops: dict[str, list[tuple[int, str, int, int]]] = defaultdict(list)
        with zf.open("stop_times.txt") as f:
            for r in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig")):
                tid = r["trip_id"]
                if tid in trips:
                    trip_stops[tid].append(
                        (int(r["stop_sequence"]), r["stop_id"], t2sec(r["arrival_time"]), t2sec(r["departure_time"]))
                    )

    ret_by_sid: dict[str, list[dict]] = defaultdict(list)
    out_by_sid: dict[str, list[dict]] = defaultdict(list)
    trip_stops_compact: dict[str, tuple[tuple[int, int], ...]] = {}
    used_sids: set[str] = set()

    for tid, info in trips.items():
        seq = sorted(trip_stops[tid])
        if not seq:
            continue
        ln = info["line"]
        ret_e = extract_entry(ln, tid, info["headsign"], seq, RET_ANCHORS, RET_ARR_ROLES)
        out_e = extract_entry(ln, tid, info["headsign"], seq, OUT_ANCHORS, OUT_ARR_ROLES)
        if ret_e is not None:
            ret_by_sid[info["service_id"]].append(ret_e)
            used_sids.add(info["service_id"])
        if out_e is not None:
            out_by_sid[info["service_id"]].append(out_e)
            used_sids.add(info["service_id"])
        if ret_e is not None or out_e is not None:
            trip_stops_compact[tid] = tuple((stop_node(s[1]), s[3]) for s in seq if stop_node(s[1]) > 0)

    # Canonicalize identical trips across different weekly service_ids so identical schedules share groups & stops_by_id
    canon_to_short: dict[tuple, str] = {}
    stops_by_short: dict[str, list[list[int]]] = {}

    def _canon_item(x: dict) -> tuple[str, dict]:
        stp = trip_stops_compact.get(x["id"], ())
        ckey = (x["l"], x["h"], tuple(sorted(x["s"].items())), stp)
        sid_short = canon_to_short.get(ckey)
        if sid_short is None:
            sid_short = f"t{len(canon_to_short)}"
            canon_to_short[ckey] = sid_short
            stops_by_short[sid_short] = [[a, b] for a, b in stp]
        return sid_short, {"id": sid_short, "l": x["l"], "h": x["h"], "s": x["s"], "_a": x["_a"]}

    content_to_gid: dict[tuple, str] = {}
    groups: dict[str, dict[str, list[dict]]] = {}
    date_to_group: dict[str, str] = {}
    profile_groups: dict[str, str] = {}

    for d in day_list:
        sig = active_by_date[d] & used_sids
        if not sig:
            continue
        ret_raw = [x for sid in sig for x in ret_by_sid.get(sid, [])]
        out_raw = [x for sid in sig for x in out_by_sid.get(sid, [])]
        if len(ret_raw) < 20 or len(out_raw) < 20:
            continue

        ret_raw.sort(key=lambda x: (x["l"], x["_a"]))
        out_raw.sort(key=lambda x: (x["l"], x["_a"]))
        ret_canon = [_canon_item(x) for x in ret_raw]
        out_canon = [_canon_item(x) for x in out_raw]
        csig = (tuple(k for k, _ in ret_canon), tuple(k for k, _ in out_canon))

        gid = content_to_gid.get(csig)
        if gid is None:
            gid = f"g{len(content_to_gid)}"
            content_to_gid[csig] = gid
            groups[gid] = {
                "ret": [{"id": obj["id"], "l": obj["l"], "h": obj["h"], "s": obj["s"]} for _, obj in ret_canon],
                "out": [{"id": obj["id"], "l": obj["l"], "h": obj["h"], "s": obj["s"]} for _, obj in out_canon],
            }

        date_to_group[d.isoformat()] = gid
        wd = d.weekday()
        if wd < 5 and "weekday" not in profile_groups:
            profile_groups["weekday"] = gid
        elif wd == 5 and "saturday" not in profile_groups:
            profile_groups["saturday"] = gid
        elif wd == 6 and "sunday" not in profile_groups:
            profile_groups["sunday"] = gid

    referenced_ids = set()
    for g in groups.values():
        for lst in (g["ret"], g["out"]):
            for item in lst:
                referenced_ids.add(item["id"])

    stops_by_id = {sid_s: stops_by_short[sid_s] for sid_s in referenced_ids if sid_s in stops_by_short}
    used_nodes = {pair[0] for pairs in stops_by_id.values() for pair in pairs}
    used_node_names = {str(nd): node_names[nd] for nd in sorted(used_nodes) if nd in node_names}

    dates_sorted = sorted(date_to_group.keys())
    cal_max_iso = f"{cal_max[:4]}-{cal_max[4:6]}-{cal_max[6:8]}" if len(cal_max) == 8 else (dates_sorted[-1] if dates_sorted else "")
    payload = {
        "generated_iso": dt_mod.datetime.now(dt_mod.timezone.utc).isoformat(timespec="seconds"),
        "valid_from": dates_sorted[0] if dates_sorted else today.isoformat(),
        "valid_until": min(dates_sorted[-1], cal_max_iso) if dates_sorted else today.isoformat(),
        "date_to_group": date_to_group,
        "profile_groups": profile_groups,
        "groups": groups,
        "stops_by_id": stops_by_id,
        "node_names": used_node_names,
    }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(out_path)
    return out_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Build standalone schedule.json for Nám. 28. října ↔ Skácelova")
    parser.add_argument("--gtfs", type=Path, default=None, help="Path to local gtfs.zip (downloads fresh if omitted)")
    parser.add_argument("--out", type=Path, default=Path("schedule.json"), help="Output schedule.json path")
    parser.add_argument("--days", type=int, default=28, help="Number of days ahead to include")
    args = parser.parse_args()

    tmp_zip: Path | None = None
    gtfs_path = args.gtfs
    if gtfs_path is None or not gtfs_path.exists():
        tmp_dir = Path(os.environ.get("TMPDIR", "/tmp"))
        tmp_zip = tmp_dir / "brno_skacelova_gtfs.zip"
        gtfs_path = download_gtfs(tmp_zip)

    try:
        out = build_schedule(gtfs_path, args.out, days=args.days)
        print(f"Wrote {out} ({out.stat().st_size} bytes)")
    finally:
        if tmp_zip is not None and tmp_zip.exists():
            tmp_zip.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
