(function () {
  const G = window.Gauntlet;
  const KEY = "gauntlet-session-v1";
  const CLIENT_KEY = "gauntlet-client-id";
  const EXPORT_FORMAT = "gauntlet-session";
  const EXPORT_VERSION = 1;
  const DEMO = ["Alex", "Blake", "Casey", "Drew", "Eden", "Finley", "Gray", "Harper"];
  const SAVE_KEYS = [
    "phase", "title", "courtCount", "mode", "finishTimerEnabled", "finishTimerAutoStart",
    "finishTimerMinutes", "roundTimerEndsAt", "players", "nextId", "roundNumber",
    "current", "completed", "lastPartner", "partnerHistory", "lastCourt", "history",
  ];
  const TIMER_CHOICES = [3, 5, 8, 10, 12, 15];

  const state = defaultState();
  let dragId = null;
  let syncVersion = 0;
  let syncEnabled = false;
  let syncStatus = "local";
  let syncClients = 1;
  let syncTimer = null;
  let pushTimer = null;
  let applyingRemote = false;
  let eventSource = null;
  let pollAbort = null;
  let timerTick = null;

  const clientId = (function () {
    try {
      let id = sessionStorage.getItem(CLIENT_KEY);
      if (!id) {
        id = "c" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
        sessionStorage.setItem(CLIENT_KEY, id);
      }
      return id;
    } catch (err) {
      return "c" + Math.random().toString(36).slice(2, 10);
    }
  })();

  const app = document.getElementById("app");
  const liveStatus = document.getElementById("live-status");

  function defaultState() {
    return {
      phase: "setup",
      title: "Open play",
      courtCount: 2,
      mode: "gauntlet",
      finishTimerEnabled: false,
      finishTimerAutoStart: true,
      finishTimerMinutes: 5,
      roundTimerEndsAt: null,
      players: [],
      nextId: 1,
      roundNumber: 1,
      current: null,
      completed: [],
      lastPartner: {},
      partnerHistory: {},
      lastCourt: {},
      history: [],
      sheet: null,
      sheetTab: "standings",
      confirm: null,
      refocus: null,
      scrollToId: null,
      error: "",
      now: Date.now(),
    };
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function player(id) {
    return state.players.find(function (p) { return p.id === id; });
  }

  function nameOf(id) {
    const found = player(id);
    return found && found.name.trim() ? found.name.trim() : "Player";
  }

  function teamLabel(ids) {
    return ids.map(nameOf).join(" & ");
  }

  function reseat() {
    state.players.forEach(function (p, i) { p.seed = i + 1; });
  }

  function makePlayer(name, seed) {
    return {
      id: "p" + state.nextId++,
      name: name,
      seed: seed,
      wins: 0,
      losses: 0,
      pf: 0,
      pa: 0,
      available: true,
    };
  }

  function snapshot() {
    const data = {};
    SAVE_KEYS.forEach(function (key) { data[key] = state[key]; });
    return data;
  }

  function normalizeSession(data) {
    if (!data || typeof data !== "object") return null;
    const next = Object.assign({}, data);
    next.players = Array.isArray(data.players)
      ? data.players.map(function (p, i) {
          return {
            id: String(p.id || "p" + (i + 1)),
            name: String(p.name || ""),
            seed: Number.isInteger(p.seed) ? p.seed : i + 1,
            wins: p.wins | 0,
            losses: p.losses | 0,
            pf: p.pf | 0,
            pa: p.pa | 0,
            available: p.available !== false,
          };
        })
      : [];
    next.courtCount = Math.min(20, Math.max(1, next.courtCount | 0 || 2));
    next.mode = G.normalizeMode(next.mode);
    next.finishTimerEnabled = next.finishTimerEnabled === true;
    next.finishTimerAutoStart = next.finishTimerAutoStart !== false;
    next.finishTimerMinutes = TIMER_CHOICES.indexOf(next.finishTimerMinutes | 0) >= 0
      ? (next.finishTimerMinutes | 0)
      : 5;
    next.roundTimerEndsAt = next.roundTimerEndsAt == null ? null : Number(next.roundTimerEndsAt);
    if (next.roundTimerEndsAt != null && !Number.isFinite(next.roundTimerEndsAt)) next.roundTimerEndsAt = null;
    next.title = next.title || "Open play";
    next.nextId = next.nextId | 0 || 1;
    next.partnerHistory = next.partnerHistory || {};
    next.lastPartner = next.lastPartner || {};
    next.lastCourt = next.lastCourt || {};
    next.completed = next.completed || [];
    next.history = next.history || [];
    next.roundNumber = next.roundNumber | 0 || 1;
    if (next.phase !== "live" && next.phase !== "setup") next.phase = "setup";
    if (next.phase === "live" && (!next.current || !Array.isArray(next.current.matches))) {
      next.current = G.planRound(next.players, next.courtCount, roundMeta(next));
    }
    return next;
  }

  function roundMeta(source) {
    const src = source || state;
    const completed = src.completed || [];
    const previousRound = completed.length ? completed[completed.length - 1] : null;
    return {
      mode: G.normalizeMode(src.mode),
      lastPartner: src.lastPartner || {},
      partnerHistory: src.partnerHistory || {},
      lastCourt: src.lastCourt || {},
      previousRound: previousRound,
    };
  }

  function clearRoundTimer() {
    state.roundTimerEndsAt = null;
  }

  function canArmFinishTimer() {
    return !!(
      state.finishTimerEnabled &&
      state.phase === "live" &&
      state.current &&
      state.current.matches &&
      state.current.matches.length > 1 &&
      G.finishedCourtCount(state.current) < state.current.matches.length
    );
  }

  function startFinishTimer() {
    if (!canArmFinishTimer() || state.roundTimerEndsAt) return;
    state.roundTimerEndsAt = Date.now() + state.finishTimerMinutes * 60 * 1000;
    persist();
    render();
  }

  function maybeStartFinishTimer() {
    if (!state.finishTimerEnabled || !state.finishTimerAutoStart) return;
    if (!canArmFinishTimer() || state.roundTimerEndsAt) return;
    const finished = G.finishedCourtCount(state.current);
    if (finished < 1) return;
    state.roundTimerEndsAt = Date.now() + state.finishTimerMinutes * 60 * 1000;
  }

  function timerRemainingMs() {
    if (!state.roundTimerEndsAt) return null;
    return state.roundTimerEndsAt - (state.now || Date.now());
  }

  function formatTimer(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return m + ":" + String(s).padStart(2, "0");
  }

  function ensureTimerTick() {
    const need = state.phase === "live" && state.finishTimerEnabled && state.roundTimerEndsAt;
    if (need && !timerTick) {
      timerTick = setInterval(function () {
        state.now = Date.now();
        if (state.phase === "live" && state.finishTimerEnabled) render();
      }, 1000);
    }
    if (!need && timerTick) {
      clearInterval(timerTick);
      timerTick = null;
    }
  }

  function timerBanner() {
    if (!state.finishTimerEnabled || state.phase !== "live") return "";
    const left = timerRemainingMs();
    if (left == null) {
      if (!canArmFinishTimer()) return "";
      const autoNote = state.finishTimerAutoStart
        ? "Auto-starts when the first court finishes, or start it now."
        : "Waiting for Start — will not begin on its own.";
      return (
        '<div class="timer-arm" role="status">' +
          "<div><strong>Finish clock</strong><span>" + state.finishTimerMinutes + " min · " + esc(autoNote) + "</span></div>" +
          '<button type="button" class="ghost" data-action="start-finish-timer">Start</button>' +
        "</div>"
      );
    }
    if (left <= 0) {
      return (
        '<div class="timer-banner expired" role="status">' +
          "<strong>Time</strong><span>0:00</span>" +
          "<em>Remaining courts should finish now.</em>" +
          '<button type="button" class="text-btn" data-action="clear-finish-timer">Dismiss</button>' +
        "</div>"
      );
    }
    return (
      '<div class="timer-banner' + (left <= 30000 ? " urgent" : "") + '" role="status">' +
        "<strong>Finish clock</strong><span>" + formatTimer(left) + "</span>" +
        "<em>" + state.finishTimerMinutes + "-minute limit for remaining courts.</em>" +
        '<button type="button" class="text-btn" data-action="clear-finish-timer">Cancel</button>' +
      "</div>"
    );
  }

  function applySession(data, opts) {
    const next = normalizeSession(data);
    if (!next) return false;
    const keepSheet = state.sheet;
    const keepTab = state.sheetTab;
    const keepConfirm = state.confirm;
    SAVE_KEYS.forEach(function (key) { state[key] = next[key]; });
    if (!(opts && opts.resetUi)) {
      state.sheet = keepSheet;
      state.sheetTab = keepTab;
      state.confirm = keepConfirm;
    } else {
      state.sheet = null;
      state.sheetTab = "standings";
      state.confirm = null;
    }
    state.error = "";
    return true;
  }

  function persistLocal() {
    try {
      localStorage.setItem(KEY, JSON.stringify(snapshot()));
    } catch (err) {
      /* private mode / full disk */
    }
  }

  function persist(opts) {
    persistLocal();
    if (!syncEnabled || applyingRemote) return;
    const delay = opts && opts.immediate ? 0 : 180;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(pushSession, delay);
  }

  function loadLocal() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      return applySession(data, { resetUi: true });
    } catch (err) {
      localStorage.removeItem(KEY);
      return false;
    }
  }

  function syncLabel() {
    if (!syncEnabled) return "Saved on this device only. Run server.py to share live across Wi‑Fi.";
    if (syncStatus === "connected") {
      const n = Math.max(1, syncClients);
      return "Live sync on · " + n + (n === 1 ? " device" : " devices") + " sharing this session.";
    }
    if (syncStatus === "connecting") return "Connecting to live sync…";
    return "Sync paused — changes stay on this device until the host reconnects.";
  }

  function syncPill() {
    if (!syncEnabled) return "";
    const label =
      syncStatus === "connected"
        ? "Live · " + Math.max(1, syncClients)
        : syncStatus === "connecting"
          ? "Connecting"
          : "Offline";
    return '<span class="sync-pill ' + syncStatus + '" title="' + esc(syncLabel()) + '">' + esc(label) + "</span>";
  }

  async function pushSession() {
    if (!syncEnabled || applyingRemote) return;
    pushTimer = null;
    try {
      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: clientId, session: snapshot() }),
      });
      if (!res.ok) throw new Error("push failed");
      const payload = await res.json();
      syncVersion = payload.version | 0;
      syncClients = payload.clients | 0 || 1;
      syncStatus = "connected";
    } catch (err) {
      syncStatus = "offline";
      render();
    }
  }

  function sameSession(a, b) {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch (err) {
      return false;
    }
  }

  function receiveRemote(payload) {
    if (!payload || !payload.sync) return;
    const version = payload.version | 0;
    const nextClients = payload.clients | 0 || 1;
    const was = syncStatus;
    const prevClients = syncClients;
    syncStatus = "connected";
    if (version < syncVersion) {
      if (was !== syncStatus) render();
      return;
    }
    if (version === syncVersion) {
      syncClients = nextClients;
      if (was !== "connected" || prevClients !== syncClients) render();
      return;
    }
    syncClients = nextClients;
    syncVersion = version;
    if (payload.session == null) {
      if (state.players.length || state.phase === "live") {
        applyingRemote = true;
        const fresh = defaultState();
        SAVE_KEYS.forEach(function (key) { state[key] = fresh[key]; });
        state.sheet = null;
        state.confirm = null;
        persistLocal();
        applyingRemote = false;
        render({ toTop: true });
      }
      return;
    }
    const incoming = normalizeSession(payload.session);
    if (!incoming) return;
    if (sameSession(incoming, snapshot())) {
      persistLocal();
      render();
      return;
    }
    const focus = document.activeElement;
    const typing =
      focus &&
      focus.dataset &&
      (focus.dataset.field === "player-name" || focus.dataset.field === "title" || focus.dataset.score);
    applyingRemote = true;
    applySession(incoming);
    persistLocal();
    applyingRemote = false;
    if (typing && focus.dataset.focus) state.refocus = focus.dataset.focus;
    render();
  }

  function stopSyncStreams() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (pollAbort) {
      pollAbort.abort();
      pollAbort = null;
    }
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
  }

  function schedulePoll() {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(pollLoop, 400);
  }

  async function pollLoop() {
    if (!syncEnabled) return;
    pollAbort = new AbortController();
    try {
      const res = await fetch(
        "/api/session?wait=1&since=" + syncVersion + "&clientId=" + encodeURIComponent(clientId),
        { signal: pollAbort.signal }
      );
      if (!res.ok) throw new Error("poll failed");
      const payload = await res.json();
      receiveRemote(payload);
    } catch (err) {
      if (err && err.name === "AbortError") return;
      syncStatus = "offline";
      render();
      syncTimer = setTimeout(pollLoop, 2000);
      return;
    }
    schedulePoll();
  }

  function startEventStream() {
    if (!window.EventSource) {
      schedulePoll();
      return;
    }
    stopSyncStreams();
    eventSource = new EventSource("/api/events?clientId=" + encodeURIComponent(clientId));
    eventSource.addEventListener("session", function (event) {
      try {
        receiveRemote(JSON.parse(event.data));
      } catch (err) {
        /* ignore bad frames */
      }
    });
    eventSource.onerror = function () {
      syncStatus = "offline";
      render();
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
      schedulePoll();
    };
  }

  async function connectSync() {
    syncStatus = "connecting";
    try {
      const info = await fetch("/api/info", { cache: "no-store" });
      if (!info.ok) throw new Error("no sync");
      const meta = await info.json();
      if (!meta || !meta.sync) throw new Error("no sync");
      syncEnabled = true;
      const res = await fetch("/api/session?clientId=" + encodeURIComponent(clientId), { cache: "no-store" });
      const payload = await res.json();
      syncVersion = payload.version | 0;
      syncClients = payload.clients | 0 || 1;
      syncStatus = "connected";
      if (payload.session) {
        applyingRemote = true;
        applySession(payload.session, { resetUi: true });
        persistLocal();
        applyingRemote = false;
      } else if (state.players.length || state.phase === "live") {
        await pushSession();
      }
      startEventStream();
      render();
    } catch (err) {
      syncEnabled = false;
      syncStatus = "local";
      stopSyncStreams();
      render();
    }
  }

  async function clearRemoteSession() {
    if (!syncEnabled) return;
    try {
      await fetch("/api/session/clear", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: clientId }),
      });
    } catch (err) {
      /* local clear still happens */
    }
  }

  function roundClean() {
    if (!state.current || !state.current.matches) return true;
    return state.current.matches.every(function (m) {
      return m.winner == null && m.scoreA == null && m.scoreB == null;
    });
  }

  function currentIds() {
    const ids = {};
    if (!state.current) return ids;
    (state.current.byes || []).forEach(function (id) { ids[id] = true; });
    (state.current.matches || []).forEach(function (m) {
      m.teamA.concat(m.teamB).forEach(function (id) { ids[id] = true; });
    });
    return ids;
  }

  function namesValid() {
    return state.players.length >= 4 && state.players.every(function (p) { return p.name.trim(); });
  }

  function announce(message) {
    if (liveStatus && liveStatus.textContent !== message) liveStatus.textContent = message;
  }

  function render(opts) {
    const focus = document.activeElement;
    const previousKey = focus && focus.dataset ? focus.dataset.focus : null;
    const pos = focus && typeof focus.selectionStart === "number" ? focus.selectionStart : null;
    const scroll = window.scrollY;
    const refocus = state.refocus;
    const scrollToId = state.scrollToId;
    state.refocus = null;
    state.scrollToId = null;
    state.now = Date.now();
    document.body.classList.toggle("has-dock", state.phase === "live");
    document.body.classList.toggle("sheet-open", state.sheet === "open");
    document.title = (state.title || "Gauntlet") + (state.phase === "live" ? " · Round " + state.roundNumber : "");
    app.innerHTML = state.phase === "live" ? liveView() : setupView();
    ensureTimerTick();
    const key = refocus || previousKey;
    if (key && window.CSS && CSS.escape) {
      const next = app.querySelector('[data-focus="' + CSS.escape(key) + '"]');
      if (next) {
        next.focus();
        if (pos != null && next.setSelectionRange) {
          const at = Math.min(pos, next.value.length);
          try { next.setSelectionRange(at, at); } catch (err) { /* number-like inputs */ }
        }
      }
    }
    if (scrollToId) {
      const row = document.getElementById("seed-" + scrollToId);
      if (row) row.scrollIntoView({ block: "nearest" });
    }
    if (opts && opts.toTop) window.scrollTo(0, 0);
    else window.scrollTo(0, scroll);
    announce(state.phase === "live" ? statusText() : previewSentence());
  }

  function previewSentence() {
    const count = state.players.length;
    const info = G.preview(count, state.courtCount);
    if (count < 4) return "Add at least 4 players. Seed 1 is your strongest player.";
    if (state.players.some(function (p) { return !p.name.trim(); })) {
      return "Give every seed a name, then start round 1.";
    }
    const courtWord = info.courtsUsed === 1 ? "court" : "courts";
    let text = "Round 1 uses " + info.courtsUsed + " " + courtWord + ". Seeds 1–4 start on Court 1.";
    if (info.courtsUsed > 1) text += " The next seeds follow in order.";
    if (info.byes) {
      text += " " + info.byes + (info.byes === 1 ? " player sits" : " players sit") + " each round, rotating so games stay even.";
    }
    const idle = info.configured - info.courtsUsed;
    if (idle > 0) {
      text += " " + idle + (idle === 1 ? " court stays empty" : " courts stay empty") + " until more players arrive.";
    }
    return text;
  }

  function setupView() {
    const startDisabled = namesValid() ? "" : "disabled";
    return (
      '<main class="wrap">' +
        '<section class="hero">' +
          '<p class="eyebrow">Pickleball round robin</p>' +
          '<h1>Gauntlet</h1>' +
          '<p class="lede">Put players in by seed, set the courts, and each round moves people based on who won and who lost.</p>' +
        "</section>" +
        '<section class="card">' +
          '<label class="kicker" for="title">Session</label>' +
          '<input class="title-input" id="title" data-field="title" data-focus="title" value="' + esc(state.title) + '" maxlength="60">' +
          '<div class="controls">' +
            '<div><h2>Courts</h2><p class="hint">Court 1 is the top court.</p></div>' +
            stepper(state.courtCount, "courts") +
          "</div>" +
          modePicker() +
          timerSettings() +
          '<div class="section-head"><h2>Seeds</h2><span class="count-note">' + state.players.length + " players</span></div>" +
          '<p class="preview">' + esc(previewSentence()) + "</p>" +
          '<ol class="seed-list">' + state.players.map(seedRow).join("") + "</ol>" +
          '<div class="add-row">' +
            '<input id="new-name" class="js-add" data-focus="new-name" placeholder="Add a player" maxlength="40" autocomplete="off">' +
            '<button type="button" class="ghost" data-action="add-one">Add</button>' +
          "</div>" +
          '<details class="details"><summary>Paste a list</summary>' +
            '<textarea id="paste-box" placeholder="One name per line, strongest first"></textarea>' +
            '<button type="button" class="ghost" data-action="paste-add">Add these names</button>' +
          "</details>" +
          '<details class="details"><summary>How players move</summary>' +
            "<ol class=\"rules\">" +
              "<li>Round 1 fills courts in seed order for every mode. Court 1 gets seeds 1–4.</li>" +
              "<li><strong>Gauntlet</strong> reseeds each round by win percentage so winners face tougher opponents.</li>" +
              "<li><strong>King of the Hill</strong> moves winning pairs up one court and losing pairs down one court.</li>" +
              "<li><strong>Ladder</strong> uses the same court climb/drop, then splits partners on arrival.</li>" +
              "<li>Optional finish clock (off by default): auto-start on first finished court, or tap Start manually.</li>" +
              "<li>Extra players sit, and the bench rotates so everyone plays a similar number of games.</li>" +
            "</ol>" +
          "</details>" +
          transferPanel() +
          (state.error ? '<p class="error">' + esc(state.error) + "</p>" : "") +
          '<div class="actions">' +
            (state.players.length < 4
              ? '<button type="button" class="ghost" data-action="demo">Load 8 demo players</button>'
              : "") +
            '<button type="button" class="primary" data-action="start" ' + startDisabled + ">Start round 1</button>" +
          "</div>" +
          (state.players.length
            ? '<button type="button" class="text-btn" data-action="clear-seeds">Clear seeds</button>'
            : "") +
          syncPill() +
          '<p class="saved">' + esc(syncLabel()) + "</p>" +
        "</section>" +
      "</main>"
    );
  }

  function seedRow(p) {
    const index = state.players.findIndex(function (item) { return item.id === p.id; });
    return (
      '<li class="seed" id="seed-' + esc(p.id) + '" data-row="' + esc(p.id) + '">' +
        '<span class="seed-no">' + p.seed + "</span>" +
        '<span class="drag" draggable="true" data-drag="' + esc(p.id) + '" title="Drag to reorder" aria-hidden="true">⋮⋮</span>' +
        '<input data-field="player-name" data-id="' + esc(p.id) + '" data-focus="name-' + esc(p.id) + '" value="' + esc(p.name) + '" maxlength="40" aria-label="Seed ' + p.seed + ' name">' +
        '<span class="seed-actions">' +
          '<button type="button" class="icon-btn" data-action="nudge" data-dir="-1" data-id="' + esc(p.id) + '" aria-label="Move ' + esc(p.name || "player") + ' up a seed"' + (index === 0 ? " disabled" : "") + ">↑</button>" +
          '<button type="button" class="icon-btn" data-action="nudge" data-dir="1" data-id="' + esc(p.id) + '" aria-label="Move ' + esc(p.name || "player") + ' down a seed"' + (index === state.players.length - 1 ? " disabled" : "") + ">↓</button>" +
          '<button type="button" class="icon-btn" data-action="remove" data-id="' + esc(p.id) + '" aria-label="Remove ' + esc(p.name || "player") + '">×</button>' +
        "</span>" +
      "</li>"
    );
  }

  function stepper(value, action) {
    return (
      '<div class="stepper">' +
        '<button type="button" data-action="' + action + '-dec" aria-label="Fewer courts"' + (value <= 1 ? " disabled" : "") + ">−</button>" +
        "<strong>" + value + "</strong>" +
        '<button type="button" data-action="' + action + '-inc" aria-label="More courts"' + (value >= 20 ? " disabled" : "") + ">+</button>" +
      "</div>"
    );
  }

  function modePicker() {
    const modes = ["gauntlet", "king", "ladder"];
    const cards = modes.map(function (id) {
      const info = G.modeInfo(id);
      const selected = G.normalizeMode(state.mode) === id;
      return (
        '<button type="button" class="mode-card' + (selected ? " selected" : "") + '" data-action="set-mode" data-mode="' + id + '" aria-pressed="' + selected + '">' +
          "<strong>" + esc(info.label) + "</strong>" +
          "<span>" + esc(info.blurb) + "</span>" +
        "</button>"
      );
    }).join("");
    return '<div class="mode-block"><h2>Game mode</h2><div class="mode-grid">' + cards + "</div></div>";
  }

  function timerSettings() {
    const opts = TIMER_CHOICES.map(function (mins) {
      return '<option value="' + mins + '"' + (state.finishTimerMinutes === mins ? " selected" : "") + ">" + mins + " min</option>";
    }).join("");
    return (
      '<div class="timer-settings">' +
        '<label class="check-row">' +
          '<input type="checkbox" data-field="finish-timer"' + (state.finishTimerEnabled ? " checked" : "") + ">" +
          "<span>Use a finish clock</span>" +
        "</label>" +
        (state.finishTimerEnabled
          ? '<div class="timer-options">' +
              '<label class="timer-length">Clock length <select data-field="timer-minutes">' + opts + "</select></label>" +
              '<label class="check-row">' +
                '<input type="checkbox" data-field="finish-timer-auto"' + (state.finishTimerAutoStart ? " checked" : "") + ">" +
                "<span>Start automatically when the first court finishes</span>" +
              "</label>" +
              (state.finishTimerAutoStart
                ? ""
                : '<p class="hint">If unchecked, someone taps <strong>Start</strong> on the clock during the round.</p>') +
            "</div>"
          : '<p class="hint">Off by default — turn on only when you want a timed wrap-up for remaining courts.</p>') +
      "</div>"
    );
  }

  function statusText() {
    const matches = (state.current && state.current.matches) || [];
    if (!matches.length) return "A court needs 4 available players.";
    const waiting = matches.filter(function (m) { return !G.resolvedWinner(m); });
    if (!waiting.length) return "Results lock in the next seeding. Wins move up.";
    if (waiting.length === 1) return "Court " + waiting[0].court + " still needs a winner.";
    return waiting.length + " courts still need a winner.";
  }

  function formatPct(p) {
    const games = G.gamesOf(p);
    if (!games) return "—";
    const pct = Math.round((p.wins / games) * 1000) / 10;
    return (pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(1)) + "%";
  }

  function formatDiff(p) {
    const games = G.gamesOf(p);
    if (!games) return "—";
    const avg = Math.round(((p.pf - p.pa) / games) * 10) / 10;
    if (avg === 0) return "0.0";
    return (avg > 0 ? "+" : "") + avg.toFixed(1);
  }

  function movementFor(id, toCourt) {
    if (state.completed.length && !Object.prototype.hasOwnProperty.call(state.lastCourt, id)) {
      return { label: "Just added", kind: "in" };
    }
    const from = Object.prototype.hasOwnProperty.call(state.lastCourt, id) ? state.lastCourt[id] : null;
    return { label: G.movementLabel(from, toCourt), kind: G.movementKind(from, toCourt) };
  }

  function personBlock(id, toCourt) {
    const p = player(id);
    if (!p) return '<div class="person"><span class="nm">Player</span></div>';
    const games = G.gamesOf(p);
    const record = games ? p.wins + "–" + p.losses : "Seed " + p.seed;
    const move = movementFor(id, toCourt);
    return (
      '<div class="person">' +
        '<div class="nm">' + esc(p.name) + ' <span class="rec">' + esc(record) + "</span></div>" +
        (move.label ? '<span class="move ' + esc(move.kind) + '">' + esc(move.label) + "</span>" : "") +
      "</div>"
    );
  }

  function courtCard(match, total) {
    const win = G.resolvedWinner(match);
    const role = total <= 1 ? "Only court" : match.court === 1 ? "Top court" : match.court === total ? "Bottom court" : "Middle court";
    const clean = match.winner == null && match.scoreA == null && match.scoreB == null;
    return (
      '<article class="court" data-top="' + (match.court === 1) + '">' +
        '<header class="court-head"><div class="court-no">Court ' + match.court + '</div><div class="kicker">' + role + "</div></header>" +
        sideBlock(match, "A", win) +
        '<div class="net" aria-hidden="true"><span>vs</span></div>' +
        sideBlock(match, "B", win) +
        '<footer class="court-foot">' +
          '<span class="pattern">' + esc(G.PATTERN_LABELS[match.pattern] || "") + "</span>" +
          "<span>" +
            (clean ? '<button type="button" data-action="switch" data-court="' + match.court + '">Switch partners</button>' : "") +
            (win || match.scoreA != null || match.scoreB != null
              ? '<button type="button" data-action="clear-match" data-court="' + match.court + '">Clear</button>'
              : "") +
          "</span>" +
        "</footer>" +
      "</article>"
    );
  }

  function sideBlock(match, side, win) {
    const ids = side === "A" ? match.teamA : match.teamB;
    const score = side === "A" ? match.scoreA : match.scoreB;
    const won = win === side;
    return (
      '<div class="side-wrap' + (won ? " is-win" : "") + '">' +
        '<button type="button" class="side" data-action="award" data-court="' + match.court + '" data-side="' + side + '" aria-pressed="' + won + '" aria-label="' + (won ? "Winner: " : "Mark winner: ") + esc(teamLabel(ids)) + '">' +
          '<span class="who">' + ids.map(function (id) { return personBlock(id, match.court); }).join("") + "</span>" +
          '<span class="pill">' + (won ? "Winner" : "Mark win") + "</span>" +
        "</button>" +
        '<div class="scorebox">' +
          '<button type="button" data-action="bump" data-court="' + match.court + '" data-side="' + side + '" data-delta="-1" aria-label="Lower score for ' + esc(teamLabel(ids)) + '">−</button>' +
          '<input inputmode="numeric" pattern="[0-9]*" maxlength="2" data-score="' + side + '" data-court="' + match.court + '" data-focus="score-' + match.court + "-" + side + '" value="' + (score == null ? "" : score) + '" aria-label="Score for ' + esc(teamLabel(ids)) + '">' +
          '<button type="button" data-action="bump" data-court="' + match.court + '" data-side="' + side + '" data-delta="1" aria-label="Raise score for ' + esc(teamLabel(ids)) + '">+</button>' +
        "</div>" +
      "</div>"
    );
  }

  function liveView() {
    const round = state.current || { matches: [], byes: [], courtsUsed: 0 };
    const total = round.matches.length;
    const ready = G.roundReady(round);
    const ranked = G.standings(state.players);
    const leader = ranked[0];
    const anyGames = state.players.some(function (p) { return G.gamesOf(p) > 0; });
    const playingNow = currentIds();
    const unavailable = state.players.filter(function (p) {
      return p.available === false && !playingNow[p.id];
    });
    let courts = "";
    if (!total) {
      courts =
        '<section class="empty"><h2>Need a court</h2><p>Four available players make a game. Add someone or mark players in.</p></section>';
    } else {
      courts = '<div class="court-grid">' + round.matches.map(function (m) { return courtCard(m, total); }).join("") + "</div>";
    }
    const modeLabel = G.modeInfo(state.mode).label;
    const legend = G.legendFor(state.mode, state.completed.length > 0);
    return (
      '<main class="wrap">' +
        '<header class="top">' +
          '<div class="brand"><span class="ball" aria-hidden="true"></span><div>' +
            '<p class="eyebrow">' + esc(state.title || "Gauntlet") + " · " + esc(modeLabel) + "</p>" +
            "<h1>Round " + state.roundNumber + "</h1>" +
          "</div></div>" +
          '<div class="top-actions">' +
            syncPill() +
            '<button type="button" data-action="open-sheet" data-tab="standings">Board</button>' +
            '<button type="button" data-action="open-sheet" data-tab="players">Players</button>' +
          "</div>" +
        "</header>" +
        (anyGames && leader
          ? '<button type="button" class="leader-bar" data-action="open-sheet" data-tab="standings"><span>Leading</span><strong>' + esc(leader.name) + "</strong><span>" + leader.wins + "–" + leader.losses + " · " + formatPct(leader) + "</span></button>"
          : "") +
        (state.error ? '<p class="error">' + esc(state.error) + "</p>" : "") +
        timerBanner() +
        '<p class="legend">' + esc(legend) + "</p>" +
        '<p class="status">' + esc(statusText()) + "</p>" +
        courts +
        benchBlock(round, unavailable) +
      "</main>" +
      '<div class="dock"><div class="dock-inner">' +
        '<button type="button" class="ghost" data-action="undo"' + (state.history.length ? "" : " disabled") + ">Undo</button>" +
        '<button type="button" class="primary" data-action="primary"' + (!total || ready ? "" : " disabled") + ">" +
          (total ? "Next round" : "Build round") +
        "</button>" +
      "</div></div>" +
      (state.sheet === "open" ? sheetView() : "")
    );
  }

  function benchBlock(round, unavailable) {
    const byes = round.byes || [];
    if (!byes.length && !unavailable.length) return "";
    const items = byes.map(function (id) {
      const move = movementFor(id, 0);
      return (
        '<li class="bench-item"><span><strong>' + esc(nameOf(id)) + "</strong></span>" +
          (move.label ? '<span class="move ' + esc(move.kind) + '">' + esc(move.label) + "</span>" : "") +
        "</li>"
      );
    }).join("");
    return (
      '<section class="bench">' +
        (byes.length ? "<h2>Sitting out</h2><ul class=\"bench-list\">" + items + "</ul><p class=\"hint\">The bench rotates. Players with fewer games get back on court.</p>" : "") +
        (unavailable.length
          ? '<p class="out-note">Out of the draw: ' + esc(unavailable.map(function (p) { return p.name; }).join(", ")) + "</p>"
          : "") +
      "</section>"
    );
  }

  function sheetView() {
    const tab = state.sheetTab || "standings";
    return (
      '<div class="backdrop" data-action="close-sheet"></div>' +
      '<aside class="sheet" role="dialog" aria-modal="true" aria-label="Session board">' +
        '<div class="sheet-head"><h2>Board</h2><button type="button" class="icon-btn" data-action="close-sheet" aria-label="Close">×</button></div>' +
        '<div class="tabs" role="tablist">' +
          tabButton("standings", "Standings", tab) +
          tabButton("results", "Results", tab) +
          tabButton("players", "Players", tab) +
        "</div>" +
        (tab === "results" ? resultsPane() : tab === "players" ? playersPane() : standingsPane()) +
      "</aside>"
    );
  }

  function tabButton(id, label, current) {
    return '<button type="button" class="tab" role="tab" data-action="tab" data-tab="' + id + '" aria-selected="' + (current === id) + '">' + label + "</button>";
  }

  function standingsPane() {
    const ranked = G.standings(state.players);
    const anyGames = ranked.some(function (p) { return G.gamesOf(p) > 0; });
    const scored = ranked.some(function (p) { return p.pf || p.pa; });
    const leader = ranked[0];
    if (!ranked.length) return "<p>Add players to build a board.</p>";
    const lead = anyGames
      ? '<div class="leader-card"><p class="eyebrow">Leading</p><h3>' + esc(leader.name) + "</h3><p>" + leader.wins + "–" + leader.losses + " · " + formatPct(leader) + (scored ? " · " + formatDiff(leader) : "") + "</p></div>"
      : '<div class="leader-card"><p class="eyebrow">Top seed</p><h3>' + esc(leader.name) + "</h3><p>No games yet. Standings start after this round.</p></div>";
    const rows = ranked.map(function (p, i) {
      return (
        '<li class="board-row' + (i === 0 ? " lead" : "") + '">' +
          '<span class="board-rank">' + (i + 1) + "</span>" +
          '<span><span class="nm">' + esc(p.name) + '</span><span class="sub">Seed ' + p.seed + (scored && G.gamesOf(p) ? " · " + formatDiff(p) : "") + "</span></span>" +
          '<span class="record"><strong>' + p.wins + "–" + p.losses + "</strong><span>" + formatPct(p) + "</span></span>" +
        "</li>"
      );
    }).join("");
    return (
      lead +
      '<ol class="board-list">' + rows + "</ol>" +
      '<p class="hint">Ranked by win percentage, then average point margin, then original seed. A short unbeaten run can sit above a longer record until more rounds are played.' +
        (scored ? "" : " Enter scores if you want the margin to break ties.") +
      "</p>"
    );
  }

  function resultLine(match) {
    const winner = match.winner === "B" ? match.teamB : match.teamA;
    const loser = match.winner === "B" ? match.teamA : match.teamB;
    let text = teamLabel(winner) + " def. " + teamLabel(loser);
    if (Number.isInteger(match.scoreA) && Number.isInteger(match.scoreB) && match.scoreA !== match.scoreB) {
      text += " " + Math.max(match.scoreA, match.scoreB) + "–" + Math.min(match.scoreA, match.scoreB);
    }
    return text;
  }

  function resultsPane() {
    if (!state.completed.length) return '<p class="hint">Finished rounds show up here.</p>';
    return '<div class="log-list">' + state.completed.slice().reverse().map(function (round) {
      const lines = round.matches.map(function (m) {
        return "<p><strong>Court " + m.court + ".</strong> " + esc(resultLine(m)) + "</p>";
      }).join("");
      const byeText = round.byes && round.byes.length
        ? "<p>Sitting: " + esc(round.byes.map(nameOf).join(", ")) + "</p>"
        : "";
      return '<article class="log-card"><h3>Round ' + round.number + "</h3>" + lines + byeText + "</article>";
    }).join("") + "</div>";
  }

  function playersPane() {
    const roster = state.players.slice().sort(function (a, b) { return a.seed - b.seed; });
    const canEditSeeds = state.completed.length === 0 && roundClean();
    const rows = roster.map(function (p) {
      const games = G.gamesOf(p);
      const removable = games === 0 && (roundClean() || !currentIds()[p.id]);
      return (
        '<li class="roster-row">' +
          '<span class="mini-seed">' + p.seed + "</span>" +
          '<input data-field="player-name" data-id="' + esc(p.id) + '" data-focus="roster-' + esc(p.id) + '" value="' + esc(p.name) + '" maxlength="40" aria-label="Name for seed ' + p.seed + '">' +
          '<span class="rec">' + (games ? p.wins + "–" + p.losses : "New") + "</span>" +
          '<button type="button" class="switch' + (p.available ? " on" : "") + '" data-action="toggle" data-id="' + esc(p.id) + '" aria-pressed="' + p.available + '">' + (p.available ? "In" : "Out") + "</button>" +
          (removable ? '<button type="button" class="icon-btn" data-action="remove" data-id="' + esc(p.id) + '" aria-label="Remove ' + esc(p.name) + '">×</button>' : "") +
        "</li>"
      );
    }).join("");
    return (
      "<label class=\"kicker\" for=\"live-title\">Session</label>" +
      '<input class="title-input" id="live-title" data-field="title" data-focus="live-title" value="' + esc(state.title) + '" maxlength="60">' +
      '<div class="controls"><div><h2>Courts</h2><p class="hint">' + (roundClean() ? "Updates this round, since no scores are in yet." : "Applies when you build the next round.") + "</p></div>" + stepper(state.courtCount, "courts") + "</div>" +
      '<p class="hint">Mode: <strong>' + esc(G.modeInfo(state.mode).label) + "</strong>. Change mode before starting a new session.</p>" +
      timerSettings() +
      '<div class="inline-head"><h2>Players</h2></div>' +
      '<ul class="roster">' + rows + "</ul>" +
      '<div class="add-row"><input id="live-add" class="js-add" data-focus="live-add" placeholder="Late player" maxlength="40" autocomplete="off"><button type="button" class="ghost" data-action="add-one">Add</button></div>' +
      '<p class="hint">Out players leave on the next round. If this round has no results yet, the courts update now. Original seed stays the tiebreaker.</p>' +
      '<p class="hint">Wins move players toward Court 1. Losses move them down. The same partnership is avoided next round when another close pairing exists.</p>' +
      transferPanel() +
      (state.error ? '<p class="error">' + esc(state.error) + "</p>" : "") +
      (canEditSeeds ? '<button type="button" class="ghost" data-action="back-to-seeds">Back to seeding</button>' : "") +
      (state.confirm === "reset"
        ? '<div class="confirm-row"><p>Clear this session and all scores?</p><button type="button" class="danger" data-action="reset-yes">Yes, start over</button><button type="button" class="ghost" data-action="confirm-cancel">Cancel</button></div>'
        : '<button type="button" class="text-btn" data-action="reset-ask">Reset session</button>') +
      '<p class="saved">' + esc(syncLabel()) + "</p>"
    );
  }

  function setCourts(next) {
    state.courtCount = Math.min(20, Math.max(1, next));
    if (state.phase === "live" && roundClean()) rebuild(false);
    persist();
    render();
  }

  function addNames(text, atEnd) {
    const parts = String(text).split(/[\n,]/).map(function (part) { return part.trim(); }).filter(Boolean);
    if (!parts.length) return;
    parts.forEach(function (name) {
      const trimmed = name.slice(0, 40);
      if (state.phase === "live") {
        const seed = state.players.reduce(function (max, p) { return Math.max(max, p.seed); }, 0) + 1;
        state.players.push(makePlayer(trimmed, seed));
      } else {
        state.players.push(makePlayer(trimmed, state.players.length + 1));
      }
    });
    if (state.phase !== "live") reseat();
    state.scrollToId = state.players[state.players.length - 1].id;
    state.refocus = state.phase === "live" ? "live-add" : "new-name";
    if (state.phase === "live" && roundClean()) rebuild(false);
    persist();
    render();
    if (atEnd) { /* names already added in order */ }
  }

  function addOne() {
    const input = document.querySelector(".js-add");
    if (!input) return;
    addNames(input.value);
  }

  function start() {
    if (!namesValid()) return;
    state.players.forEach(function (p) { p.name = p.name.trim(); });
    reseat();
    state.phase = "live";
    state.roundNumber = 1;
    state.completed = [];
    state.lastPartner = {};
    state.partnerHistory = {};
    state.lastCourt = {};
    state.history = [];
    state.sheet = null;
    state.error = "";
    clearRoundTimer();
    state.current = G.planRound(state.players, state.courtCount, roundMeta());
    persist();
    render({ toTop: true });
  }

  function rebuild(doRender) {
    if (state.phase !== "live" || !roundClean()) return;
    state.current = G.planRound(state.players, state.courtCount, roundMeta());
    clearRoundTimer();
    state.error = "";
    persist();
    if (doRender !== false) render();
  }

  function summarize(round, number) {
    return {
      number: number,
      matches: round.matches.map(function (m) {
        return {
          court: m.court,
          teamA: m.teamA.slice(),
          teamB: m.teamB.slice(),
          scoreA: m.scoreA,
          scoreB: m.scoreB,
          winner: G.resolvedWinner(m),
        };
      }),
      byes: (round.byes || []).slice(),
    };
  }

  function nextRound() {
    if (!G.roundReady(state.current)) return;
    try {
      state.history.push(clone({
        players: state.players,
        current: state.current,
        roundNumber: state.roundNumber,
        completed: state.completed,
        lastPartner: state.lastPartner,
        partnerHistory: state.partnerHistory,
        lastCourt: state.lastCourt,
        courtCount: state.courtCount,
        mode: state.mode,
        finishTimerEnabled: state.finishTimerEnabled,
        finishTimerAutoStart: state.finishTimerAutoStart,
        finishTimerMinutes: state.finishTimerMinutes,
        roundTimerEndsAt: state.roundTimerEndsAt,
      }));
      if (state.history.length > 20) state.history.shift();
      const applied = G.applyRound(state.players, state.current);
      state.completed.push(summarize(state.current, state.roundNumber));
      state.players = applied.players;
      state.partnerHistory = G.rememberPartners(state.partnerHistory, applied.lastPartner);
      state.lastPartner = applied.lastPartner;
      state.lastCourt = Object.assign({}, state.lastCourt, applied.lastCourt);
      state.roundNumber += 1;
      clearRoundTimer();
      state.current = G.planRound(state.players, state.courtCount, roundMeta());
      state.error = "";
      persist();
      render({ toTop: true });
    } catch (err) {
      state.error = err.message || "Could not build the next round.";
      render();
    }
  }

  function undo() {
    const snap = state.history.pop();
    if (!snap) return;
    state.players = snap.players;
    state.current = snap.current;
    state.roundNumber = snap.roundNumber;
    state.completed = snap.completed;
    state.lastPartner = snap.lastPartner;
    state.partnerHistory = snap.partnerHistory;
    state.lastCourt = snap.lastCourt;
    state.courtCount = snap.courtCount;
    if (snap.mode) state.mode = G.normalizeMode(snap.mode);
    if (snap.finishTimerEnabled != null) state.finishTimerEnabled = snap.finishTimerEnabled === true;
    if (snap.finishTimerAutoStart != null) state.finishTimerAutoStart = snap.finishTimerAutoStart !== false;
    if (snap.finishTimerMinutes) state.finishTimerMinutes = snap.finishTimerMinutes;
    state.roundTimerEndsAt = snap.roundTimerEndsAt == null ? null : snap.roundTimerEndsAt;
    state.error = "";
    persist();
    render({ toTop: true });
  }

  function matchByCourt(court) {
    if (!state.current) return null;
    return state.current.matches.find(function (m) { return m.court === court; });
  }

  function syncWinner(match) {
    if (Number.isInteger(match.scoreA) && Number.isInteger(match.scoreB)) {
      if (match.scoreA > match.scoreB) match.winner = "A";
      else if (match.scoreB > match.scoreA) match.winner = "B";
      else match.winner = null;
    }
  }

  function afterMatchEdit() {
    maybeStartFinishTimer();
    persist();
    render();
  }

  function award(court, side) {
    const match = matchByCourt(court);
    if (!match) return;
    match.winner = side;
    const winKey = side === "A" ? "scoreA" : "scoreB";
    const loseKey = side === "A" ? "scoreB" : "scoreA";
    if (match.scoreA != null || match.scoreB != null) {
      if (match[loseKey] == null) match[loseKey] = 0;
      if (!Number.isInteger(match[winKey]) || match[winKey] <= match[loseKey]) match[winKey] = match[loseKey] + 1;
    }
    syncWinner(match);
    afterMatchEdit();
  }

  function setScore(court, side, raw) {
    const match = matchByCourt(court);
    if (!match) return;
    const key = side === "A" ? "scoreA" : "scoreB";
    const digits = String(raw).replace(/\D/g, "").slice(0, 2);
    match[key] = digits === "" ? null : Number(digits);
    syncWinner(match);
    afterMatchEdit();
  }

  function bump(court, side, delta) {
    const match = matchByCourt(court);
    if (!match) return;
    const key = side === "A" ? "scoreA" : "scoreB";
    const current = match[key];
    let next = current == null ? (delta > 0 ? 1 : null) : current + delta;
    if (next == null || next < 0) match[key] = null;
    else match[key] = Math.min(99, next);
    syncWinner(match);
    afterMatchEdit();
  }

  function switchPartners(court) {
    const match = matchByCourt(court);
    if (!match || match.winner != null || match.scoreA != null || match.scoreB != null) return;
    match.pattern = (match.pattern + 1) % 3;
    const teams = G.teamsFromPattern(match.order, match.pattern);
    match.teamA = teams[0].slice();
    match.teamB = teams[1].slice();
    persist();
    render();
  }

  function clearMatch(court) {
    const match = matchByCourt(court);
    if (!match) return;
    match.winner = null;
    match.scoreA = null;
    match.scoreB = null;
    if (state.current && G.finishedCourtCount(state.current) === 0) clearRoundTimer();
    persist();
    render();
  }

  function togglePlayer(id) {
    const found = player(id);
    if (!found) return;
    found.available = !found.available;
    if (roundClean()) rebuild(false);
    persist();
    render();
  }

  function removePlayer(id) {
    const found = player(id);
    if (!found) return;
    if (state.phase === "live" && G.gamesOf(found) > 0) return;
    if (state.phase === "live" && !roundClean() && currentIds()[id]) return;
    state.players = state.players.filter(function (p) { return p.id !== id; });
    if (state.phase !== "live") reseat();
    if (state.phase === "live" && roundClean()) rebuild(false);
    persist();
    render();
  }

  function nudge(id, dir) {
    if (state.phase !== "setup") return;
    const index = state.players.findIndex(function (p) { return p.id === id; });
    const target = index + dir;
    if (index < 0 || target < 0 || target >= state.players.length) return;
    const row = state.players.splice(index, 1)[0];
    state.players.splice(target, 0, row);
    reseat();
    persist();
    render();
  }

  function resetSession() {
    const fresh = defaultState();
    SAVE_KEYS.forEach(function (key) { state[key] = fresh[key]; });
    state.sheet = null;
    state.confirm = null;
    state.error = "";
    localStorage.removeItem(KEY);
    clearRemoteSession().then(function () {
      persistLocal();
      render({ toTop: true });
    });
    render({ toTop: true });
  }

  function slugTitle() {
    const base = String(state.title || "gauntlet")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
    return base || "gauntlet";
  }

  function exportFilename() {
    const stamp = new Date().toISOString().slice(0, 10);
    return "gauntlet-" + slugTitle() + "-" + stamp + ".json";
  }

  function buildExport() {
    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      session: snapshot(),
    };
  }

  function parseImport(raw) {
    const data = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!data || typeof data !== "object") throw new Error("That file is not a Gauntlet session.");
    let session = data.session;
    if (!session && Array.isArray(data.players)) session = data;
    if (!session || typeof session !== "object") throw new Error("That file is missing session data.");
    if (data.format && data.format !== EXPORT_FORMAT) {
      throw new Error("That file is not a Gauntlet session export.");
    }
    const normalized = normalizeSession(session);
    if (!normalized || !Array.isArray(normalized.players)) {
      throw new Error("That file could not be read as a session.");
    }
    return normalized;
  }

  function exportSession() {
    const payload = buildExport();
    const text = JSON.stringify(payload, null, 2);
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = exportFilename();
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    announce("Session exported as " + exportFilename());
  }

  function hasSessionData() {
    return state.players.length > 0 || state.phase === "live" || (state.completed && state.completed.length > 0);
  }

  function applyImportedSession(session) {
    applyingRemote = true;
    applySession(session, { resetUi: true });
    state.error = "";
    state.confirm = null;
    applyingRemote = false;
    persist({ immediate: true });
    render({ toTop: true });
    announce("Session imported" + (state.title ? ": " + state.title : ""));
  }

  function importSessionText(text) {
    let session;
    try {
      if (!String(text || "").trim()) throw new Error("Paste an export, or choose a .json file.");
      session = parseImport(text);
    } catch (err) {
      const msg = err && err.message ? err.message : "Could not import that file.";
      state.error = /JSON|Unexpected|token/i.test(msg) ? "That does not look like valid Gauntlet export JSON." : msg;
      render();
      return false;
    }
    if (hasSessionData() && !window.confirm("Replace the current session with this import? Players, scores, and rounds will be overwritten.")) {
      return false;
    }
    applyImportedSession(session);
    return true;
  }

  function importSessionFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function () {
      importSessionText(String(reader.result || ""));
    };
    reader.onerror = function () {
      state.error = "Could not read that file.";
      render();
    };
    reader.readAsText(file);
  }

  function transferPanel() {
    return (
      '<details class="details transfer">' +
        "<summary>Export / import session</summary>" +
        '<p class="hint">Download a file with players, scores, and match history. Send it to someone else; they can import it to continue the same session.</p>' +
        '<div class="transfer-actions">' +
          '<button type="button" class="ghost" data-action="export-session"' + (hasSessionData() ? "" : " disabled") + ">Export session</button>" +
          '<button type="button" class="ghost" data-action="import-pick">Import file</button>' +
          '<input class="sr-only" type="file" accept="application/json,.json" data-import-file="1" tabindex="-1" aria-hidden="true">' +
        "</div>" +
        '<label class="kicker" for="import-paste">Or paste export JSON</label>' +
        '<textarea id="import-paste" data-focus="import-paste" placeholder=\'{"format":"gauntlet-session",...}\'></textarea>' +
        '<button type="button" class="ghost" data-action="import-paste">Import pasted JSON</button>' +
      "</details>"
    );
  }

  function onClick(event) {
    const button = event.target.closest("[data-action]");
    if (!button || button.disabled) return;
    const action = button.dataset.action;
    if (action === "add-one") addOne();
    else if (action === "paste-add") addNames((document.getElementById("paste-box") || {}).value || "");
    else if (action === "demo") {
      state.players = DEMO.map(function (name, i) { return makePlayer(name, i + 1); });
      reseat();
      persist();
      render();
    }
    else if (action === "clear-seeds") {
      state.players = [];
      persist();
      render();
    }
    else if (action === "start") start();
    else if (action === "courts-inc") setCourts(state.courtCount + 1);
    else if (action === "courts-dec") setCourts(state.courtCount - 1);
    else if (action === "set-mode") {
      if (state.phase === "live" && state.completed.length) return;
      state.mode = G.normalizeMode(button.dataset.mode);
      if (state.phase === "live" && roundClean()) rebuild(false);
      persist();
      render();
    }
    else if (action === "start-finish-timer") startFinishTimer();
    else if (action === "clear-finish-timer") {
      clearRoundTimer();
      persist();
      render();
    }
    else if (action === "nudge") nudge(button.dataset.id, Number(button.dataset.dir));
    else if (action === "remove") removePlayer(button.dataset.id);
    else if (action === "open-sheet") {
      state.sheet = "open";
      state.sheetTab = button.dataset.tab || "standings";
      render();
    }
    else if (action === "close-sheet") {
      state.sheet = null;
      state.confirm = null;
      render();
    }
    else if (action === "tab") {
      state.sheetTab = button.dataset.tab;
      render();
    }
    else if (action === "award") award(Number(button.dataset.court), button.dataset.side);
    else if (action === "bump") bump(Number(button.dataset.court), button.dataset.side, Number(button.dataset.delta));
    else if (action === "switch") switchPartners(Number(button.dataset.court));
    else if (action === "clear-match") clearMatch(Number(button.dataset.court));
    else if (action === "toggle") togglePlayer(button.dataset.id);
    else if (action === "primary") {
      if (!state.current || !state.current.matches.length) rebuild();
      else nextRound();
    }
    else if (action === "undo") undo();
    else if (action === "back-to-seeds") {
      if (state.completed.length || !roundClean()) return;
      state.phase = "setup";
      state.current = null;
      state.sheet = null;
      persist();
      render({ toTop: true });
    }
    else if (action === "reset-ask") {
      state.confirm = "reset";
      render();
    }
    else if (action === "confirm-cancel") {
      state.confirm = null;
      render();
    }
    else if (action === "reset-yes") resetSession();
    else if (action === "export-session") exportSession();
    else if (action === "import-pick") {
      const input = button.parentElement && button.parentElement.querySelector("[data-import-file]");
      if (input) input.click();
    }
    else if (action === "import-paste") {
      const box = document.getElementById("import-paste");
      importSessionText((box && box.value) || "");
    }
  }

  function onChange(event) {
    const el = event.target;
    if (
      el.dataset &&
      (el.dataset.field === "finish-timer" ||
        el.dataset.field === "finish-timer-auto" ||
        el.dataset.field === "timer-minutes")
    ) {
      onInput(event);
      return;
    }
    const input = el.closest && el.closest("[data-import-file]");
    if (!input || !input.files || !input.files[0]) return;
    importSessionFile(input.files[0]);
    input.value = "";
  }

  function onInput(event) {
    const el = event.target;
    if (el.dataset.field === "title") {
      state.title = el.value;
      persist();
      document.title = (state.title || "Gauntlet") + (state.phase === "live" ? " · Round " + state.roundNumber : "");
      return;
    }
    if (el.dataset.field === "finish-timer") {
      state.finishTimerEnabled = !!el.checked;
      if (!state.finishTimerEnabled) clearRoundTimer();
      persist();
      render();
      return;
    }
    if (el.dataset.field === "finish-timer-auto") {
      state.finishTimerAutoStart = !!el.checked;
      persist();
      render();
      return;
    }
    if (el.dataset.field === "timer-minutes") {
      const mins = Number(el.value);
      if (TIMER_CHOICES.indexOf(mins) >= 0) {
        state.finishTimerMinutes = mins;
        persist();
        render();
      }
      return;
    }
    if (el.dataset.field === "player-name") {
      const found = player(el.dataset.id);
      if (found) {
        found.name = el.value;
        persist();
      }
      return;
    }
    if (el.dataset.score) setScore(Number(el.dataset.court), el.dataset.score, el.value);
  }

  function onKeydown(event) {
    if (event.key === "Escape" && state.sheet) {
      state.sheet = null;
      state.confirm = null;
      render();
      return;
    }
    if (event.key === "Enter" && event.target.classList && event.target.classList.contains("js-add")) {
      event.preventDefault();
      addNames(event.target.value);
    }
  }

  function onDragStart(event) {
    const handle = event.target.closest("[data-drag]");
    if (!handle) return;
    dragId = handle.dataset.drag;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", dragId);
  }

  function onDragOver(event) {
    const row = event.target.closest("[data-row]");
    if (!row || state.phase !== "setup") return;
    event.preventDefault();
    app.querySelectorAll(".seed.drop").forEach(function (el) { el.classList.remove("drop"); });
    row.classList.add("drop");
  }

  function onDrop(event) {
    const row = event.target.closest("[data-row]");
    app.querySelectorAll(".seed.drop").forEach(function (el) { el.classList.remove("drop"); });
    if (!row || !dragId || state.phase !== "setup") return;
    event.preventDefault();
    const from = state.players.findIndex(function (p) { return p.id === dragId; });
    const to = state.players.findIndex(function (p) { return p.id === row.dataset.row; });
    dragId = null;
    if (from < 0 || to < 0 || from === to) return;
    const item = state.players.splice(from, 1)[0];
    state.players.splice(to, 0, item);
    reseat();
    persist();
    render();
  }

  app.addEventListener("click", onClick);
  app.addEventListener("change", onChange);
  app.addEventListener("input", onInput);
  app.addEventListener("keydown", onKeydown);
  app.addEventListener("dragstart", onDragStart);
  app.addEventListener("dragover", onDragOver);
  app.addEventListener("drop", onDrop);
  app.addEventListener("dragend", function () {
    dragId = null;
    app.querySelectorAll(".seed.drop").forEach(function (el) { el.classList.remove("drop"); });
  });

  loadLocal();
  render();
  connectSync();
})();
