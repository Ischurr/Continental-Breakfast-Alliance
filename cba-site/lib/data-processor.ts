import { SeasonData, AllTimeStandings, Matchup } from './types';
import { normalizeName } from './suggested-moves';
import season2022 from '../data/historical/2022.json';
import season2023 from '../data/historical/2023.json';
import season2024 from '../data/historical/2024.json';
import season2025 from '../data/historical/2025.json';
import season2026raw from '../data/current/2026.json';
import projections2026 from '../data/projections/2026.json';
import projections2027 from '../data/projections/2027.json';
import keeperOverrides from '../data/keeper-overrides.json';
import historicalKeeperOverrides from '../data/historical-keeper-overrides.json';

// Strip bad preseason data: if no games have been played, clear playoffTeams
const totalGames2026 = (season2026raw as SeasonData).standings.reduce(
  (sum, s) => sum + s.wins + s.losses, 0
);
const season2026: SeasonData = {
  ...(season2026raw as SeasonData),
  playoffTeams: totalGames2026 > 0 ? (season2026raw as SeasonData).playoffTeams : [],
  loserBracket: totalGames2026 > 0 ? (season2026raw as SeasonData).loserBracket : [],
};

// Teams that replaced previous franchises mid-history.
// Only count their stats from this year onward for all-time records.
const TEAM_JOIN_YEAR: Record<number, number> = {
  10: 2025, // Banshees replaced Dinwiddie Dinos; only count from 2025
};

export function getAllSeasons(): SeasonData[] {
  return [season2022, season2023, season2024, season2025, season2026] as SeasonData[];
}

// Count unique players ever rostered by a team across all completed seasons.
// Each player is counted once regardless of how many seasons they appeared.
// Respects TEAM_JOIN_YEAR so replacement franchises only count from their start year.
export function getTotalUniquePlayersEmployed(teamId: number): number {
  const seen = new Set<string>();
  const joinYear = TEAM_JOIN_YEAR[teamId];
  for (const season of getAllSeasons()) {
    if (joinYear !== undefined && season.year < joinYear) continue;
    const roster = season.rosters?.find(r => r.teamId === teamId);
    if (!roster) continue;
    for (const player of roster.players) {
      if (player.playerId) seen.add(player.playerId);
    }
  }
  return seen.size;
}

// Historical seasons only (completed, with real standings) — used for all-time stats
export function getCompletedSeasons(): SeasonData[] {
  return getAllSeasons().filter(s =>
    s.standings.reduce((sum, st) => sum + st.wins + st.losses, 0) > 0
  );
}

function teamCountsInSeason(teamId: number, year: number): boolean {
  const joinYear = TEAM_JOIN_YEAR[teamId];
  return joinYear === undefined || year >= joinYear;
}

export function getSeasonByYear(year: number): SeasonData | undefined {
  return getAllSeasons().find(s => s.year === year);
}

// Returns the season to display as "current".
// On/after March 9: switch to the new year's season if it exists in data.
// Before March 9: use the most recently completed season.
export function getCurrentSeason(): SeasonData {
  const all = getAllSeasons();
  const today = new Date();
  const SEASON_CUTOVER_MONTH = 3; // March
  const SEASON_CUTOVER_DAY = 9;
  const marchCutover = new Date(today.getFullYear(), SEASON_CUTOVER_MONTH - 1, SEASON_CUTOVER_DAY); // March 9 (month is 0-indexed)

  if (today >= marchCutover) {
    const thisSeason = all.find(s => s.year === today.getFullYear());
    if (thisSeason) return thisSeason;
  }

  const completed = getCompletedSeasons();
  if (completed.length > 0) return completed[completed.length - 1];
  return all[all.length - 1];
}

