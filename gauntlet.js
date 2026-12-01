/* Seeded pickleball formats: Gauntlet, King of the Hill, Ladder.
   Round 1 fills courts in seed order for every mode.
   Gauntlet: later rounds reseed by win %, then point margin, then seed.
   King of the Hill: winners move up as a pair, losers move down as a pair.
   Ladder: same court moves, but partners split on arrival.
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

  const MODES = {
    gauntlet: {
      id: "gauntlet",
      label: "Gauntlet",
      blurb: "Reseed each round by results. Winners face tougher opponents.",
    },
    king: {
      id: "king",
      label: "King of the Hill",
      blurb: "Winners move up a court together; losers move down together.",
    },
    ladder: {
      id: "ladder",
      label: "Ladder",
      blurb: "Winners move up and losers move down, then partners split.",
    },
  };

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

  function normalizeMode(mode) {
    if (mode && MODES[mode]) return mode;
    return "gauntlet";
  }

  function modeInfo(mode) {
    return MODES[normalizeMode(mode)];
  }

  function pickByes(available, spots) {
    const byeCount = Math.max(0, available.length - spots);
    const sitOrder = available.slice().sort(function (a, b) {
      const ag = gamesOf(a);
      const bg = gamesOf(b);
      if (ag !== bg) return bg - ag;
      return compareStandings(b, a);
    });
    return sitOrder.slice(0, byeCount);
  }

  function makeMatch(court, order, teamA, teamB, pattern) {
    return {
      court: court,
      order: order.slice(),
      pattern: pattern == null ? 0 : pattern,
      teamA: teamA.slice(),
      teamB: teamB.slice(),
      scoreA: null,
      scoreB: null,
      winner: null,
    };
  }

  function planSeededRound(players, courtCount, meta) {
    const info = meta || {};
    const lastPartner = info.lastPartner || {};
    const partnerHistory = info.partnerHistory || {};
    const courts = Math.max(0, courtCount | 0);
    const available = players.filter(function (p) {
      return p.available !== false;
    });
    const spots = Math.min(courts * 4, Math.floor(available.length / 4) * 4);
    const ranked = available.slice().sort(compareStandings);
    const byes = pickByes(available, spots);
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
      matches.push(makeMatch(c + 1, order, teams[0], teams[1], pattern));
    }
    return {
      matches: matches,
      byes: byes.map(function (p) {
        return p.id;
      }),
      spots: spots,
      courtsUsed: matches.length,
      mode: normalizeMode(info.mode),
    };
  }

  function destinationCourt(court, didWin, courtCount) {
    if (didWin) return Math.max(1, court - 1);
    return Math.min(courtCount, court + 1);
  }

  function planCourtMoveRound(players, courtCount, meta) {
    const info = meta || {};
    const mode = normalizeMode(info.mode);
    const prev = info.previousRound;
    const lastPartner = info.lastPartner || {};
    const partnerHistory = info.partnerHistory || {};
    const available = players.filter(function (p) {
      return p.available !== false;
    });
    const byId = {};
    available.forEach(function (p) {
      byId[p.id] = p;
    });
    const courtsWanted = Math.max(0, courtCount | 0);
    const spots = Math.min(courtsWanted * 4, Math.floor(available.length / 4) * 4);
    const courts = spots / 4;
    if (!courts || !prev || !prev.matches || !prev.matches.length) {
      return planSeededRound(players, courtCount, info);
    }

    const prevCourts = prev.matches.length;
    const usedCourts = Math.min(courts, prevCourts);
    const buckets = [];
    for (let i = 0; i < usedCourts; i++) {
      buckets.push({ winners: [], losers: [] });
    }

    prev.matches.forEach(function (match) {
      if (match.court > usedCourts) return;
      const winner = resolvedWinner(match);
      if (!winner) return;
      const winTeam = (winner === "A" ? match.teamA : match.teamB).filter(function (id) {
        return byId[id];
      });
      const loseTeam = (winner === "A" ? match.teamB : match.teamA).filter(function (id) {
        return byId[id];
      });
      const winDest = destinationCourt(match.court, true, usedCourts) - 1;
      const loseDest = destinationCourt(match.court, false, usedCourts) - 1;
      buckets[winDest].winners.push(winTeam);
      buckets[loseDest].losers.push(loseTeam);
    });

    const assigned = {};
    const matches = [];
    for (let c = 0; c < usedCourts; c++) {
      const bucket = buckets[c];
      const pairs = bucket.winners
        .concat(bucket.losers)
        .map(function (pair) {
          return pair.filter(Boolean).slice(0, 2);
        })
        .filter(function (pair) {
          return pair.length === 2;
        })
        .slice(0, 2);
      if (pairs.length < 2) continue;

      const pairA = pairs[0].slice();
      const pairB = pairs[1].slice();
      let order;
      let teamA;
      let teamB;
      let pattern = 0;
      if (mode === "king") {
        // Keep arriving/staying pairs intact.
        teamA = pairA;
        teamB = pairB;
        order = teamA.concat(teamB);
        pattern = 2;
      } else {
        // Ladder: winners/up movers listed first, then losers/down movers, then split.
        order = pairA.concat(pairB);
        pattern = choosePattern(order, lastPartner, partnerHistory);
        const teams = teamsFromPattern(order, pattern);
        teamA = teams[0];
        teamB = teams[1];
      }
      teamA.concat(teamB).forEach(function (id) {
        assigned[id] = true;
      });
      matches.push(makeMatch(c + 1, order, teamA, teamB, pattern));
    }

    // Fill incomplete draws or newly available players with seeded leftovers.
    const leftover = available
      .filter(function (p) {
        return !assigned[p.id];
      })
      .sort(compareStandings);
    while (matches.length < courts && leftover.length >= 4) {
      const group = leftover.splice(0, 4);
      const order = group.map(function (p) {
        return p.id;
      });
      const pattern = choosePattern(order, lastPartner, partnerHistory);
      const teams = teamsFromPattern(order, pattern);
      order.forEach(function (id) {
        assigned[id] = true;
      });
      matches.push(makeMatch(matches.length + 1, order, teams[0], teams[1], pattern));
    }

    // Bench: prefer previous sitters to rotate in next time via pickByes (most games sit).
    // Also force previous byes who are still leftover to stay preferred for play by sorting.
    const stillOut = available.filter(function (p) {
      return !assigned[p.id];
    });
    // If we have empty slots on existing matches (shouldn't), skip.
    // If too many assigned somehow, trim is already by courts.

    // Rotate queue: if more leftover than needed sitters, ensure previous byes get courts when possible.
    const needSit = stillOut.length;
    let byes = stillOut.map(function (p) {
      return p.id;
    });
    if (matches.length * 4 + stillOut.length !== available.length) {
      byes = pickByes(available, matches.length * 4).map(function (p) {
        return p.id;
      });
    }

    // Prefer seating previous byes: if someone sat last round and is still sitting while a bottom loser plays again, swap.
    const prevByes = prev.byes || [];
    if (prevByes.length && byes.length) {
      const byeSet = {};
      byes.forEach(function (id) {
        byeSet[id] = true;
      });
      prevByes.forEach(function (id) {
        if (!byId[id] || !byeSet[id]) return;
        // find a playing player from bottom court losers to swap if that player has more games
        const bottom = matches[matches.length - 1];
        if (!bottom) return;
        const candidates = bottom.teamA.concat(bottom.teamB).filter(function (pid) {
          return (prev.byes || []).indexOf(pid) === -1;
        });
        candidates.sort(function (a, b) {
          return gamesOf(byId[b]) - gamesOf(byId[a]);
        });
        const swapOut = candidates[0];
        if (!swapOut) return;
        // Replace swapOut with id in bottom match
        function replace(list, from, to) {
          const i = list.indexOf(from);
          if (i !== -1) list[i] = to;
        }
        replace(bottom.teamA, swapOut, id);
        replace(bottom.teamB, swapOut, id);
        replace(bottom.order, swapOut, id);
        assigned[id] = true;
        delete assigned[swapOut];
        byes = byes.filter(function (b) {
          return b !== id;
        });
        byes.push(swapOut);
        byeSet[id] = false;
        byeSet[swapOut] = true;
      });
    }

    return {
      matches: matches,
      byes: byes,
      spots: matches.length * 4,
      courtsUsed: matches.length,
      mode: mode,
    };
  }

  function planRound(players, courtCount, meta) {
    const info = meta || {};
    const mode = normalizeMode(info.mode);
    if ((mode === "king" || mode === "ladder") && info.previousRound && info.previousRound.matches) {
      return planCourtMoveRound(players, courtCount, info);
    }
    const round = planSeededRound(players, courtCount, info);
    round.mode = mode;
    return round;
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

  function finishedCourtCount(round) {
    if (!round || !round.matches) return 0;
    return round.matches.filter(function (m) {
      return resolvedWinner(m);
    }).length;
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

  function legendFor(mode, hasCompleted) {
    const id = normalizeMode(mode);
    if (id === "king") {
      return hasCompleted
        ? "King of the Hill: winners move up together, losers move down together. Court 1 winners stay."
        : "King of the Hill: seeded start. After each round, winning pairs climb toward Court 1.";
    }
    if (id === "ladder") {
      return hasCompleted
        ? "Ladder: winners move up, losers move down, then partners split on each court."
        : "Ladder: seeded start. After each round, players climb or drop one court and switch partners.";
    }
    return hasCompleted
      ? "Court 1 is the top. A win moves a player up into stronger opposition. A loss moves them down."
      : "Seeded round. The top four seeds are on Court 1, paired 1st and 4th versus 2nd and 3rd.";
  }

  return {
    PATTERNS: PATTERNS,
    PATTERN_LABELS: PATTERN_LABELS,
    MODES: MODES,
    gamesOf: gamesOf,
    compareStandings: compareStandings,
    teamsFromPattern: teamsFromPattern,
    choosePattern: choosePattern,
    normalizeMode: normalizeMode,
    modeInfo: modeInfo,
    planRound: planRound,
    resolvedWinner: resolvedWinner,
    roundReady: roundReady,
    finishedCourtCount: finishedCourtCount,
    applyRound: applyRound,
    rememberPartners: rememberPartners,
    movementLabel: movementLabel,
    movementKind: movementKind,
    preview: preview,
    standings: standings,
    legendFor: legendFor,
  };
});
