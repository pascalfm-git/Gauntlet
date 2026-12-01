const assert = require("assert");
const G = require("./gauntlet");

function P(id, seed, extra) {
  return Object.assign(
    { id: id, name: id, seed: seed, wins: 0, losses: 0, pf: 0, pa: 0, available: true },
    extra || {}
  );
}

function ids(list) {
  return list.map(function (p) {
    return p.id;
  });
}

function finish(players, round, scores) {
  round.matches.forEach(function (match, i) {
    const score = scores[i];
    match.scoreA = score[0];
    match.scoreB = score[1];
    match.winner = score[0] > score[1] ? "A" : "B";
  });
  return G.applyRound(players, round);
}

const eight = ["Alex", "Blake", "Casey", "Drew", "Eden", "Finley", "Gray", "Harper"].map(function (name, i) {
  return P(name, i + 1);
});

const round1 = G.planRound(eight, 2, {});
assert.strictEqual(round1.matches.length, 2);
assert.deepStrictEqual(round1.matches[0].teamA, ["Alex", "Drew"]);
assert.deepStrictEqual(round1.matches[0].teamB, ["Blake", "Casey"]);
assert.deepStrictEqual(round1.matches[1].teamA, ["Eden", "Harper"]);
assert.deepStrictEqual(round1.matches[1].teamB, ["Finley", "Gray"]);
assert.deepStrictEqual(round1.byes, []);

const applied = finish(eight, round1, [
  [11, 5],
  [9, 11],
]);
assert.strictEqual(applied.players.find((p) => p.id === "Alex").wins, 1);
assert.strictEqual(applied.players.find((p) => p.id === "Alex").pf, 11);
assert.strictEqual(applied.players.find((p) => p.id === "Alex").pa, 5);
assert.strictEqual(applied.players.find((p) => p.id === "Blake").losses, 1);
assert.strictEqual(applied.lastCourt.Finley, 2);
assert.strictEqual(applied.lastPartner.Alex, "Drew");

const round2 = G.planRound(applied.players, 2, {
  lastPartner: applied.lastPartner,
  partnerHistory: G.rememberPartners({}, applied.lastPartner),
  lastCourt: applied.lastCourt,
});
assert.deepStrictEqual(round2.matches[0].order, ["Alex", "Drew", "Finley", "Gray"]);
assert.deepStrictEqual(round2.matches[0].teamA, ["Alex", "Gray"]);
assert.deepStrictEqual(round2.matches[0].teamB, ["Drew", "Finley"]);
assert.deepStrictEqual(round2.matches[1].order, ["Eden", "Harper", "Blake", "Casey"]);
assert.strictEqual(G.movementLabel(1, 1), "Same court");
assert.strictEqual(G.movementLabel(2, 1), "Up from Court 2");
assert.strictEqual(G.movementLabel(1, 2), "Down from Court 1");

const dozen = [];
for (let i = 1; i <= 12; i++) dozen.push(P("s" + i, i));
const crowded = G.planRound(dozen, 2, {});
assert.deepStrictEqual(crowded.byes, ["s12", "s11", "s10", "s9"]);
assert.strictEqual(crowded.matches[0].order[0], "s1");
const crowdedResult = finish(dozen, crowded, [
  [11, 5],
  [9, 11],
]);
const crowdedNext = G.planRound(crowdedResult.players, 2, {
  lastPartner: crowdedResult.lastPartner,
  lastCourt: crowdedResult.lastCourt,
});
assert.deepStrictEqual(crowdedNext.matches[0].order, ["s1", "s4", "s6", "s7"]);
assert.deepStrictEqual(crowdedNext.matches[1].order, ["s9", "s10", "s11", "s12"]);
assert.deepStrictEqual(crowdedNext.byes.slice().sort(), ["s2", "s3", "s5", "s8"]);

const six = [1, 2, 3, 4, 5, 6].map(function (n) {
  return P("p" + n, n);
});
const oneCourt = G.planRound(six, 1, {});
assert.deepStrictEqual(oneCourt.byes, ["p6", "p5"]);
const oneResult = finish(six, oneCourt, [[11, 7]]);
const oneNext = G.planRound(oneResult.players, 1, { lastPartner: oneResult.lastPartner });
assert.deepStrictEqual(oneNext.matches[0].order, ["p1", "p4", "p5", "p6"]);
assert.deepStrictEqual(oneNext.byes.slice().sort(), ["p2", "p3"]);

assert.deepStrictEqual(
  G.standings([
    P("hot", 5, { wins: 2, losses: 0, pf: 22, pa: 10 }),
    P("grind", 1, { wins: 3, losses: 1, pf: 44, pa: 30 }),
  ]).map(idsPass),
  ["hot", "grind"]
);
assert.deepStrictEqual(
  G.standings([
    P("close", 1, { wins: 1, losses: 0, pf: 11, pa: 9 }),
    P("blow", 2, { wins: 1, losses: 0, pf: 11, pa: 2 }),
  ]).map(idsPass),
  ["blow", "close"]
);
assert.deepStrictEqual(
  G.standings([
    P("b", 2, { wins: 1, losses: 0, pf: 11, pa: 5 }),
    P("a", 1, { wins: 1, losses: 0, pf: 11, pa: 5 }),
  ]).map(idsPass),
  ["a", "b"]
);

assert.strictEqual(G.choosePattern(["a", "b", "c", "d"], { a: "d", d: "a", b: "c", c: "b" }, {}), 1);
assert.strictEqual(
  G.choosePattern(
    ["a", "b", "c", "d"],
    { a: "d", d: "a", b: "c", c: "b" },
    { a: ["c"], c: ["a"], b: ["d"], d: ["b"] }
  ),
  2
);

assert.strictEqual(G.resolvedWinner({ scoreA: 11, scoreB: 5, winner: "B" }), "A");
assert.strictEqual(G.resolvedWinner({ scoreA: null, scoreB: null, winner: "B" }), "B");
assert.strictEqual(G.resolvedWinner({ scoreA: 10, scoreB: 10, winner: "A" }), null);

const untouched = [P("a", 1), P("b", 2), P("c", 3), P("d", 4)];
const snapshot = JSON.stringify(untouched);
const solo = G.planRound(untouched, 1, {});
solo.matches[0].winner = "A";
G.applyRound(untouched, solo);
assert.strictEqual(JSON.stringify(untouched), snapshot);
assert.strictEqual(G.applyRound(untouched, solo).players[0].wins, 1);
assert.strictEqual(G.applyRound(untouched, solo).players[0].pf, 0);

assert.throws(function () {
  G.applyRound(untouched, G.planRound(untouched, 1, {}));
});

assert.deepStrictEqual(G.preview(10, 3), { spots: 8, courtsUsed: 2, byes: 2, configured: 3 });
assert.strictEqual(G.movementLabel(0, 2), "In from the bench");
assert.strictEqual(G.movementLabel(3, 0), "Out from Court 3");

function idsPass(p) {
  return p.id;
}

console.log("gauntlet rules ok");
