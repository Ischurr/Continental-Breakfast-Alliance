"""
Season stats from the official MLB Stats API, shaped like FanGraphs leaderboards.

This replaces pybaseball's FanGraphs leaderboards, which returned nothing for
2026 without raising, so projections were silently built on older seasons.

Every row carries `mlbam_id`. `IDfg` comes from the Chadwick register; players
it has no FanGraphs ID for (mostly recent debuts) get the synthetic ID
`-mlbam_id`, which is stable across seasons and can't collide with a real one.
"""

import time
import unicodedata
from typing import Dict

import pandas as pd

from .config import MLB_TEAM_ID_TO_ABBREV, SCORING

STATS_URL = "https://statsapi.mlb.com/api/v1/stats"

HITTING_COLS = {
    "G": "gamesPlayed", "PA": "plateAppearances", "AB": "atBats", "H": "hits",
    "2B": "doubles", "3B": "triples", "HR": "homeRuns", "R": "runs",
    "RBI": "rbi", "BB": "baseOnBalls", "SO": "strikeOuts", "HBP": "hitByPitch",
    "SB": "stolenBases", "CS": "caughtStealing", "GDP": "groundIntoDoublePlay",
}
PITCHING_COLS = {
    "G": "gamesPlayed", "GS": "gamesStarted", "W": "wins", "L": "losses",
    "SV": "saves", "BS": "blownSaves", "HLD": "holds", "H": "hits", "ER": "earnedRuns",
    "HR": "homeRuns", "BB": "baseOnBalls", "SO": "strikeOuts",
}


def ascii_name(name: str) -> str:
    """'José Ramírez' → 'Jose Ramirez' (FanGraphs and ESPN names are unaccented)."""
    text = unicodedata.normalize("NFD", str(name))
    return text.encode("ascii", "ignore").decode().strip()


def parse_ip(ip) -> float:
    """Baseball innings notation: '47.1' → 47⅓."""
    whole, _, frac = str(ip or "0").partition(".")
    return float(whole or 0) + int(frac or 0) / 3.0


def season_points(df: pd.DataFrame, group: str) -> pd.Series:
    """Fantasy points under the CBA league scoring in config.SCORING."""
    if group == "hitting":
        weights = {
            "2B": "double", "3B": "triple", "HR": "hr", "R": "r", "RBI": "rbi",
            "BB": "bb", "SO": "k", "SB": "sb", "CS": "cs", "GDP": "gidp", "HBP": "hbp",
        }
        points = (df["H"] - df["2B"] - df["3B"] - df["HR"]) * SCORING["single"]
    else:
        weights = {
            "H": "ha", "ER": "er", "BB": "bba", "SO": "kp", "W": "w", "L": "l",
            "SV": "sv", "BS": "bs", "HLD": "hd", "QS": "qs",
        }
        points = df["IP"] * SCORING["ip"]
    for col, event in weights.items():
        points = points + df[col] * SCORING[event]
    return points


def steamer_by_id(projections: pd.DataFrame, column: str) -> Dict[int, float]:
    """Steamer `column` keyed by IDfg, plus `-xMLBAMID` to match synthetic IDs."""
    values = pd.to_numeric(projections[column], errors="coerce")
    result: Dict[int, float] = {}
    for id_col, sign in (("playerid", 1), ("xMLBAMID", -1)):
        if id_col not in projections.columns:
            continue
        ids = pd.to_numeric(projections[id_col], errors="coerce")
        known = ids.notna() & values.notna()
        result.update(zip(sign * ids[known].astype(int), values[known].astype(float)))
    return result


def _fetch_splits(stats: str, season: int, group: str) -> list:
    import requests

    splits: list = []
    while True:
        params = {
            "stats": stats, "group": group, "season": season, "sportId": 1,
            "gameType": "R", "playerPool": "All", "limit": 1000, "offset": len(splits),
        }
        for attempt in range(3):
            try:
                resp = requests.get(STATS_URL, params=params, timeout=30)
                resp.raise_for_status()
                break
            except requests.RequestException:
                if attempt == 2:
                    raise
                time.sleep(3)
        block = (resp.json().get("stats") or [{}])[0]
        page = block.get("splits", [])
        splits.extend(page)
        if not page or len(splits) >= block.get("totalSplits", 0):
            return splits


def fetch_season_stats(season: int, group: str, mlbam_to_fg: Dict[int, int]) -> pd.DataFrame:
    """Season totals for `group` ('hitting' or 'pitching'), one row per player.

    Raises if the API is unreachable; returns an empty frame if the season has
    no games yet.
    """
    columns = HITTING_COLS if group == "hitting" else PITCHING_COLS
    rows = []
    for split in _fetch_splits("season", season, group):
        stat = split.get("stat", {})
        mlbam_id = int(split["player"]["id"])
        fgid = mlbam_to_fg.get(mlbam_id, 0)
        row = {
            "mlbam_id": mlbam_id,
            "IDfg": fgid if fgid > 0 else -mlbam_id,
            "Name": ascii_name(split["player"]["fullName"]),
            "Team": MLB_TEAM_ID_TO_ABBREV.get(split.get("team", {}).get("id"), "- - -"),
        }
        row.update({col: int(stat.get(key) or 0) for col, key in columns.items()})
        if group == "pitching":
            row["IP"] = parse_ip(stat.get("inningsPitched"))
        rows.append(row)
    if not rows:
        return pd.DataFrame()

    # One row per player: a traded player's combined line has the most games.
    df = (pd.DataFrame(rows)
          .sort_values("G", ascending=False, kind="stable")
          .drop_duplicates("mlbam_id")
          .reset_index(drop=True))

    if group == "pitching":
        # Quality starts are only in the advanced split.
        quality_starts: Dict[int, int] = {}
        for split in _fetch_splits("seasonAdvanced", season, group):
            pid = int(split["player"]["id"])
            qs = int(split.get("stat", {}).get("qualityStarts") or 0)
            quality_starts[pid] = max(qs, quality_starts.get(pid, 0))
        df["QS"] = df["mlbam_id"].map(quality_starts).fillna(0).astype(int)
    return df
