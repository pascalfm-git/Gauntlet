/* Seeded pickleball gauntlet.
   Round 1 fills courts in seed order.
   Later rounds reseed by win percentage, then average point differential, then seed.
   Partners are balanced (1st+4th vs 2nd+3rd) and the previous pairing is avoided when possible.
*/
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Gauntlet = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const PATTERNS = [
    [[0, 3], [1, 2]],
    [[0, 2], [1, 3]],
    [[0, 1], [2, 3]],
  ];

  const PATTERN_LABELS = ["Balanced pairs", "Cross pairs", "Stacked pairs"];

  function nstat(p) {
    const wins = p.wins | 0;
    const losses = p.losses | 0;
    return {
      wins: wins,
      losses: losses,
      pf: p.pf | 0,
      pa: p.pa | 0,
      games: wins + losses,
    };
  }

  function gamesOf(p) {
    return nstat(p).games;
  }

  function compareStandings(a, b) {
    const as = nstat(a);
    const bs = nstat(b);
    if (as.games === 0 && bs.games === 0) {
      if (a.seed !== b.seed) return a.seed - b.seed;
      return String(a.id).localeCompare(String(b.id));
    }
    if (as.games === 0) return 1;
    if (bs.games === 0) return -1;
    const pct = as.wins * bs.games - bs.wins * as.games;
    if (pct !== 0) return pct > 0 ? -1 : 1;
    const aDiff = as.pf - as.pa;
    const bDiff = bs.pf - bs.pa;
    const margin = aDiff * bs.games - bDiff * as.games;
    if (margin !== 0) return margin > 0 ? -1 : 1;
    if (a.seed !== b.seed) return a.seed - b.seed;
    return String(a.id).localeCompare(String(b.id));
  }

  function teamsFromPattern(order, patternIndex) {
    const pattern = PATTERNS[((patternIndex % PATTERNS.length) + PATTERNS.length) % PATTERNS.length];
    return pattern.map(function (idxs) {
      return idxs.map(function (i) {
        return order[i];
      });
    });
  }

  function pairedBefore(history, a, b) {
    const list = history && history[a];
    return Array.isArray(list) && list.indexOf(b) !== -1;
  }

  function patternCost(teams, lastPartner, history) {
    let cost = 0;
    teams.forEach(function (team) {
      const a = team[0];
      const b = team[1];
      const last = lastPartner || {};
      if (last[a] === b || last[b] === a) cost += 10;
      else if (pairedBefore(history, a, b) || pairedBefore(history, b, a)) cost += 1;
    });
    return cost;
  }

  function choosePattern(order, lastPartner, history) {
    let best = 0;
    let bestCost = Infinity;
    for (let i = 0; i < PATTERNS.length; i++) {
      const cost = patternCost(teamsFromPattern(order, i), lastPartner, history);
      if (cost < bestCost) {
        bestCost = cost;
        best = i;
      }
    }
    return best;
  }

  function planRound(players, courtCount, meta) {
    const info = meta || {};
    const lastPartner = info.lastPartner || {};
    const partnerHistory = info.partnerHistory || {};
    const courts = Math.max(0, courtCount | 0);
    const available = players.filter(function (p) {
      return p.available !== false;
    });
    const spots = Math.min(courts * 4, Math.floor(available.length / 4) * 4);
    const ranked = available.slice().sort(compareStandings);
    const byeCount = available.length - spots;
    const sitOrder = available.slice().sort(function (a, b) {
      const ag = gamesOf(a);
      const bg = gamesOf(b);
      if (ag !== bg) return bg - ag;
      return compareStandings(b, a);
    });
    const byes = sitOrder.slice(0, Math.max(0, byeCount));
    const byeSet = {};
    byes.forEach(function (p) {
      byeSet[p.id] = true;
    });
    const playing = ranked.filter(function (p) {
      return !byeSet[p.id];
    });
    const matches = [];
    for (let c = 0; c < playing.length / 4; c++) {
      const group = playing.slice(c * 4, c * 4 + 4);
      const order = group.map(function (p) {
        return p.id;
      });
      const pattern = choosePattern(order, lastPartner, partnerHistory);
      const teams = teamsFromPattern(order, pattern);
      matches.push({
        court: c + 1,
        order: order,
        pattern: pattern,
        teamA: teams[0].slice(),
        teamB: teams[1].slice(),
        scoreA: null,
        scoreB: null,
        winner: null,
      });
    }
    return {
      matches: matches,
      byes: byes.map(function (p) {
        return p.id;
      }),
      spots: spots,
      courtsUsed: matches.length,
    };
  }