export function calculateAllTimeStandings(): AllTimeStandings[] {
  const seasons = getCompletedSeasons();
  const teamStats = new Map<number, AllTimeStandings>();

  seasons.forEach((season) => {
    // Sort standings by wins descending to determine finish order
    const sortedStandings = [...season.standings].sort(
      (a, b) => b.wins - a.wins || b.pointsFor - a.pointsFor
    );

    sortedStandings.forEach((standing, index) => {
      const teamId = standing.teamId;
      if (!teamCountsInSeason(teamId, season.year)) return;

      if (!teamStats.has(teamId)) {
        teamStats.set(teamId, {
          teamId,
          totalWins: 0,
          totalLosses: 0,
          totalTies: 0,
          championships: 0,
          playoffAppearances: 0,
          loserBracketAppearances: 0,
          totalPointsFor: 0,
          totalPointsAgainst: 0,
          averageFinish: 0,
          bestFinish: 100,
          worstFinish: 0,
          totalExpectedWins: 0,
          totalExpectedLosses: 0,
        });
      }

      const stats = teamStats.get(teamId)!;
      stats.totalWins += standing.wins;
      stats.totalLosses += standing.losses;
      stats.totalTies += standing.ties;
      // PF/PA accumulated from matchups below (regular season only)

      const finish = index + 1;
      if (finish < stats.bestFinish) stats.bestFinish = finish;
      if (finish > stats.worstFinish) stats.worstFinish = finish;

      const effectiveChampion = season.year === 2023 ? 4 : season.champion;
      if (effectiveChampion === teamId) stats.championships++;
      if (season.playoffTeams.includes(teamId)) stats.playoffAppearances++;
      if (season.loserBracket.includes(teamId)) stats.loserBracketAppearances++;
    });
  });

  // Calculate average finish
  teamStats.forEach((stats, teamId) => {
    let totalFinish = 0;
    let seasonCount = 0;

    getCompletedSeasons().forEach((season) => {
      if (!teamCountsInSeason(teamId, season.year)) return;
      const sortedStandings = [...season.standings].sort(
        (a, b) => b.wins - a.wins || b.pointsFor - a.pointsFor
      );
      const index = sortedStandings.findIndex(s => s.teamId === teamId);
      if (index !== -1) {
        totalFinish += index + 1;
        seasonCount++;
      }
    });

    stats.averageFinish = seasonCount > 0 ? totalFinish / seasonCount : 0;
  });

  // Compute all-time PF/PA and expected W-L from regular-season matchups only
  seasons.forEach((season) => {
    // Regular season length = max W+L across standings (playoff weeks don't count toward W/L)
    const regularSeasonWeeks = Math.max(...season.standings.map(s => s.wins + s.losses));

    // Group completed matchups by week, excluding playoff weeks
    const byWeek = new Map<number, Matchup[]>();
    for (const m of season.matchups) {
      if (m.winner === undefined) continue;
      if (m.week > regularSeasonWeeks) continue;
      const arr = byWeek.get(m.week) ?? [];
      arr.push(m);
      byWeek.set(m.week, arr);
    }

    byWeek.forEach((weekMatchups) => {
      const scores = weekMatchups.flatMap(m => [m.home.totalPoints, m.away.totalPoints]);
      const sorted = [...scores].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 === 0
        ? (sorted[mid - 1] + sorted[mid]) / 2
        : sorted[mid];

      for (const m of weekMatchups) {
        const homeStat = teamStats.get(m.home.teamId);
        const awayStat = teamStats.get(m.away.teamId);

        if (homeStat) {
          homeStat.totalPointsFor += m.home.totalPoints;
          homeStat.totalPointsAgainst += m.away.totalPoints;
          if (m.home.totalPoints >= median) homeStat.totalExpectedWins++;
          else homeStat.totalExpectedLosses++;
        }
        if (awayStat) {
          awayStat.totalPointsFor += m.away.totalPoints;
          awayStat.totalPointsAgainst += m.home.totalPoints;
          if (m.away.totalPoints >= median) awayStat.totalExpectedWins++;
          else awayStat.totalExpectedLosses++;
        }
      }
    });
  });

  return Array.from(teamStats.values()).sort((a, b) => b.totalWins - a.totalWins);
}

export function getTeamHeadToHead(
  teamId1: number,
  teamId2: number
): { team1Wins: number; team2Wins: number; ties: number } {
  const seasons = getCompletedSeasons();
  let team1Wins = 0;
  let team2Wins = 0;
  let ties = 0;

  seasons.forEach(season => {
    if (!teamCountsInSeason(teamId1, season.year) || !teamCountsInSeason(teamId2, season.year)) return;
    season.matchups.forEach(matchup => {
      const isTeam1Home = matchup.home.teamId === teamId1;
      const isTeam2Home = matchup.home.teamId === teamId2;
      const isTeam1Away = matchup.away.teamId === teamId1;
      const isTeam2Away = matchup.away.teamId === teamId2;

      if ((isTeam1Home && isTeam2Away) || (isTeam1Away && isTeam2Home)) {
        if (matchup.winner === teamId1) team1Wins++;
        else if (matchup.winner === teamId2) team2Wins++;
        else ties++;
      }
    });
  });

  return { team1Wins, team2Wins, ties };
}