function resolvedWinner(match) {
  if (!match) return null;
  const a = match.scoreA;
  const b = match.scoreB;
  if (Number.isInteger(a) && Number.isInteger(b)) {
    if (a === b) return null;
    return a > b ? "A" : "B";
  }
  return match.winner === "A" || match.winner === "B" ? match.winner : null;
}

  function roundReady(round) {
    return !!(round && round.matches && round.matches.length && round.matches.every(function (m) {
      return resolvedWinner(m);
    }));
  }

  function applyRound(players, round) {
    if (!roundReady(round)) throw new Error("Every court needs a winner before the next round.");
    const next = players.map(function (p) {
      return Object.assign({}, p);
    });
    const byId = {};
    next.forEach(function (p) {
      byId[p.id] = p;
    });
    const lastPartner = {};
    const lastCourt = {};
    const seen = {};
    (round.byes || []).forEach(function (id) {
      seen[id] = true;
      lastCourt[id] = 0;
    });
    round.matches.forEach(function (match) {
      const winner = resolvedWinner(match);
      const winTeam = (winner === "A" ? match.teamA : match.teamB).slice();
      const loseTeam = (winner === "A" ? match.teamB : match.teamA).slice();
      const hasScores =
        Number.isInteger(match.scoreA) && Number.isInteger(match.scoreB) && match.scoreA !== match.scoreB;
      const winScore = winner === "A" ? match.scoreA : match.scoreB;
      const loseScore = winner === "A" ? match.scoreB : match.scoreA;
      function credit(team, didWin) {
        team.forEach(function (id) {
          seen[id] = true;
          const p = byId[id];
          if (!p) return;
          if (didWin) p.wins = (p.wins | 0) + 1;
          else p.losses = (p.losses | 0) + 1;
          if (hasScores) {
            p.pf = (p.pf | 0) + (didWin ? winScore : loseScore);
            p.pa = (p.pa | 0) + (didWin ? loseScore : winScore);
          }
          lastCourt[id] = match.court;
        });
      }
      credit(winTeam, true);
      credit(loseTeam, false);
      lastPartner[winTeam[0]] = winTeam[1];
      lastPartner[winTeam[1]] = winTeam[0];
      lastPartner[loseTeam[0]] = loseTeam[1];
      lastPartner[loseTeam[1]] = loseTeam[0];
    });
    next.forEach(function (p) {
      if (p.available === false && !seen[p.id]) lastCourt[p.id] = null;
    });
    return { players: next, lastPartner: lastPartner, lastCourt: lastCourt };
  }

  function rememberPartners(history, lastPartner) {
    const next = {};
    Object.keys(history || {}).forEach(function (id) {
      next[id] = (history[id] || []).slice();
    });
    Object.keys(lastPartner || {}).forEach(function (id) {
      const partner = lastPartner[id];
      if (!next[id]) next[id] = [];
      if (next[id].indexOf(partner) === -1) next[id].push(partner);
    });
    return next;
  }

  function movementLabel(from, to) {
    if (from == null) return "";
    if (from === 0 && to === 0) return "Sitting again";
    if (from === 0) return "In from the bench";
    if (to === 0) return "Out from Court " + from;
    if (from === to) return "Same court";
    if (from > to) return "Up from Court " + from;
    return "Down from Court " + from;
  }

  function movementKind(from, to) {
    if (from == null) return "";
    if (from === to) return "stay";
    if (to === 0) return "out";
    if (from === 0) return "in";
    return from > to ? "up" : "down";
  }

  function preview(playerCount, courtCount) {
    const courts = Math.max(0, courtCount | 0);
    const spots = Math.min(courts * 4, Math.floor(playerCount / 4) * 4);
    return {
      spots: spots,
      courtsUsed: spots / 4,
      byes: playerCount - spots,
      configured: courts,
    };
  }

  function standings(players) {
    return players.slice().sort(compareStandings);
  }

  return {
    PATTERNS: PATTERNS,
    PATTERN_LABELS: PATTERN_LABELS,
    gamesOf: gamesOf,
    compareStandings: compareStandings,
    teamsFromPattern: teamsFromPattern,
    choosePattern: choosePattern,
    planRound: planRound,
    resolvedWinner: resolvedWinner,
    roundReady: roundReady,
    applyRound: applyRound,
    rememberPartners: rememberPartners,
    movementLabel: movementLabel,
    movementKind: movementKind,
    preview: preview,
    standings: standings,
  };
});