export function getTeamSeasonHistory(teamId: number) {
  const seasons = getAllSeasons().filter(s => teamCountsInSeason(teamId, s.year));
  return seasons.map(season => {
    const standing = season.standings.find(s => s.teamId === teamId);
    const sortedStandings = [...season.standings].sort(
      (a, b) => b.wins - a.wins || b.pointsFor - a.pointsFor
    );
    const finish = sortedStandings.findIndex(s => s.teamId === teamId) + 1;
    return {
      year: season.year,
      standing,
      finish,
      madePlayoffs: season.playoffTeams.includes(teamId),
      inLoserBracket: season.loserBracket.includes(teamId),
      wasChampion: (season.year === 2023 ? 4 : season.champion) === teamId,
    };
  });
}

export function getBiggestWins(limit = 10) {
  const seasons = getAllSeasons();
  const wins: { year: number; week: number; winnerId: number; loserId: number; margin: number; winnerPoints: number; loserPoints: number }[] = [];

  seasons.forEach(season => {
    season.matchups.forEach(matchup => {
      if (matchup.winner !== undefined) {
        const margin = Math.abs(matchup.home.totalPoints - matchup.away.totalPoints);
        const winnerId = matchup.winner;
        const loserId = winnerId === matchup.home.teamId ? matchup.away.teamId : matchup.home.teamId;
        const winnerPoints = winnerId === matchup.home.teamId ? matchup.home.totalPoints : matchup.away.totalPoints;
        const loserPoints = winnerId === matchup.home.teamId ? matchup.away.totalPoints : matchup.home.totalPoints;
        wins.push({ year: season.year, week: matchup.week, winnerId, loserId, margin, winnerPoints, loserPoints });
      }
    });
  });

  return wins.sort((a, b) => b.margin - a.margin).slice(0, limit);
}

export function getHighestScores(limit = 10) {
  const seasons = getAllSeasons();
  const scores: { year: number; week: number; teamId: number; points: number }[] = [];

  seasons.forEach(season => {
    season.matchups.forEach(matchup => {
      scores.push({ year: season.year, week: matchup.week, teamId: matchup.home.teamId, points: matchup.home.totalPoints });
      scores.push({ year: season.year, week: matchup.week, teamId: matchup.away.teamId, points: matchup.away.totalPoints });
    });
  });

  return scores.sort((a, b) => b.points - a.points).slice(0, limit);
}

// Returns top N players by total fantasy points for a team across all counted seasons
export function getTeamTopPlayersAllTime(teamId: number, limit = 5) {
  const seasons = getAllSeasons().filter(s => teamCountsInSeason(teamId, s.year));
  const totals = new Map<string, { playerName: string; position: string; totalPoints: number; photoUrl?: string }>();

  seasons.forEach(season => {
    const roster = season.rosters?.find(r => r.teamId === teamId);
    roster?.players.forEach(p => {
      const existing = totals.get(p.playerId);
      if (existing) {
        existing.totalPoints += p.totalPoints;
      } else {
        totals.set(p.playerId, { playerName: p.playerName, position: p.position, totalPoints: p.totalPoints, photoUrl: p.photoUrl });
      }
    });
  });

  return [...totals.values()].sort((a, b) => b.totalPoints - a.totalPoints).slice(0, limit);
}

// Returns the top scoring player for a team in a specific season
export function getTeamTopPlayerForYear(teamId: number, year: number) {
  const season = getAllSeasons().find(s => s.year === year);
  if (!season) return null;
  const roster = season.rosters?.find(r => r.teamId === teamId);
  if (!roster || roster.players.length === 0) return null;
  const withPoints = roster.players.filter(p => p.totalPoints > 0);
  if (withPoints.length === 0) return null;
  return withPoints.reduce((best, p) => p.totalPoints > best.totalPoints ? p : best);
}

// Returns players designated as keepers for a team in a specific season
// 2026+ allows 6 keepers; prior seasons only had 5
export function getTeamKeepersForYear(teamId: number, year: number) {
  const season = getAllSeasons().find(s => s.year === year);
  if (!season) return [];
  const roster = season.rosters?.find(r => r.teamId === teamId);
  if (!roster) return [];
  const keeperLimit = year >= 2026 ? 6 : 5;

  // Check historical keeper overrides first (most accurate for past seasons)
  const yearOverrides = (historicalKeeperOverrides as Record<string, Record<string, string[]>>)[String(year)];
  const historicalNames = yearOverrides?.[String(teamId)];
  if (historicalNames && historicalNames.length > 0) {
    return historicalNames.map(name => {
      const found = roster.players.find(p => p.playerName === name);
      // Player may have been dropped mid-season and not appear in end-of-season roster snapshot
      return found ?? { playerId: '', playerName: name, position: '', totalPoints: 0 };
    });
  }

  // acquisitionType === 'KEEPER' is only accurate when fetched right after the draft.
  // Historical season-end fetches return 'DRAFT' for all players, so we only use
  // this when at least one player is explicitly marked as KEEPER.
  const hasKeeperAcquisitions = roster.players.some(p => p.acquisitionType === 'KEEPER');
  if (hasKeeperAcquisitions) {
    return roster.players
      .filter(p => p.acquisitionType === 'KEEPER')
      .sort((a, b) => (a.keeperValue ?? 0) - (b.keeperValue ?? 0))
      .slice(0, keeperLimit);
  }

  // Last resort fallback: keeperValue > 0, sorted by round, capped at keeperLimit.
  // Note: keeperValue reflects projected next-year cost, not actual keeper status — unreliable.
  return roster.players
    .filter(p => (p.keeperValue ?? 0) > 0)
    .sort((a, b) => (a.keeperValue ?? 0) - (b.keeperValue ?? 0))
    .slice(0, keeperLimit);
}

// Returns the current week's matchup with the best combined team strength.
// For weeks 1-5: uses all-time win percentage; after week 5: uses current season wins.
export function getTopMatchupOfWeek() {
  const currentSeason = getCurrentSeason();
  if (currentSeason.matchups.length === 0) return null;

  // Find the latest week with any scoring activity; fall back to week 1 pre-season.
  // If that week is fully final (all matchups decided), advance to next week so the
  // homepage flips to the new week on Monday without waiting for the daily cron.
  const activeWeeks = currentSeason.matchups
    .filter(m => m.winner !== undefined || m.home.totalPoints > 0 || m.away.totalPoints > 0)
    .map(m => m.week);
  const lastActiveWeek = activeWeeks.length > 0 ? Math.max(...activeWeeks) : 1;
  const lastActiveMatchups = currentSeason.matchups.filter(m => m.week === lastActiveWeek);
  const lastWeekFullyFinal = lastActiveMatchups.length > 0 &&
    lastActiveMatchups.every(m => m.winner !== undefined);
  const allWeeks = [...new Set(currentSeason.matchups.map(m => m.week))].sort((a, b) => a - b);
  const nextWeekAfterLast = allWeeks.find(w => w > lastActiveWeek);
  const currentWeek = lastWeekFullyFinal && nextWeekAfterLast !== undefined
    ? nextWeekAfterLast
    : lastActiveWeek;
  const thisWeekMatchups = currentSeason.matchups.filter(m => m.week === currentWeek);
  if (thisWeekMatchups.length === 0) return null;

  const useHistorical = currentWeek <= 5;

  let bestMatchup: Matchup | null = null;
  let bestScore = -1;

  if (useHistorical) {
    const allTime = calculateAllTimeStandings();
    const getPct = (teamId: number) => {
      const s = allTime.find(t => t.teamId === teamId);
      if (!s) return 0;
      const total = s.totalWins + s.totalLosses + s.totalTies;
      return total > 0 ? s.totalWins / total : 0;
    };
    for (const matchup of thisWeekMatchups) {
      const score = getPct(matchup.home.teamId) + getPct(matchup.away.teamId);
      if (score > bestScore) { bestScore = score; bestMatchup = matchup; }
    }
  } else {
    const getStrength = (teamId: number) => {
      const s = currentSeason.standings.find(t => t.teamId === teamId);
      return s ? s.wins + s.pointsFor * 0.0001 : 0;
    };
    for (const matchup of thisWeekMatchups) {
      const score = getStrength(matchup.home.teamId) + getStrength(matchup.away.teamId);
      if (score > bestScore) { bestScore = score; bestMatchup = matchup; }
    }
  }

  if (!bestMatchup) return null;
  return {
    matchup: bestMatchup,
    week: currentWeek,
    useHistorical,
    teams: currentSeason.teams,
    standings: currentSeason.standings,
  };
}

interface PlayerProjection {
  playerName: string;
  mlbamId: number | null;
  position: string | null;
  age: number | null;
  projectedFP: number | null;
  percentile: number | null;
}

// Projections by target season. Add the next season's file here each November.
const PROJECTIONS_BY_YEAR: Record<number, PlayerProjection[]> = {
  2026: projections2026.players as PlayerProjection[],
  2027: projections2027.players as PlayerProjection[],
};

const isPitcher = (position: string | null | undefined) => /^(P|SP|RP)$/.test(position ?? '');

// Returns suggested keepers for a team based on prior season roster ranked by next-year projected FP.
// rosterYear=2025 → suggests 2026 keepers (uses overrides if set); rosterYear=2026 → suggests 2027 keepers (no overrides).
export function getSuggestedKeepers(teamId: number, limit = 7, rosterYear = 2025) {
  const priorSeason = getAllSeasons().find(s => s.year === rosterYear);
  if (!priorSeason) return [];
  const roster = priorSeason.rosters?.find(r => r.teamId === teamId);
  if (!roster) return [];

  // MLB static CDN photo URL — used as fallback when ESPN photoUrl is unavailable
  const mlbPhotoUrl = (mlbamId: number | null | undefined) =>
    mlbamId
      ? `https://img.mlbstatic.com/mlb-photos/image/upload/d_people:generic:headshot:67:current.png/w_213,q_auto:best/v1/people/${mlbamId}/headshot/67/current`
      : '';

  // Name lookup into the projections for the season being kept for. Some names have several
  // entries (two-way players, two players named Max Muncy): match hitter/pitcher, then take the best.
  const projections = PROJECTIONS_BY_YEAR[rosterYear + 1] ?? [];
  const projMap = new Map<string, PlayerProjection & { projectedFP: number }>();
  for (const p of projections) {
    if (p.projectedFP === null) continue;
    const key = `${normalizeName(p.playerName)}|${isPitcher(p.position)}`;
    const existing = projMap.get(key);
    if (!existing || p.projectedFP > existing.projectedFP) {
      projMap.set(key, { ...p, projectedFP: p.projectedFP });
    }
  }
  const findProjection = (name: string, position?: string) => {
    const hitter = projMap.get(`${normalizeName(name)}|false`);
    const pitcher = projMap.get(`${normalizeName(name)}|true`);
    return isPitcher(position) ? pitcher ?? hitter : hitter ?? pitcher;
  };

  // Manual overrides only apply when suggesting 2026 keepers (rosterYear=2025)
  const overrides = rosterYear === 2025 ? (keeperOverrides as Record<string, string[]>)[String(teamId)] : undefined;
  if (overrides) {
    const rosterMap = new Map(roster.players.map(p => [normalizeName(p.playerName), p]));
    return overrides.slice(0, limit).map(name => {
      const rp = rosterMap.get(normalizeName(name));
      const proj = findProjection(name, rp?.position);
      return {
        playerId: rp?.playerId ?? '',
        playerName: name,
        position: rp?.position ?? proj?.position ?? '?',
        photoUrl: rp?.photoUrl || mlbPhotoUrl(proj?.mlbamId),
        keeperValue: rp?.keeperValue ?? 0,
        priorSeasonPoints: rp?.totalPoints ?? null,
        projectedFP: proj?.projectedFP ?? null,
        age: proj?.age ?? null,
        percentile: proj?.percentile ?? null,
      };
    });
  }

  return roster.players
    .map(p => {
      const proj = findProjection(p.playerName, p.position);
      return {
        playerId: p.playerId,
        playerName: p.playerName,
        position: p.position,
        photoUrl: p.photoUrl || mlbPhotoUrl(proj?.mlbamId),
        keeperValue: p.keeperValue ?? 0,
        priorSeasonPoints: p.totalPoints,
        projectedFP: proj?.projectedFP ?? null,
        age: proj?.age ?? null,
        percentile: proj?.percentile ?? null,
      };
    })
    .filter(p => p.projectedFP !== null)
    .sort((a, b) => (b.projectedFP ?? 0) - (a.projectedFP ?? 0))
    .slice(0, limit);
}

export interface TeamWeekRecord {
  year: number;
  week: number;
  points: number;
  opponentName: string;
}


export interface TeamSeasonRecord {
  year: number;
  wins: number;
  losses: number;
  finish: number;
  pf: number;
}

export interface TeamBestPickup {
  playerName: string;
  position: string;
  totalPoints: number;
  photoUrl?: string;
  year: number;
  fromTeamName?: string;
}

export interface TeamRecords {
  highWeek: TeamWeekRecord | null;
  lowWeek: TeamWeekRecord | null;
  bestSeason: TeamSeasonRecord | null;
  worstSeason: TeamSeasonRecord | null;
  bestScoringSeasonPF: TeamSeasonRecord | null;
  worstScoringSeasonPF: TeamSeasonRecord | null;
  // Total player-season appearances: same player on roster across 3 seasons = 3
  totalRosterEntries: number;
  // Best draft pick (acquisitionType === 'DRAFT'), cumulative career pts
  bestDraftPick: TeamBestPickup | null;
  // Best waiver/FA pickup (acquisitionType === 'ADD'), cumulative career pts
  bestPickup: TeamBestPickup | null;
  // Best player acquired via trade (acquisitionType === 'TRADE')
  bestTrade: TeamBestPickup | null;
}

export function getTeamRecords(teamId: number): TeamRecords {
  const seasons = getAllSeasons().filter(s =>
    teamCountsInSeason(teamId, s.year) &&
    s.standings.reduce((sum, st) => sum + st.wins + st.losses, 0) > 0
  );

  let highWeek: TeamWeekRecord | null = null;
  let lowWeek: TeamWeekRecord | null = null;
  let totalRosterEntries = 0;
  let bestTrade: TeamBestPickup | null = null;
  const allSeasons = getAllSeasons();

  // Build per-player first acquisition type on this team (earliest season wins).
  interface AcqTotals { totalPoints: number; position: string; photoUrl?: string; firstYear: number }
  const firstAcq = new Map<string, { type: string; year: number }>();
  for (const season of seasons) {
    const roster = season.rosters?.find(r => r.teamId === teamId);
    if (!roster) continue;
    for (const player of roster.players) {
      const existing = firstAcq.get(player.playerName);
      if (!existing || season.year < existing.year) {
        firstAcq.set(player.playerName, { type: player.acquisitionType ?? '', year: season.year });
      }
    }
  }

  // Helper: cumulative career pts for players whose FIRST acquisition matches one of the given types.
  function bestByAcquisition(types: string[]): TeamBestPickup | null {
    const totals = new Map<string, AcqTotals>();
    for (const season of seasons) {
      const roster = season.rosters?.find(r => r.teamId === teamId);
      if (!roster) continue;
      for (const player of roster.players) {
        if (!types.includes(firstAcq.get(player.playerName)?.type ?? '')) continue;
        if (player.totalPoints <= 0) continue;
        const ex = totals.get(player.playerName);
        if (ex) {
          ex.totalPoints += player.totalPoints;
          if (season.year < ex.firstYear) ex.firstYear = season.year;
        } else {
          totals.set(player.playerName, { totalPoints: player.totalPoints, position: player.position, photoUrl: player.photoUrl, firstYear: season.year });
        }
      }
    }
    let best: TeamBestPickup | null = null;
    for (const [playerName, data] of totals) {
      if (!best || data.totalPoints > best.totalPoints)
        best = { playerName, position: data.position, totalPoints: data.totalPoints, photoUrl: data.photoUrl, year: data.firstYear };
    }
    return best;
  }

  const bestDraftPick = bestByAcquisition(['DRAFT']);
  let bestPickup: TeamBestPickup | null = bestByAcquisition(['ADD']);

  for (const season of seasons) {
    const roster = season.rosters?.find(r => r.teamId === teamId);
    if (roster) {
      totalRosterEntries += roster.players.length;
      for (const player of roster.players) {
        if (player.totalPoints <= 0) continue;
        if (firstAcq.get(player.playerName)?.type === 'TRADE') {
          if (!bestTrade || player.totalPoints > bestTrade.totalPoints) {
            // Try to find which team had this player the prior season
            const prevRosters = allSeasons.find(s => s.year === season.year - 1)?.rosters ?? [];
            const prevEntry = prevRosters
              .filter(r => r.teamId !== teamId)
              .flatMap(r => r.players.map(p => ({ ...p, teamId: r.teamId })))
              .find(p => p.playerName === player.playerName);
            const fromTeam = prevEntry
              ? season.teams.find(t => t.id === prevEntry.teamId)
              : null;
            bestTrade = {
              playerName: player.playerName,
              position: player.position,
              totalPoints: player.totalPoints,
              photoUrl: player.photoUrl,
              year: season.year,
              fromTeamName: fromTeam?.name,
            };
          }
        }
      }
    }
    for (const matchup of season.matchups) {
      const isHome = matchup.home.teamId === teamId;
      const isAway = matchup.away.teamId === teamId;
      if (!isHome && !isAway) continue;
      if (matchup.winner === undefined) continue;

      const myPoints = isHome ? matchup.home.totalPoints : matchup.away.totalPoints;
      const oppId = isHome ? matchup.away.teamId : matchup.home.teamId;
      const oppTeam = season.teams.find(t => t.id === oppId);
      const opponentName = oppTeam?.name ?? `Team ${oppId}`;

      if (myPoints > 0) {
        if (!highWeek || myPoints > highWeek.points) {
          highWeek = { year: season.year, week: matchup.week, points: myPoints, opponentName };
        }
        if (!lowWeek || myPoints < lowWeek.points) {
          lowWeek = { year: season.year, week: matchup.week, points: myPoints, opponentName };
        }
      }
    }
  }

  let bestSeason: TeamSeasonRecord | null = null;
  let worstSeason: TeamSeasonRecord | null = null;
  let bestScoringSeasonPF: TeamSeasonRecord | null = null;
  let worstScoringSeasonPF: TeamSeasonRecord | null = null;

  for (const season of seasons) {
    const standing = season.standings.find(s => s.teamId === teamId);
    if (!standing) continue;
    const sortedStandings = [...season.standings].sort(
      (a, b) => b.wins - a.wins || b.pointsFor - a.pointsFor
    );
    const finish = sortedStandings.findIndex(s => s.teamId === teamId) + 1;
    const s: TeamSeasonRecord = { year: season.year, wins: standing.wins, losses: standing.losses, finish, pf: standing.pointsFor };

    if (!bestSeason || s.wins > bestSeason.wins || (s.wins === bestSeason.wins && s.finish < bestSeason.finish)) bestSeason = s;
    if (!worstSeason || s.wins < worstSeason.wins || (s.wins === worstSeason.wins && s.finish > worstSeason.finish)) worstSeason = s;
    if (!bestScoringSeasonPF || s.pf > bestScoringSeasonPF.pf) bestScoringSeasonPF = s;
    if (!worstScoringSeasonPF || s.pf < worstScoringSeasonPF.pf) worstScoringSeasonPF = s;
  }

  return { highWeek, lowWeek, bestSeason, worstSeason, bestScoringSeasonPF, worstScoringSeasonPF, totalRosterEntries, bestDraftPick, bestPickup, bestTrade };
}

// Returns top N historically high-scoring players who are NOT on any current roster.
export function getNotableAvailablePlayers(limit = 5) {
  const seasons = getAllSeasons();
  const currentSeason = getCurrentSeason();

  const currentRosterIds = new Set<string>();
  currentSeason.rosters?.forEach(r => r.players.forEach(p => currentRosterIds.add(p.playerId)));

  const available = new Map<string, { playerName: string; position: string; totalPoints: number; photoUrl?: string }>();

  seasons.forEach(season => {
    if (season.year === currentSeason.year) return;
    season.rosters?.forEach(roster => {
      roster.players.forEach(p => {
        if (currentRosterIds.has(p.playerId) || p.totalPoints <= 0) return;
        const existing = available.get(p.playerId);
        if (existing) {
          existing.totalPoints += p.totalPoints;
        } else {
          available.set(p.playerId, {
            playerName: p.playerName,
            position: p.position,
            totalPoints: p.totalPoints,
            photoUrl: p.photoUrl,
          });
        }
      });
    });
  });

  return [...available.values()]
    .sort((a, b) => b.totalPoints - a.totalPoints)
    .slice(0, limit);
}
