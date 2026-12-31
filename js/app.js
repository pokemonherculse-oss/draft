import {
  MAX_PLAYERS,
  TOTAL_WEEKS,
  BUDGET,
  MAX_PICK_MONS,
  ROSTER_SLOTS,
  ADMIN_EMAIL,
  STORAGE_KEY,
  SESSION_KEY,
  LATER_PICK_MS,
  DISCORD_WEBHOOK_POOL_1,
  DISCORD_WEBHOOK_POOL_2
} from "./config.js?v=39";
import { POKEMON_MAP, renderTypes, spriteImg, toShowdownSlug } from "./pokemon.js?v=39";
import {
  state, defaultState, setState, saveState, initFirebase,
  loginAdminWithFirebase, verifyAdminPassword, verifyCurrentAuthUser, registerPlayerWithFirebase, loginPlayerWithFirebase, logoutFirebase,
  getPlayers, getUser, getMeta, shuffle, getSnakeTurn,
  getDraftedInPool, findNextEligible, pickDurationMs, fmtTime,
  generateRoundRobin, getGroupStandings, claimTurnPingLock, canPlayerDraftMore, getMinAvailableCost, markLastPingKeyInFirestore, savePlayerQueue, runLeagueTransaction
} from "./state.js?v=39";
import {
  viewAdmin, viewDraftBoards, viewLeaderboards, viewWeeks,
  viewPlayoffs, viewPlayerDraft, viewPlayerRoster, viewPlayerMatchup,
  viewPool, renderPoolRows, viewAllPlayerNames, viewDiscordPings, viewPlayersPicks, setPlayersPicksFilter, onPlayersPicksSearch
} from "./ui.js?v=39";

let currentUser = null;
let currentTab = "";
let tickTimer = null;

function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(window._t);
  window._t = setTimeout(() => el.classList.add("hidden"), 3200);
}

function updateRegCounter() {
  document.getElementById("regCounter").textContent = `Slots filled: ${getPlayers().length} / ${MAX_PLAYERS}`;
}

function setAuthMode(mode) {
  const L = mode === "login";
  document.getElementById("swLogin").classList.toggle("active", L);
  document.getElementById("swReg").classList.toggle("active", !L);
  document.getElementById("loginForm").classList.toggle("hidden", !L);
  document.getElementById("regForm").classList.toggle("hidden", L);
  updateRegCounter();
}

async function handleRegister(e) {
  e.preventDefault();
  const u = document.getElementById("regUser").value.trim();
  const p = document.getElementById("regPass").value;
  const lower = u.toLowerCase();
  if (lower === ADMIN_EMAIL.toLowerCase() || lower === "admin" || lower === "villadraft") {
    return toast("That username is reserved.");
  }
  if (p.length < 6) return toast("Password must be at least 6 characters.");
  if (getPlayers().length >= MAX_PLAYERS) return toast("All 32 slots are full.");
  if (state.users.some(x => x.username.toLowerCase() === lower)) return toast("Username already taken.");

  try {
    const fbUser = await registerPlayerWithFirebase(u, p);
    const id = fbUser.uid;
    state.users.push({ id, authUid: fbUser.uid, username: u, role: "player" });
    getMeta(id);
    const ok = await saveState(toast);
    e.target.reset();
    updateRegCounter();
    if (ok) {
      toast(`Registered & synced "${u}" (${getPlayers().length}/32)!`);
    }
    finishLogin({ id, authUid: fbUser.uid, username: u, role: "player" });
  } catch (err) {
    console.error("Register error:", err);
    const msg = err?.code ? `Registration failed (${err.code})` : (err?.message || "Registration failed.");
    toast(msg);
  }
}

function saveSession(user) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ id: user.id, username: user.username, role: user.role }));
  } catch {}
}

function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch {}
}

function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function finishLogin(user, silent = false) {
  localStorage.setItem("limitless_last_activity", String(Date.now()));
  currentUser = user;
  saveSession(user);
  document.getElementById("authScreen").classList.add("hidden");
  document.getElementById("appScreen").classList.remove("hidden");
  document.getElementById("navUsername").textContent = user.username;
  const rb = document.getElementById("roleBadge");
  rb.textContent = user.role.toUpperCase();
  rb.className = "badge " + (user.role === "admin" ? "b-amber" : "b-blue");
  const dBtn = document.getElementById("navDiscordBtn");
  if (dBtn) dBtn.classList.toggle("hidden", user.role === "admin");
  currentTab = user.role === "admin" ? "admin" : "player_draft";
  renderTabs();
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = setInterval(() => {
    document.querySelectorAll("[data-deadline]").forEach(el => {
      el.textContent = fmtTime(Number(el.getAttribute("data-deadline")) - Date.now());
    });
  }, 1000);
}

async function handleLogin(e) {
  e.preventDefault();
  const u = document.getElementById("loginUser").value.trim();
  const p = document.getElementById("loginPass").value;

  // 1. Admin Login via Firebase Auth (accepts villa@draft.com, admin, or villadraft)
  const lower = u.toLowerCase();
  if (u.includes("@") || lower === "admin" || lower === "villadraft") {
    const emailToUse = u.includes("@") ? u : ADMIN_EMAIL;
    try {
      const adminUser = await loginAdminWithFirebase(emailToUse, p);
      _verifiedAdminPwd = p;
      finishLogin(adminUser);
      toast("Signed in as Admin.");
      return;
    } catch (err) {
      console.error("Admin login error:", err);
      const msg = err?.code ? `Admin login failed (${err.code})` : (err?.message || "Invalid admin email or password.");
      return toast(msg);
    }
  }

  // 2. Player Login via Firebase Auth (fallback to legacy local password if account existed before Auth)
  try {
    const fbUser = await loginPlayerWithFirebase(u, p);
    const blocked = Array.isArray(state.blockedUids) && state.blockedUids.includes(fbUser.uid);
    if (blocked) {
      await logoutFirebase();
      return toast("Your account was removed by Admin.");
    }
    const existing = state.users.find(x => x.authUid === fbUser.uid || x.id === fbUser.uid || x.username.toLowerCase() === lower);
    if (existing) {
      finishLogin(existing);
      toast(`Welcome back, ${existing.username}!`);
    } else {
      const recovered = { id: fbUser.uid, authUid: fbUser.uid, username: u, role: "player" };
      state.users.push(recovered);
      getMeta(fbUser.uid);
      await saveState(toast);
      finishLogin(recovered);
      toast(`Signed in as ${u}.`);
    }
  } catch (err) {
    // Fallback for any player created before Firebase Auth migration
    const legacy = state.users.find(x => x.username.toLowerCase() === lower && x.password && x.password === p);
    if (legacy) {
      finishLogin(legacy);
      return;
    }
    console.error("Player login error:", err);
    const msg = err?.code ? `Login failed (${err.code})` : "Invalid username or password.";
    return toast(msg);
  }
}

async function logout() {
  _verifiedAdminPwd = null;
  await logoutFirebase();
  clearSession();
  currentUser = null;
  if (tickTimer) clearInterval(tickTimer);
  document.getElementById("appScreen").classList.add("hidden");
  document.getElementById("authScreen").classList.remove("hidden");
  document.getElementById("loginForm").reset();
  updateRegCounter();
}

function renderTabs() {
  if (!currentUser) return;
  const tabs = currentUser.role === "admin"
    ? [
        { id: "admin", label: "Admin Console" },
        { id: "all_names", label: "Player Names" },
        { id: "draft_boards", label: "Draft Boards" },
        { id: "players_picks", label: "Players Picks" },
        { id: "leaderboard", label: "Leaderboards & Groups" },
        { id: "weeks", label: "7-Week Schedule" },
        { id: "playoffs", label: "Playoffs" },
        { id: "pool", label: "Pokémon Pool (365)" }
      ]
    : [
        { id: "player_draft", label: "My Draft Pool" },
        { id: "my_roster", label: "My 12 Slots" },
        { id: "players_picks", label: "Players Picks" },
        { id: "leaderboard", label: "Leaderboards & Groups" },
        { id: "my_matchup", label: "Matchups & Steal" },
        { id: "playoffs", label: "Playoffs" },
        { id: "pool", label: "Pokémon Pool (365)" },
        { id: "discord_pings", label: "Discord Pings" }
      ];
  document.getElementById("navTabs").innerHTML = tabs.map(t =>
    `<button class="nav-tab ${currentTab===t.id?'active':''}" onclick="switchTab('${t.id}')">${t.label}</button>`
  ).join("");
  const b = document.getElementById("tabBody");
  if (currentTab === "admin") return viewAdmin(b);
  if (currentTab === "all_names") return viewAllPlayerNames(b);
  if (currentTab === "draft_boards") return viewDraftBoards(b, currentUser);
  if (currentTab === "leaderboard") return viewLeaderboards(b, currentUser);
  if (currentTab === "weeks") return viewWeeks(b);
  if (currentTab === "playoffs") return viewPlayoffs(b, currentUser);
  if (currentTab === "player_draft") return viewPlayerDraft(b, currentUser);
  if (currentTab === "my_roster") return viewPlayerRoster(b, currentUser);
  if (currentTab === "my_matchup") return viewPlayerMatchup(b, currentUser);
  if (currentTab === "players_picks") return viewPlayersPicks(b);
  if (currentTab === "pool") return viewPool(b, currentUser);
  if (currentTab === "discord_pings") return viewDiscordPings(b, currentUser);
}

function switchTab(id) {
  currentTab = id;
  renderTabs();
}

async function rollDraftPools() {
  if (!(await requireAdminPassword("assign unassigned players to draft pools"))) return;
  const unassigned = shuffle(getPlayers().filter(p => !getMeta(p.id).draftGroupId).map(p => p.id));
  if (unassigned.length === 0) {
    return toast("All current players are already assigned. Existing groups were NOT changed.");
  }
  unassigned.forEach(pid => _assignPlayerToBalancedPool(pid));
  state.draftRolled = true;
  state.ordersRolled = true;
  renderTabs();
  toast(`Assigned ${unassigned.length} new player(s) randomly. Existing players stayed in their same pools!`);
  saveState(toast);
}

async function rollDraftOrders() {
  if (!(await requireAdminPassword("reroll snake draft orders"))) return;
  state.draftGroups.forEach(g => {
    g.draftOrder = shuffle(g.playerIds);
    g.draftOrder.forEach((pid, i) => getMeta(pid).orderNo = i + 1);
  });
  state.ordersRolled = true;
  renderTabs();
  toast("Snake order rerolled!");
  saveState(toast);
}

async function startDraft(gid) {
  if (!(await requireAdminPassword("start the draft"))) return;
  const txRes = await runLeagueTransaction((st) => {
    beginDeferredPings();
    const g = st.draftGroups.find(x => x.id === gid);
    if (!g || !Array.isArray(g.draftOrder) || g.draftOrder.length === 0) {
      return { ok: false, error: "No players in this draft pool yet." };
    }
    const firstIdx = findNextEligible(g, 0);
    if (firstIdx === -1) {
      return { ok: false, error: "No eligible players left to draft in this pool." };
    }
    const turn = getSnakeTurn(g.draftOrder, firstIdx);
    if (!turn || !turn.playerId) {
      return { ok: false, error: "Could not determine first pick. Check draft order." };
    }
    g.draftStarted = true;
    g.draftComplete = false;
    g.pickIndex = firstIdx;
    g.deadline = Date.now() + pickDurationMs(turn.playerId);
    processAutoDraftQueue(g);
    if (!g.draftComplete) sendDiscordTurnPing(g);
    return { ok: true, groupName: g.name };
  }, toast);
  if (txRes.ok) {
    flushDeferredPings();
    toast(`${txRes.result.groupName} draft live! First pick: 6 hrs.`);
  } else {
    discardDeferredPings();
  }
  renderTabs();
}

async function skipTurn(gid) {
  if (!(await requireAdminPassword("skip this turn"))) return;
  const txRes = await runLeagueTransaction((st) => {
    beginDeferredPings();
    const g = st.draftGroups.find(x => x.id === gid);
    if (!g || g.draftComplete) return { ok: false, error: "This draft pool is already closed." };
    const curTurn = getSnakeTurn(g.draftOrder, g.pickIndex);
    if (curTurn && curTurn.playerId) {
      const cm = getMeta(curTurn.playerId);
      cm.tookCurrentTurnPick = false;
      if (canPlayerDraftMore(g.id, curTurn.playerId)) {
        cm.missedPicks = (cm.missedPicks || 0) + 1;
        cm.skipCount = (cm.skipCount || 0) + 1;
        const cu = getUser(curTurn.playerId);
        sendSkipDiscordPing(g, cu, curTurn.round, g.pickIndex, cm.missedPicks);
      } else {
        cm.missedPicks = 0;
      }
    }
    const prevRound = curTurn ? curTurn.round : null;
    const nxt = findNextEligible(g, g.pickIndex + 1);
    if (nxt === -1) {
      g.draftComplete = true;
      g.deadline = null;
      g.pickIndex = -1;
      announceRoundSummaryIfDone(g, prevRound, null, true);
      sendPoolClosedDiscordPing(g);
    } else {
      const nextTurn = getSnakeTurn(g.draftOrder, nxt);
      announceRoundSummaryIfDone(g, prevRound, nextTurn ? nextTurn.round : null, false);
      g.pickIndex = nxt;
      g.deadline = Date.now() + pickDurationMs(nextTurn.playerId);
      processAutoDraftQueue(g);
      if (!g.draftComplete) sendDiscordTurnPing(g);
    }
    return { ok: true, draftComplete: g.draftComplete, groupName: g.name };
  }, toast);
  if (txRes.ok) {
    flushDeferredPings();
    toast(txRes.result.draftComplete ? `${txRes.result.groupName} is now closed — all players done!` : "Turn skipped.");
  } else {
    discardDeferredPings();
  }
  renderTabs();
}

async function rollBattleGroups() {
  if (!(await requireAdminPassword("roll battle groups"))) return;
  const ids = shuffle(getPlayers().map(p => p.id));
  state.battleGroups.forEach((bg, i) => {
    bg.playerIds = ids.slice(i * 8, (i + 1) * 8);
    bg.playerIds.forEach(pid => getMeta(pid).battleGroupId = bg.id);
  });
  state.battleRolled = true;
  renderTabs();
  toast("Rolled 4 Battle Groups (8/8/8/8).");
  saveState(toast);
}

async function generateSeason() {
  if (!(await requireAdminPassword("generate the 7-week schedule"))) return;
  state.matchups = [];
  state.battleGroups.forEach(bg => {
    generateRoundRobin(bg.playerIds).forEach((pairs, w) => {
      pairs.forEach(([p1, p2], i) => {
        state.matchups.push({
          id: `w${w+1}_g${bg.id}_m${i}`,
          week: w + 1,
          battleGroupId: bg.id,
          p1, p2,
          winner: null,
          stolenMon: null,
          stealCompleted: false
        });
      });
    });
  });
  state.currentWeek = 1;
  saveState(toast);
  toast("7-week schedule generated for all 4 groups!");
  renderTabs();
}

async function setMatchWinner(mid, wid) {
  if (!(await requireAdminPassword("set match winner"))) return;
  const m = state.matchups.find(x => x.id === mid);
  if (!m || m.winner) return;
  m.winner = wid;
  const lid = m.p1 === wid ? m.p2 : m.p1;
  getMeta(wid).wins++;
  getMeta(lid).losses++;
  if (state.matchups.filter(x => x.week === state.currentWeek).every(x => x.winner) && state.currentWeek < TOTAL_WEEKS) {
    state.currentWeek++;
  }
  saveState(toast);
  toast("Result saved! Winner may now steal 1 Pokémon.");
  renderTabs();
}

function reportMyMatch(mid, outcome) {
  const pass = document.getElementById("repPass_" + mid)?.value;
  if (currentUser.password && pass !== currentUser.password) return toast("Incorrect password.");
  const m = state.matchups.find(x => x.id === mid);
  if (!m || m.winner) return toast("Result already recorded.");
  const oppId = m.p1 === currentUser.id ? m.p2 : m.p1;
  setMatchWinner(mid, outcome === "win" ? currentUser.id : oppId);
}

async function generatePlayoffs() {
  if (!(await requireAdminPassword("launch playoffs"))) return;
  const playIn = [], qf = [];
  state.battleGroups.forEach((bg, i) => {
    const st = getGroupStandings(bg.id);
    const pi = `pi_${i}`;
    playIn.push({ id: pi, label: `${bg.name} #2 vs #3`, p1: st[1], p2: st[2], winner: null });
    qf.push({ id: `qf_${i}`, label: `${bg.name} QF (#1 vs W)`, p1: st[0], p2: null, fromPlayIn: pi, winner: null });
  });
  state.playoffs = {
    playIn, qf,
    sf: [
      { id: "sf_0", label: "Semifinal 1", p1: null, p2: null, fromA: "qf_0", fromB: "qf_1", winner: null },
      { id: "sf_1", label: "Semifinal 2", p1: null, p2: null, fromA: "qf_2", fromB: "qf_3", winner: null }
    ],
    final: { id: "final", label: "Grand Final", p1: null, p2: null, winner: null },
    champion: null
  };
  currentTab = "playoffs";
  renderTabs();
  toast("Playoffs bracket launched!");
  saveState(toast);
}

async function setPlayoffWinner(stage, mid, wid) {
  if (!(await requireAdminPassword("set playoff winner"))) return;
  const po = state.playoffs;
  if (!po) return;
  const match = stage === "final" ? po.final : po[stage].find(x => x.id === mid);
  if (!match || match.winner || !match.p1 || !match.p2) return;
  match.winner = wid;
  if (stage === "playIn") {
    const q = po.qf.find(x => x.fromPlayIn === mid);
    if (q) q.p2 = wid;
  } else if (stage === "qf") {
    po.sf.forEach(s => {
      if (s.fromA === mid) s.p1 = wid;
      if (s.fromB === mid) s.p2 = wid;
    });
  } else if (stage === "sf") {
    if (mid === "sf_0") po.final.p1 = wid;
    if (mid === "sf_1") po.final.p2 = wid;
  } else if (stage === "final") {
    po.champion = wid;
  }
  renderTabs();
  toast(`${getUser(wid).username} advances!`);
  saveState(toast);
}

async function adminReset() {
  if (!(await requireAdminPassword("reset the draft (keep all registered players)"))) return;
  if (!confirm("Reset Draft Pools, Orders, Rosters, Battle Groups, and Playoffs?\n\nAll registered players will STAY in your player list.")) return;
  state.draftGroups = [
    { id: 1, name: "Draft Pool A", playerIds: [], draftOrder: [], draftStarted: false, draftComplete: false, pickIndex: 0, deadline: null },
    { id: 2, name: "Draft Pool B", playerIds: [], draftOrder: [], draftStarted: false, draftComplete: false, pickIndex: 0, deadline: null }
  ];
  state.battleGroups = [
    { id: 1, name: "Group A", playerIds: [] },
    { id: 2, name: "Group B", playerIds: [] },
    { id: 3, name: "Group C", playerIds: [] },
    { id: 4, name: "Group D", playerIds: [] }
  ];
  state.draftRolled = false;
  state.ordersRolled = false;
  state.battleRolled = false;
  state.currentWeek = 0;
  state.matchups = [];
  state.playoffs = null;
  state.playersMeta = {};
  state.users.forEach(u => {
    if (u.role === "player") {
      state.playersMeta[u.id] = { draftGroupId: null, orderNo: null, battleGroupId: null, pointsSpent: 0, roster: [], wins: 0, losses: 0 };
    }
  });
  renderTabs();
  toast("Draft reset! All registered players were kept.");
  saveState(toast);
}

function openRosterModal(pid) {
  const u = getUser(pid), m = getMeta(pid);
  document.getElementById("modalTitle").textContent = `${u.username}'s Roster (${m.roster.length}/12 • ${m.pointsSpent}/100 pts)`;
  document.getElementById("modalBody").innerHTML = `<div class="roster-grid">${Array.from({ length: ROSTER_SLOTS }, (_, i) =>
    m.roster[i]
      ? `<div class="roster-slot"><div class="slot-idx">Slot ${i+1}</div>${spriteImg(m.roster[i].name,"sprite-lg")}<div class="slot-name">${m.roster[i].name}</div><span class="badge b-blue">${m.roster[i].points} pts</span><div style="margin-top:6px;">${renderTypes(m.roster[i].types)}</div></div>`
      : `<div class="roster-slot empty">Slot ${i+1}<br>Empty</div>`
  ).join("")}</div>`;
  document.getElementById("rosterModal").classList.remove("hidden");
}

function closeModal() {
  document.getElementById("rosterModal").classList.add("hidden");
}

function previewPick() {
  const mon = POKEMON_MAP[document.getElementById("pickName").value.trim().toLowerCase()];
  document.getElementById("pickPreview").innerHTML = mon
    ? `<div class="pick-preview">${spriteImg(mon.name,"sprite-lg")}<div><div class="display-font" style="font-weight:700;font-size:1.2rem;">${mon.name}</div><div style="margin-top:6px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span class="badge b-blue">${mon.points} pts</span>${renderTypes(mon.types)}</div></div></div>`
    : "";
}

let _submittingPick = false;
async function submitPick() {
  if (_submittingPick) return;
  _submittingPick = true;
  try {
    const name = (document.getElementById("pickName")?.value || "").trim();
    const pass = document.getElementById("pickPass")?.value || "";
    if (currentUser.password && pass !== currentUser.password) return toast("Incorrect password.");
    const mon = POKEMON_MAP[name.toLowerCase()];
    if (!mon) return toast("Pokémon not found.");
    const uid = currentUser.id;

    const txRes = await runLeagueTransaction((st) => {
      beginDeferredPings();
      const m = getMeta(uid);
      const g = st.draftGroups.find(x => x.id === m.draftGroupId);
      if (!g || g.draftComplete) return { ok: false, error: "This draft pool is closed." };
      if (g.draftPaused) return { ok: false, error: "Draft timer is stopped. Picking is disabled." };
      if (m.roster.length >= MAX_PICK_MONS) return { ok: false, error: "Max 10 drafted Pokémon reached." };
      if (m.pointsSpent + mon.points > BUDGET) return { ok: false, error: "Not enough budget left." };
      if (getDraftedInPool(g.id).has(mon.name.toLowerCase())) return { ok: false, error: `${mon.name} already drafted.` };
      const curTurn = getSnakeTurn(g.draftOrder, g.pickIndex);
      if (!curTurn || curTurn.playerId !== uid) return { ok: false, error: "It is no longer your turn." };

      const prevRound = curTurn.round;
      const prevPickIndex = g.pickIndex;
      const activeUser = getUser(uid) || currentUser;
      m.roster.push({ ...mon });
      m.pointsSpent += mon.points;
      m.tookCurrentTurnPick = false;
      if (!canPlayerDraftMore(g.id, activeUser.id)) m.missedPicks = 0;
      pruneTakenFromPoolQueues(g.id, mon.name.toLowerCase());
      recordRoundPick(g, prevRound, activeUser.id, mon.name, false);
      sendManualPickDiscordPing(g, activeUser, mon.name, prevRound, prevPickIndex, false);
      const nxt = findNextEligible(g, g.pickIndex + 1);
      if (nxt === -1) {
        g.draftComplete = true;
        g.deadline = null;
        g.pickIndex = -1;
        announceRoundSummaryIfDone(g, prevRound, null, true);
        sendPoolClosedDiscordPing(g);
      } else {
        const nextTurn = getSnakeTurn(g.draftOrder, nxt);
        announceRoundSummaryIfDone(g, prevRound, nextTurn ? nextTurn.round : null, false);
        g.pickIndex = nxt;
        g.deadline = Date.now() + pickDurationMs(nextTurn.playerId);
        processAutoDraftQueue(g);
        if (!g.draftComplete) sendDiscordTurnPing(g);
      }
      return { ok: true, draftComplete: g.draftComplete, groupName: g.name };
    }, toast);

    if (txRes.ok) {
      flushDeferredPings();
      toast(txRes.result.draftComplete ? `Drafted ${mon.name}! ${txRes.result.groupName} is now closed!` : `Drafted ${mon.name} (${mon.points} pts)!`);
    } else {
      discardDeferredPings();
    }
    renderTabs();
  } finally {
    _submittingPick = false;
  }
}


function previewMissedPick() {
  const inp = document.getElementById("missedPickName");
  const box = document.getElementById("missedPickPreview");
  if (!inp || !box) return;
  const mon = POKEMON_MAP[inp.value.trim().toLowerCase()];
  if (!mon) { box.innerHTML = ""; return; }
  box.innerHTML = `<div style="margin-top:10px;padding:10px 12px;border-radius:8px;background:rgba(139,92,246,0.12);border:1px solid rgba(139,92,246,0.35);font-size:0.86rem;"><strong>${mon.name}</strong> • ${mon.points} pts • ${mon.types}</div>`;
}

let _submittingMissedPick = false;
async function submitMissedPick() {
  if (_submittingMissedPick) return;
  _submittingMissedPick = true;
  try {
    if (!currentUser || currentUser.role === "admin") return;
    const name = (document.getElementById("missedPickName")?.value || "").trim();
    const pass = document.getElementById("missedPickPass")?.value || "";
    if (currentUser.password && pass !== currentUser.password) return toast("Incorrect password.");
    const mon = POKEMON_MAP[name.toLowerCase()];
    if (!mon) return toast("Pokémon not found.");
    const uid = currentUser.id;

    const txRes = await runLeagueTransaction((st) => {
      beginDeferredPings();
      const m = getMeta(uid);
      if ((m.missedPicks || 0) <= 0) return { ok: false, error: "You have no missed turns to claim." };
      const g = st.draftGroups.find(x => x.id === m.draftGroupId);
      if (!g || !g.draftStarted) return { ok: false, error: "Draft has not started yet." };
      if (g.draftComplete) return { ok: false, error: "This draft pool is closed." };
      if (g.draftPaused) return { ok: false, error: "Draft timer is stopped. Picking is disabled." };
      if (m.roster.length >= MAX_PICK_MONS) return { ok: false, error: "Max 10 drafted Pokémon reached." };
      if (m.pointsSpent + mon.points > BUDGET) return { ok: false, error: "Not enough budget left." };
      if (getDraftedInPool(g.id).has(mon.name.toLowerCase())) return { ok: false, error: `${mon.name} already drafted.` };

      const curTurn = g.pickIndex >= 0 ? getSnakeTurn(g.draftOrder, g.pickIndex) : null;
      const curRound = curTurn ? curTurn.round : Math.max(1, m.roster.length + 1);
      const activeUser = getUser(uid) || currentUser;

      m.roster.push({ ...mon });
      m.pointsSpent += mon.points;
      m.missedPicks = Math.max(0, (m.missedPicks || 0) - 1);
      if (!canPlayerDraftMore(g.id, activeUser.id)) m.missedPicks = 0;
      pruneTakenFromPoolQueues(g.id, mon.name.toLowerCase());
      recordRoundPick(g, curRound, activeUser.id, mon.name, true);
      sendMakeUpPickDiscordPing(g, activeUser, mon.name, curRound, m.roster.length, m.missedPicks, false);
      checkAndClosePoolIfDone(g, curRound);
      return { ok: true, remainingMissed: m.missedPicks };
    }, toast);

    if (txRes.ok) {
      flushDeferredPings();
      toast(`Claimed ${mon.name} (${mon.points} pts) for your missed turn! (${txRes.result.remainingMissed} missed pick(s) left)`);
    } else {
      discardDeferredPings();
    }
    renderTabs();
  } finally {
    _submittingMissedPick = false;
  }
}

async function adminAddManualPokemon() {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const uid = document.getElementById("adminManualPickUser")?.value;
  const rawName = (document.getElementById("adminManualPickMon")?.value || "").trim();
  const decMissed = !!document.getElementById("adminManualPickDecrementMissed")?.checked;
  if (!uid) return toast("Please select a player.");
  const mon = POKEMON_MAP[rawName.toLowerCase()];
  if (!mon) return toast("Pokémon not found.");

  const txRes = await runLeagueTransaction((st) => {
    beginDeferredPings();
    const u = getUser(uid);
    if (!u) return { ok: false, error: "Player not found." };
    const m = getMeta(uid);
    const g = st.draftGroups.find(x => x.id === m.draftGroupId);
    if (!g) return { ok: false, error: `${u.username} is not assigned to a draft pool.` };
    if (m.roster.length >= MAX_PICK_MONS) return { ok: false, error: `${u.username} already has ${MAX_PICK_MONS} Pokémon.` };
    if (m.pointsSpent + mon.points > BUDGET) return { ok: false, error: `${u.username} does not have enough budget (${BUDGET - m.pointsSpent} pts left).` };
    if (getDraftedInPool(g.id).has(mon.name.toLowerCase())) return { ok: false, error: `${mon.name} is already drafted in ${g.name}.` };

    const usedMissed = decMissed && (m.missedPicks || 0) > 0;
    m.roster.push({ ...mon });
    m.pointsSpent += mon.points;
    if (usedMissed) m.missedPicks = Math.max(0, (m.missedPicks || 0) - 1);
    if (!canPlayerDraftMore(g.id, u.id)) m.missedPicks = 0;
    pruneTakenFromPoolQueues(g.id, mon.name.toLowerCase());

    const curTurn = g.pickIndex >= 0 ? getSnakeTurn(g.draftOrder, g.pickIndex) : null;
    const curRound = curTurn ? curTurn.round : Math.max(1, m.roster.length);
    recordRoundPick(g, curRound, u.id, mon.name, usedMissed);

    if (usedMissed) {
      sendMakeUpPickDiscordPing(g, u, mon.name, curRound, m.roster.length, m.missedPicks, true);
    } else {
      const key = `admin_manual_${g.id}_${u.id}_${m.roster.length}_${mon.name.toLowerCase()}`;
      postDiscordWebhook(g.id, _buildPickEmbed({
        title: "🛠️ Admin Manual Pick",
        color: 0x3B82F6,
        user: u,
        pokemonName: mon.name,
        group: g,
        round: curRound,
        sourceLabel: "Admin Assigned",
        contentText: `🛠️ ${formatDiscordMention(u)} was assigned **${mon.name}** (Admin)`
      }), key);
    }
    checkAndClosePoolIfDone(g, curRound);
    return { ok: true, username: u.username };
  }, toast);

  if (txRes.ok) {
    flushDeferredPings();
    toast(`Added ${mon.name} (${mon.points} pts) to ${txRes.result.username}!`);
  } else {
    discardDeferredPings();
  }
  renderTabs();
}

function doSteal(mid, oppId) {
  const name = document.getElementById("stSel_" + mid).value;
  const pass = document.getElementById("stPass_" + mid).value;
  if (currentUser.password && pass !== currentUser.password) return toast("Incorrect password.");
  const oppM = getMeta(oppId), myM = getMeta(currentUser.id);
  const idx = oppM.roster.findIndex(r => r.name === name);
  if (idx === -1) return toast("Pokémon not found.");
  const [stolen] = oppM.roster.splice(idx, 1);
  myM.roster.push(stolen);
  const m = state.matchups.find(x => x.id === mid);
  m.stealCompleted = true;
  m.stolenMon = stolen.name;
  saveState(toast);
  toast(`Stole ${stolen.name}! Synced.`);
  renderTabs();
}

// Expose handlers globally for inline HTML attributes
Object.assign(window, {
  setAuthMode, handleRegister, handleLogin, logout, switchTab,
  rollDraftPools, rollDraftOrders, startDraft, skipTurn,
  rollBattleGroups, generateSeason, setMatchWinner, reportMyMatch,
  generatePlayoffs, setPlayoffWinner, adminReset, adminAddPlayer, adminRemoveUser, adminRenameUser, adminChangePassword, adminBulkAssignToDraft, adminAddSingleToDraft, adminRemoveFromDraft, adminRemoveFromPlayoff,
  openRosterModal, closeModal, previewPick, submitPick, doSteal, renderPoolRows, saveMyDiscordProfile,
  sendCustomDiscordPing, adminPingUser, adminSetDiscord, adminRestoreAll32, openDiscordModal, saveDiscordModal, setPlayersPicksFilter, onPlayersPicksSearch, addToQueue, moveQueueItem, removeFromQueue, pickTopFromQueue, togglePauseDraft
});

// Instant load from cached session (no login prompt on refresh)
updateRegCounter();
const savedSession = loadSession();
if (savedSession) {
  if (savedSession.role === "player") {
    const existing = state.users.find(u => u.id === savedSession.id) || savedSession;
    finishLogin(existing, true);
  } else if (savedSession.role === "admin") {
    finishLogin(savedSession, true);
  }
}

initFirebase(
  () => {
    updateRegCounter();
    if (currentUser && currentUser.role !== "admin") {
      const refreshed = state.users.find(u => u.id === currentUser.id);
      if (refreshed) currentUser = refreshed;
    }
    // Passive Firestore snapshots sync UI + arm the atomic 4.5s Turn Ping Watchdog (rescues missed turn pings via Firestore transaction)
    scheduleQueueAutoDraftWatchdog();
    scheduleTurnPingWatchdog();
    if (currentUser) renderTabs();
  },
  (adminUser) => {
    // Firebase Auth confirmed active admin session
    if (!currentUser || currentUser.role !== "admin") {
      finishLogin(adminUser, true);
    }
  }
);

async function adminRemoveUser(pid) {
  if (!(await requireAdminPassword("remove a player"))) return;
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const u = getUser(pid);
  if (!u) return toast("Player not found.");
  if (!confirm(`Remove "${u.username}" from the league? This removes their roster and group spots.`)) return;

  if (!Array.isArray(state.blockedUids)) state.blockedUids = [];
  if (u.authUid && !state.blockedUids.includes(u.authUid)) state.blockedUids.push(u.authUid);
  if (!state.blockedUids.includes(u.id)) state.blockedUids.push(u.id);
  state.users = state.users.filter(x => x.id !== pid);
  state.draftGroups.forEach(g => {
    g.playerIds = g.playerIds.filter(id => id !== pid);
    g.draftOrder = g.draftOrder.filter(id => id !== pid);
  });
  state.battleGroups.forEach(bg => {
    bg.playerIds = bg.playerIds.filter(id => id !== pid);
  });
  delete state.playersMeta[pid];

  updateRegCounter();
  renderTabs();
  toast(`Removed "${u.username}".`);
  saveState(toast);
}

async function adminRenameUser(pid) {
  if (!(await requireAdminPassword("rename a player"))) return;
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const u = getUser(pid);
  if (!u) return toast("Player not found.");
  const next = prompt(`Enter new name for "${u.username}":`, u.username);
  if (next === null) return;
  const trimmed = next.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed) return toast("Name cannot be empty.");
  if (lower === ADMIN_EMAIL.toLowerCase() || lower === "admin" || lower === "villadraft") {
    return toast("That username is reserved.");
  }
  if (state.users.some(x => x.id !== pid && x.username.toLowerCase() === lower)) {
    return toast("That username is already taken.");
  }
  u.username = trimmed;
  renderTabs();
  toast(`Renamed player to "${trimmed}".`);
  saveState(toast);
}

async function adminChangePassword(pid) {
  if (!(await requireAdminPassword("change a player password"))) return;
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const u = getUser(pid);
  if (!u) return toast("Player not found.");
  const next = prompt(`Enter new password for "${u.username}" (min 6 characters):`);
  if (next === null) return;
  if (next.length < 6) return toast("Password must be at least 6 characters.");
  // Stores override password so player can sign in immediately via fallback without a paid backend Admin SDK
  u.password = next;
  renderTabs();
  toast(`Password updated for "${u.username}".`);
  saveState(toast);
}

let _verifiedAdminPwd = null;

async function requireAdminPassword(actionLabel = "this action") {
  if (!currentUser || currentUser.role !== "admin") {
    toast("Admin only.");
    return false;
  }
  const pwd = prompt(`Enter Admin password to confirm ${actionLabel}:`);
  if (pwd === null) return false;
  if (!pwd) {
    toast("Password required.");
    return false;
  }
  // Instant local check once verified in this session (avoids lag & Firebase rate limits)
  if (_verifiedAdminPwd && pwd === _verifiedAdminPwd) {
    return true;
  }
  try {
    await verifyAdminPassword(pwd);
    _verifiedAdminPwd = pwd;
    return true;
  } catch (err) {
    console.error("Admin password verification failed:", err);
    const code = err?.code ? ` (${err.code})` : "";
    toast(`Invalid Admin password${code}.`);
    return false;
  }
}

async function adminAddPlayer() {
  if (!(await requireAdminPassword("add a player"))) return;
  if (getPlayers().length >= MAX_PLAYERS) return toast("All 32 slots are full.");
  const u = prompt("Enter player username:");
  if (u === null) return;
  const trimmed = u.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed) return toast("Username cannot be empty.");
  if (lower === ADMIN_EMAIL.toLowerCase() || lower === "admin" || lower === "villadraft") {
    return toast("That username is reserved.");
  }
  if (state.users.some(x => x.username.toLowerCase() === lower)) {
    return toast("Username already taken.");
  }
  const p = prompt(`Set password for "${trimmed}" (min 6 characters):`, "123456");
  if (p === null) return;
  if (p.length < 6) return toast("Password must be at least 6 characters.");

  const id = "p_" + Date.now() + "_" + Math.floor(Math.random() * 999);
  state.users.push({ id, username: trimmed, password: p, role: "player" });
  getMeta(id);
  updateRegCounter();
  renderTabs();
  toast(`Added player "${trimmed}" (${getPlayers().length}/32).`);
  saveState(toast);
}

// --- 10-MINUTE AUTO-LOGOUT & DELETED-FIREBASE-USER CHECK ---
const IDLE_LIMIT_MS = 10 * 60 * 1000; // 10 minutes
const ACTIVITY_KEY = "limitless_last_activity";

function touchActivity() {
  if (currentUser) {
    localStorage.setItem(ACTIVITY_KEY, String(Date.now()));
  }
}

["click", "keydown", "mousemove", "touchstart", "scroll"].forEach(evt => {
  window.addEventListener(evt, touchActivity, { passive: true });
});

async function enforceSessionHealth() {
  if (!currentUser) return;

  // 1. 10-minute inactivity / away logout
  const lastTs = Number(localStorage.getItem(ACTIVITY_KEY) || Date.now());
  if (Date.now() - lastTs >= IDLE_LIMIT_MS) {
    localStorage.removeItem(ACTIVITY_KEY);
    await logout();
    toast("Logged out after 10 minutes of inactivity.");
    return;
  }

  // 2. If deleted in Firebase Auth, erase from website state & force logout
  const check = await verifyCurrentAuthUser();
  if (!check.ok && check.uid) {
    const uid = check.uid;
    if (!Array.isArray(state.blockedUids)) state.blockedUids = [];
    if (!state.blockedUids.includes(uid)) state.blockedUids.push(uid);
    state.users = state.users.filter(u => u.authUid !== uid && u.id !== uid);
    state.draftGroups.forEach(g => {
      g.playerIds = g.playerIds.filter(id => id !== uid);
      g.draftOrder = g.draftOrder.filter(id => id !== uid);
    });
    state.battleGroups.forEach(bg => {
      bg.playerIds = bg.playerIds.filter(id => id !== uid);
    });
    delete state.playersMeta[uid];
    await saveState();
    localStorage.removeItem(ACTIVITY_KEY);
    await logout();
    toast("Your account was deleted and removed from the league.");
  }
}

setInterval(enforceSessionHealth, 2 * 60 * 1000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") enforceSessionHealth();
});

function _assignPlayerToBalancedPool(pid) {
  const g0 = state.draftGroups[0];
  const g1 = state.draftGroups[1];
  let target;
  if (g0.playerIds.length < g1.playerIds.length) {
    target = g0;
  } else if (g1.playerIds.length < g0.playerIds.length) {
    target = g1;
  } else {
    target = Math.random() < 0.5 ? g0 : g1;
  }
  if (!target.playerIds.includes(pid)) {
    target.playerIds.push(pid);
  }
  if (!target.draftOrder.includes(pid)) {
    target.draftOrder.push(pid);
  }
  const m = getMeta(pid);
  m.draftGroupId = target.id;
  m.orderNo = target.draftOrder.indexOf(pid) + 1;
  return target;
}

async function adminBulkAssignToDraft() {
  if (!(await requireAdminPassword("bulk add unassigned players to draft randomly"))) return;
  const unassigned = shuffle(getPlayers().filter(p => !getMeta(p.id).draftGroupId).map(p => p.id));
  if (unassigned.length === 0) return toast("All players are already in a draft pool.");
  unassigned.forEach(pid => _assignPlayerToBalancedPool(pid));
  state.draftRolled = true;
  state.ordersRolled = true;
  renderTabs();
  toast(`Randomly added ${unassigned.length} player(s) to draft pools!`);
  saveState(toast);
}

async function adminAddSingleToDraft(pid) {
  if (!(await requireAdminPassword("add player to draft randomly"))) return;
  const u = getUser(pid);
  if (!u) return toast("Player not found.");
  if (getMeta(pid).draftGroupId) return toast(`${u.username} is already in a draft pool.`);
  const target = _assignPlayerToBalancedPool(pid);
  state.draftRolled = true;
  state.ordersRolled = true;
  renderTabs();
  toast(`Added "${u.username}" randomly to ${target.name} (#${getMeta(pid).orderNo}).`);
  saveState(toast);
}

async function adminRemoveFromDraft(pid) {
  if (!(await requireAdminPassword("remove player from draft"))) return;
  const u = getUser(pid);
  if (!u) return toast("Player not found.");
  const m = getMeta(pid);
  if (!m.draftGroupId) return toast(`${u.username} is not in a draft pool.`);
  if (!confirm(`Remove "${u.username}" from their Draft Pool? (They will stay registered and can be added again later.)`)) return;

  state.draftGroups.forEach(g => {
    g.playerIds = g.playerIds.filter(id => id !== pid);
    g.draftOrder = g.draftOrder.filter(id => id !== pid);
    g.draftOrder.forEach((id, idx) => {
      getMeta(id).orderNo = idx + 1;
    });
  });
  m.draftGroupId = null;
  m.orderNo = null;
  renderTabs();
  toast(`Removed "${u.username}" from draft pool.`);
  saveState(toast);
}

async function adminRemoveFromPlayoff(stage, mid, pid) {
  if (!(await requireAdminPassword(`remove player from ${stage}`))) return;
  const po = state.playoffs;
  if (!po) return;
  const match = stage === "final" ? po.final : po[stage].find(x => x.id === mid);
  if (!match) return;
  const u = getUser(pid);
  const name = u ? u.username : "Player";
  if (!confirm(`Remove "${name}" from ${match.label}?`)) return;

  if (match.p1 === pid) match.p1 = null;
  if (match.p2 === pid) match.p2 = null;
  if (match.winner === pid) {
    match.winner = null;
    if (stage === "final" && po.champion === pid) po.champion = null;
  }
  renderTabs();
  toast(`Removed "${name}" from ${match.label}.`);
  saveState(toast);
}

function getPoolWebhookUrl(groupId) {
  let cached = {};
  try { cached = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"); } catch {}
  if (groupId === 1) {
    return (state.webhookPoolA || state.poolAWebhook || cached.webhookPoolA || cached.poolAWebhook || DISCORD_WEBHOOK_POOL_1 || "").trim();
  }
  return (state.webhookPoolB || state.poolBWebhook || cached.webhookPoolB || cached.poolBWebhook || DISCORD_WEBHOOK_POOL_2 || "").trim();
}

const _sentPingKeys = new Set();

function formatDiscordMention(u) {
  if (!u) return "@Player";
  if (u.discordUid) return `<@${String(u.discordUid).replace(/[^0-9]/g, "")}>`;
  if (u.discordUsername) return `@${u.discordUsername}`;
  return `@${u.username}`;
}

const _sentWebhookKeys = new Set();
const _webhookQueues = {};
let _pendingWebhookCount = 0;

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (e) => {
    if (_pendingWebhookCount > 0) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
}

function _hasSentWebhookKey(group, key) {
  if (!key) return false;
  if (_sentWebhookKeys.has(key)) return true;
  if (group && Array.isArray(group.sentWebhookKeys) && group.sentWebhookKeys.includes(key)) return true;
  try {
    const raw = localStorage.getItem(`sent_wh_keys_${group ? group.id : "global"}`);
    if (raw && JSON.parse(raw).includes(key)) return true;
  } catch {}
  return false;
}

function _markSentWebhookKey(group, key) {
  if (!key) return;
  _sentWebhookKeys.add(key);
  if (group) {
    if (!Array.isArray(group.sentWebhookKeys)) group.sentWebhookKeys = [];
    if (!group.sentWebhookKeys.includes(key)) {
      group.sentWebhookKeys.push(key);
      if (group.sentWebhookKeys.length > 200) group.sentWebhookKeys.shift();
    }
  }
  try {
    const lsName = `sent_wh_keys_${group ? group.id : "global"}`;
    const arr = JSON.parse(localStorage.getItem(lsName) || "[]");
    if (!arr.includes(key)) {
      arr.push(key);
      if (arr.length > 200) arr.shift();
      localStorage.setItem(lsName, JSON.stringify(arr));
    }
  } catch {}
}

function _unmarkSentWebhookKey(group, key) {
  if (!key) return;
  _sentWebhookKeys.delete(key);
  _sentPingKeys.delete(key);
  if (group) {
    if (group.lastPingKey === key) group.lastPingKey = null;
    if (Array.isArray(group.sentWebhookKeys)) {
      group.sentWebhookKeys = group.sentWebhookKeys.filter(k => k !== key);
    }
  }
  try {
    const lsName = `sent_wh_keys_${group ? group.id : "global"}`;
    const arr = JSON.parse(localStorage.getItem(lsName) || "[]").filter(k => k !== key);
    localStorage.setItem(lsName, JSON.stringify(arr));
  } catch {}
}

let _deferredPingBuffer = null;
function beginDeferredPings() {
  _deferredPingBuffer = [];
}
function flushDeferredPings() {
  const buf = _deferredPingBuffer;
  _deferredPingBuffer = null;
  if (!Array.isArray(buf)) return;
  buf.forEach(item => postDiscordWebhook(item.groupId, item.payload, item.dedupKey, item.onSuccess));
}
function discardDeferredPings() {
  _deferredPingBuffer = null;
}

function sendPoolClosedDiscordPing(group) {
  if (!group) return;
  const key = `pool_closed_${group.id}`;
  postDiscordWebhook(group.id, {
    content: `🔒 **${group.name} is now CLOSED!** All eligible players have finished drafting.`,
    embeds: [{
      title: `🔒 ${group.name} — Draft Pool Closed`,
      description: "Every player in this pool has either drafted 10 Pokémon or spent all available points. Good luck in the battles!",
      color: 0x10B981,
      footer: { text: `${group.name} • Draft Complete` },
      timestamp: new Date().toISOString()
    }]
  }, key);
}

function checkAndClosePoolIfDone(group, prevRound = null) {
  if (!group || !group.draftStarted || group.draftComplete) return false;
  const order = Array.isArray(group.draftOrder) ? group.draftOrder : [];
  const minCost = getMinAvailableCost(group.id);
  const anyCanDraft = Number.isFinite(minCost) && order.some(pid => canPlayerDraftMore(group.id, pid, minCost));
  const nextEligible = group.pickIndex >= 0 ? findNextEligible(group, group.pickIndex) : -1;
  if (!anyCanDraft || nextEligible === -1) {
    group.draftComplete = true;
    group.deadline = null;
    group.pickIndex = -1;
    // Clear missedPicks for anyone who can no longer draft
    order.forEach(pid => {
      if (!canPlayerDraftMore(group.id, pid, minCost)) getMeta(pid).missedPicks = 0;
    });
    if (prevRound) announceRoundSummaryIfDone(group, prevRound, null, true);
    sendPoolClosedDiscordPing(group);
    return true;
  }
  return false;
}

function postDiscordWebhook(groupId, payloadOrContent, dedupKey = null, onSuccess = null) {
  if (_deferredPingBuffer !== null) {
    _deferredPingBuffer.push({ groupId, payload: payloadOrContent, dedupKey, onSuccess });
    return Promise.resolve(true);
  }
  const webhookUrl = getPoolWebhookUrl(groupId);
  if (!webhookUrl || !payloadOrContent) return Promise.resolve(false);
  const group = Array.isArray(state.draftGroups) ? state.draftGroups.find(x => x.id === groupId) : null;
  const payload = typeof payloadOrContent === "string"
    ? { content: payloadOrContent, allowed_mentions: { parse: ["users"] } }
    : { allowed_mentions: { parse: ["users"] }, ...payloadOrContent };
  const effectiveKey = dedupKey || `auto_${groupId}_${JSON.stringify(payload).slice(0, 120)}`;
  if (_hasSentWebhookKey(group, effectiveKey)) return Promise.resolve(false);
  // Mark in-memory immediately to prevent same-tab double-send, but only persist to Firestore/localStorage once delivered
  _sentWebhookKeys.add(effectiveKey);
  if (String(effectiveKey).startsWith("turn_")) _sentPingKeys.add(effectiveKey);

  const qKey = String(groupId || "global");
  const prev = _webhookQueues[qKey] || Promise.resolve();
  _pendingWebhookCount++;

  const sendWithRetry = async () => {
    const maxAttempts = 4;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          keepalive: true
        });
        if (res.ok) return true;
        if (res.status === 429) {
          let retryMs = 2000;
          try {
            const data = await res.json();
            if (data && data.retry_after) retryMs = Math.ceil(Number(data.retry_after) * 1000) + 300;
          } catch {}
          await new Promise(r => setTimeout(r, retryMs));
          continue;
        }
        if (res.status >= 500 && attempt < maxAttempts) {
          await new Promise(r => setTimeout(r, 1000 * attempt));
          continue;
        }
        console.warn("Discord webhook returned status:", res.status);
        return false;
      } catch (err) {
        if (attempt < maxAttempts) {
          await new Promise(r => setTimeout(r, 1000 * attempt));
          continue;
        }
        console.warn("Discord webhook ping failed:", err);
        return false;
      }
    }
    return false;
  };

  const next = prev.then(async () => {
    try {
      const ok = await sendWithRetry();
      if (ok) {
        _markSentWebhookKey(group, effectiveKey);
        if (typeof onSuccess === "function") onSuccess();
      } else {
        _unmarkSentWebhookKey(group, effectiveKey);
      }
      await new Promise(r => setTimeout(r, 250));
      return ok;
    } finally {
      _pendingWebhookCount = Math.max(0, _pendingWebhookCount - 1);
    }
  });

  _webhookQueues[qKey] = next.catch(() => {});
  return next;
}

function _monSpriteUrl(pokemonName) {
  if (!pokemonName) return null;
  return `https://play.pokemonshowdown.com/sprites/dex/${toShowdownSlug(pokemonName)}.png`;
}

function _buildPickEmbed({ title, color, user, pokemonName, group, round, sourceLabel, extraNote = "", contentText = "" }) {
  const mention = formatDiscordMention(user);
  const m = user ? getMeta(user.id) : null;
  const mon = POKEMON_MAP[String(pokemonName || "").toLowerCase()];
  const ptsText = mon ? `${mon.points} pts` : "-";
  const budgetLeft = m ? `${BUDGET - m.pointsSpent} / ${BUDGET} pts` : "-";
  const rosterTxt = m ? `${m.roster.length} / ${MAX_PICK_MONS}` : "-";
  const spriteUrl = _monSpriteUrl(pokemonName);
  const embed = {
    title,
    description: extraNote ? `${mention} — ${extraNote}` : undefined,
    color,
    fields: [
      { name: "Player", value: mention, inline: true },
      { name: "Pokémon", value: `**${pokemonName}**`, inline: true },
      { name: "Cost", value: ptsText, inline: true },
      { name: "Budget Left", value: budgetLeft, inline: true },
      { name: "Roster", value: rosterTxt, inline: true },
      { name: "Type", value: sourceLabel, inline: true }
    ],
    footer: { text: `${group.name}${round ? ` • Round ${round}` : ""}` },
    timestamp: new Date().toISOString()
  };
  if (spriteUrl) embed.thumbnail = { url: spriteUrl };
  return { content: contentText || `${mention} picked **${pokemonName}**`, embeds: [embed] };
}

function sendManualPickDiscordPing(group, user, pokemonName, round, pickIndex, isSkippedMakeUp) {
  if (!group || !user || !pokemonName) return;
  const key = `pick_${group.id}_${round}_${pickIndex}_${user.id}_${pokemonName.toLowerCase()}`;
  const mention = formatDiscordMention(user);
  const payload = _buildPickEmbed({
    title: isSkippedMakeUp ? "🔄 Skipped Turn Make-Up Pick" : "✅ Draft Pick",
    color: isSkippedMakeUp ? 0x8B5CF6 : 0x10B981,
    user,
    pokemonName,
    group,
    round,
    sourceLabel: isSkippedMakeUp ? "Skipped Turn Make-Up" : "Manual Pick",
    contentText: isSkippedMakeUp
      ? `🔄 ${mention} picked **${pokemonName}** for his skipped turn`
      : `✅ ${mention} picked **${pokemonName}**`
  });
  postDiscordWebhook(group.id, payload, key);
}

function sendQueuePickDiscordPing(group, user, pokemonName, round, pickIndex, isSkippedMakeUp) {
  if (!group || !user || !pokemonName) return;
  const key = `pick_${group.id}_${round}_${pickIndex}_${user.id}_${pokemonName.toLowerCase()}`;
  const mention = formatDiscordMention(user);
  const payload = _buildPickEmbed({
    title: isSkippedMakeUp ? "🔄 Skipped Turn Make-Up Pick (Queue)" : "🤖 Auto-Draft Pick (Queue)",
    color: isSkippedMakeUp ? 0x8B5CF6 : 0x06B6D4,
    user,
    pokemonName,
    group,
    round,
    sourceLabel: isSkippedMakeUp ? "Queue Make-Up" : "Queue Auto-Draft",
    contentText: isSkippedMakeUp
      ? `🔄 ${mention} picked **${pokemonName}** for his skipped turn (queue)`
      : `🤖 ${mention} picked **${pokemonName}** by queue`
  });
  postDiscordWebhook(group.id, payload, key);
}

function sendSkipDiscordPing(group, user, round, pickIndex, totalMissed = 1) {
  if (!group || !user) return;
  const key = `skip_${group.id}_${pickIndex}_${user.id}`;
  const mention = formatDiscordMention(user);
  postDiscordWebhook(group.id, {
    content: `⏭️ ${mention} was skipped (${totalMissed} skipped turn${totalMissed > 1 ? "s" : ""} owed)`,
    embeds: [{
      title: "⏭️ Turn Skipped",
      color: 0xEF4444,
      fields: [
        { name: "Player", value: mention, inline: true },
        { name: "Skipped Turns Owed", value: `**${totalMissed}**`, inline: true },
        { name: "Catch-Up", value: "Can pick anytime via Catch-Up card", inline: false }
      ],
      footer: { text: `${group.name}${round ? ` • Round ${round}` : ""}` },
      timestamp: new Date().toISOString()
    }]
  }, key);
}

function sendMakeUpPickDiscordPing(group, user, pokemonName, round, rosterCount, remainingMissed, byAdmin = false) {
  if (!group || !user || !pokemonName) return;
  const key = `makeup_${group.id}_${user.id}_${rosterCount}_${pokemonName.toLowerCase()}`;
  const mention = formatDiscordMention(user);
  const statusTxt = remainingMissed > 0
    ? `**${remainingMissed}** skipped turn${remainingMissed > 1 ? "s" : ""} remaining`
    : "All skipped turns cleared ✅";
  const payload = _buildPickEmbed({
    title: byAdmin ? "🔄 Make-Up Pick (Admin)" : "🔄 Make-Up Pick",
    color: 0x8B5CF6,
    user,
    pokemonName,
    group,
    round,
    sourceLabel: byAdmin ? "Admin Make-Up" : "Catch-Up Pick",
    extraNote: statusTxt,
    contentText: byAdmin
      ? `🔄 ${mention} was assigned **${pokemonName}** (Admin) for his skipped turn`
      : `🔄 ${mention} picked **${pokemonName}** for his skipped turn`
  });
  postDiscordWebhook(group.id, payload, key);
}

function recordRoundPick(group, round, playerId, pokemonName, isMissed) {
  if (!group || !round) return;
  if (!group.roundPicks || typeof group.roundPicks !== "object") group.roundPicks = {};
  if (!Array.isArray(group.roundPicks[round])) group.roundPicks[round] = [];
  group.roundPicks[round].push({ playerId, pokemon: pokemonName, isMissed: !!isMissed });
}

function announceRoundSummaryIfDone(group, prevRound, nextRound, draftDone) {
  if (!group || !prevRound) return;
  const roundEnded = draftDone || (nextRound && nextRound > prevRound);
  if (!roundEnded) return;
  if (!Array.isArray(group.announcedRounds)) group.announcedRounds = [];
  if (group.announcedRounds.includes(prevRound)) return;
  const order = Array.isArray(group.draftOrder) ? group.draftOrder : [];
  const picks = (group.roundPicks && Array.isArray(group.roundPicks[prevRound])) ? group.roundPicks[prevRound] : [];
  if (order.length === 0 && picks.length === 0) return;
  group.announcedRounds.push(prevRound);
  const n = order.length;
  const isForward = prevRound % 2 === 1;
  const orderedIndices = [];
  if (isForward) {
    for (let i = 0; i < n; i++) orderedIndices.push(i);
  } else {
    for (let i = n - 1; i >= 0; i--) orderedIndices.push(i);
  }
  const lines = orderedIndices.map(idx => {
    const pid = order[idx];
    const u = getUser(pid);
    const pos = idx + 1;
    const playerPicks = picks.filter(p => p.playerId === pid);
    if (playerPicks.length === 0) {
      return `\`#${String(pos).padStart(2, "0")}\` ${formatDiscordMention(u)} — *Skipped*`;
    }
    const monText = playerPicks.map(p => p.isMissed ? `**${p.pokemon}** *(make-up)*` : `**${p.pokemon}**`).join(", ");
    return `\`#${String(pos).padStart(2, "0")}\` ${formatDiscordMention(u)} — ${monText}`;
  });
  const dirLabel = isForward ? `1 → ${n}` : `${n} → 1`;
  const allMentions = orderedIndices.map(idx => formatDiscordMention(getUser(order[idx]))).join(" ");
  postDiscordWebhook(group.id, {
    content: `🏆 **Round ${prevRound} Complete! (${dirLabel})**\n${allMentions}`,
    embeds: [{
      title: `🏆 Round ${prevRound} Complete! (${dirLabel})`,
      description: lines.join("\n"),
      color: 0x6366F1,
      footer: { text: `${group.name} • Round ${prevRound} Summary` },
      timestamp: new Date().toISOString()
    }]
  }, `round_${group.id}_${prevRound}`);
}

function sendDiscordTurnPing(group, force = false) {
  if (!group || !group.draftStarted || group.draftComplete || group.draftPaused) return;
  const webhookUrl = getPoolWebhookUrl(group.id);
  if (!webhookUrl) return;
  const turn = getSnakeTurn(group.draftOrder, group.pickIndex);
  if (!turn) return;
  const pingKey = force
    ? `turn_manual_${group.id}_${group.pickIndex}_${turn.playerId}_${Date.now()}`
    : `turn_${group.id}_${group.pickIndex}_${turn.playerId}`;
  if (!force && (group.lastPingKey === pingKey || _sentPingKeys.has(pingKey) || _hasSentWebhookKey(group, pingKey))) return;
  const m = getMeta(turn.playerId);
  if (!force && m && Array.isArray(m.queue) && m.queue.length > 0) {
    const taken = getDraftedInPool(group.id);
    const hasValidQueued = m.queue.some(n => {
      const c = POKEMON_MAP[String(n || "").toLowerCase()];
      return c && !taken.has(c.name.toLowerCase()) && m.pointsSpent + c.points <= BUDGET;
    });
    if (hasValidQueued) return;
  }
  const u = getUser(turn.playerId);
  if (!u) return;
  if (!force && _deferredPingBuffer === null) _sentPingKeys.add(pingKey);
  const mention = formatDiscordMention(u);
  const remMs = (group.deadline && Number.isFinite(group.deadline)) ? Math.max(60000, group.deadline - Date.now()) : LATER_PICK_MS;
  const mins = Math.max(1, Math.round(remMs / 60000));
  const hrsText = mins >= 60 ? `${(mins / 60).toFixed(1).replace(/\.0$/, "")} hr(s)` : `${mins} min`;
  postDiscordWebhook(group.id, {
    content: `⏰ ${mention} — **Your Turn to Pick!**`,
    embeds: [{
      title: `⏰ On The Clock — ${group.name}`,
      color: 0xF59E0B,
      fields: [
        { name: "Player", value: mention, inline: true },
        { name: "Round", value: `Round ${turn.round}`, inline: true },
        { name: "Time Left", value: `**${hrsText}**`, inline: true },
        { name: "Budget Left", value: `${BUDGET - m.pointsSpent} / ${BUDGET} pts`, inline: true },
        { name: "Roster", value: `${m.roster.length} / ${MAX_PICK_MONS}`, inline: true }
      ],
      footer: { text: `${group.name} • Round ${turn.round}` },
      timestamp: new Date().toISOString()
    }]
  }, pingKey, () => {
    if (!force) {
      group.lastPingKey = pingKey;
      markLastPingKeyInFirestore(group.id, pingKey);
    }
  });
}


const _turnWatchdogTimers = {};
function scheduleTurnPingWatchdog() {
  if (!Array.isArray(state.draftGroups)) return;
  state.draftGroups.forEach(g => {
    const gid = g.id;
    if (!g.draftStarted || g.draftComplete || g.draftPaused) {
      if (_turnWatchdogTimers[gid]) {
        clearTimeout(_turnWatchdogTimers[gid].timer);
        delete _turnWatchdogTimers[gid];
      }
      return;
    }
    const turn = getSnakeTurn(g.draftOrder, g.pickIndex);
    if (!turn || !turn.playerId) return;
    const pingKey = `turn_${gid}_${g.pickIndex}_${turn.playerId}`;
    if (g.lastPingKey === pingKey || _sentPingKeys.has(pingKey) || _hasSentWebhookKey(g, pingKey)) {
      if (_turnWatchdogTimers[gid]) {
        clearTimeout(_turnWatchdogTimers[gid].timer);
        delete _turnWatchdogTimers[gid];
      }
      return;
    }
    const m = getMeta(turn.playerId);
    if (m && Array.isArray(m.queue) && m.queue.length > 0) {
      const taken = getDraftedInPool(gid);
      const hasValidQueued = m.queue.some(n => {
        const c = POKEMON_MAP[String(n || "").toLowerCase()];
        return c && !taken.has(c.name.toLowerCase()) && m.pointsSpent + c.points <= BUDGET;
      });
      if (hasValidQueued) return;
    }
    if (_turnWatchdogTimers[gid] && _turnWatchdogTimers[gid].pingKey === pingKey) return;
    if (_turnWatchdogTimers[gid]) clearTimeout(_turnWatchdogTimers[gid].timer);
    const timer = setTimeout(async () => {
      delete _turnWatchdogTimers[gid];
      const latestG = Array.isArray(state.draftGroups) ? state.draftGroups.find(x => x.id === gid) : null;
      if (!latestG || !latestG.draftStarted || latestG.draftComplete || latestG.draftPaused) return;
      const latestTurn = getSnakeTurn(latestG.draftOrder, latestG.pickIndex);
      if (!latestTurn || !latestTurn.playerId) return;
      const latestKey = `turn_${gid}_${latestG.pickIndex}_${latestTurn.playerId}`;
      if (latestKey !== pingKey) return;
      if (latestG.lastPingKey === pingKey || _sentPingKeys.has(pingKey) || _hasSentWebhookKey(latestG, pingKey)) return;
      const wonLock = await claimTurnPingLock(gid, pingKey);
      if (!wonLock) return;
      latestG.lastPingKey = pingKey;
      _sentPingKeys.add(pingKey);
      sendDiscordTurnPing(latestG, true);
    }, 4500);
    _turnWatchdogTimers[gid] = { pingKey, timer };
  });
}


const _queueWatchdogTimers = {};
function scheduleQueueAutoDraftWatchdog() {
  if (!Array.isArray(state.draftGroups)) return;
  state.draftGroups.forEach(g => {
    const gid = g.id;
    if (!g.draftStarted || g.draftComplete || g.draftPaused) {
      if (_queueWatchdogTimers[gid]) {
        clearTimeout(_queueWatchdogTimers[gid].timer);
        delete _queueWatchdogTimers[gid];
      }
      return;
    }
    const turn = getSnakeTurn(g.draftOrder, g.pickIndex);
    if (!turn || !turn.playerId) return;
    const m = getMeta(turn.playerId);
    const taken = getDraftedInPool(gid);
    const hasValidQueued = m && m.roster.length < MAX_PICK_MONS && Array.isArray(m.queue) && m.queue.some(n => {
      const c = POKEMON_MAP[String(n || "").trim().toLowerCase()];
      return c && !taken.has(c.name.toLowerCase()) && (m.pointsSpent || 0) + c.points <= BUDGET;
    });
    if (!hasValidQueued) {
      if (_queueWatchdogTimers[gid]) {
        clearTimeout(_queueWatchdogTimers[gid].timer);
        delete _queueWatchdogTimers[gid];
      }
      return;
    }
    const qKey = `q_${gid}_${g.pickIndex}_${turn.playerId}`;
    if (_queueWatchdogTimers[gid] && _queueWatchdogTimers[gid].qKey === qKey) return;
    if (_queueWatchdogTimers[gid]) clearTimeout(_queueWatchdogTimers[gid].timer);
    const timer = setTimeout(async () => {
      delete _queueWatchdogTimers[gid];
      const txRes = await runLeagueTransaction((st) => {
        beginDeferredPings();
        const latestG = st.draftGroups.find(x => x.id === gid);
        if (!latestG || !latestG.draftStarted || latestG.draftComplete || latestG.draftPaused) return { ok: false };
        const latestTurn = getSnakeTurn(latestG.draftOrder, latestG.pickIndex);
        if (!latestTurn || !latestTurn.playerId) return { ok: false };
        if (`q_${gid}_${latestG.pickIndex}_${latestTurn.playerId}` !== qKey) return { ok: false };
        const drafted = processAutoDraftQueue(latestG);
        if (!drafted) return { ok: false };
        if (!latestG.draftComplete) sendDiscordTurnPing(latestG);
        return { ok: true };
      }, null);
      if (txRes.ok) {
        flushDeferredPings();
        renderTabs();
      } else {
        discardDeferredPings();
      }
    }, 1500);
    _queueWatchdogTimers[gid] = { qKey, timer };
  });
}

function adminPingCurrentTurn(gid) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const g = state.draftGroups.find(x => x.id === gid);
  if (!g || !g.draftStarted || g.draftComplete) return toast("Draft is not active.");
  if (g.draftPaused) return toast("Draft timer is paused.");
  sendDiscordTurnPing(g, true);
  toast(`Sent turn ping for ${g.name}!`);
}


function sendCustomDiscordPing(targetPool) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const msgEl = document.getElementById("adminCustomPingMsg");
  const msg = (msgEl?.value || "").trim();
  if (!msg) return toast("Type a message to send first.");
  const poolIds = targetPool === "both" ? [1, 2] : [Number(targetPool)];
  let sentCount = 0;
  let missing = [];
  poolIds.forEach(gid => {
    const url = getPoolWebhookUrl(gid);
    if (!url) {
      missing.push(gid === 1 ? "Pool_A (webhookPoolA)" : "Pool_B (webhookPoolB)");
      return;
    }
    sentCount++;
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: msg,
        allowed_mentions: { parse: ["users", "roles", "everyone"] }
      })
    }).catch(err => {
      console.warn("Custom Discord ping failed:", err);
      toast(`Failed to send ping to Pool ${gid}.`);
    });
  });
  if (sentCount > 0) {
    if (msgEl) msgEl.value = "";
    toast(`Sent custom Discord ping to ${targetPool === "both" ? "Pool_A & Pool_B" : (targetPool === 1 ? "Pool_A" : "Pool_B")}!`);
  }
  if (missing.length > 0) {
    toast(`Missing Firestore webhook URL for: ${missing.join(", ")}`);
  }
}


async function sendCustomUserPing() {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const sel = document.getElementById("adminCustomPingUser");
  const pid = sel ? sel.value : "";
  if (!pid) return toast("Select a player first.");
  const msgEl = document.getElementById("adminCustomPingMsg");
  const msg = (msgEl?.value || "").trim();
  if (!msg) return toast("Type a message to send first.");
  const u = getUser(pid);
  if (!u) return toast("Player not found.");
  const m = getMeta(pid);
  const poolId = m.draftGroupId || 1;
  const poolName = poolId === 1 ? "Pool_A" : "Pool_B";
  const webhookUrl = getPoolWebhookUrl(poolId);
  if (!webhookUrl) return toast(`Missing Firestore webhook URL for ${poolName}.`);
  const mention = u.discordUid
    ? `<@${u.discordUid.replace(/[^0-9]/g, "")}>`
    : (u.discordUsername ? `@${u.discordUsername}` : `@${u.username}`);
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: `${mention} ${msg}`,
        allowed_mentions: { parse: ["users", "roles", "everyone"] }
      })
    });
    if (res.ok) {
      if (msgEl) msgEl.value = "";
      toast(`Sent custom ping to "${u.username}" in ${poolName}!`);
    } else {
      toast(`Discord ping failed (${res.status}).`);
    }
  } catch (err) {
    console.warn("Custom user ping failed:", err);
    toast("Discord ping failed.");
  }
}

function saveMyDiscordProfile() {
  if (!currentUser || currentUser.role === "admin") return;
  const du = (document.getElementById("profDiscordUser")?.value || "").trim();
  const uid = (document.getElementById("profDiscordUid")?.value || "").trim().replace(/[^0-9]/g, "");
  const u = getUser(currentUser.id);
  if (!u) return toast("Player account not found.");
  u.discordUsername = du;
  u.discordUid = uid;
  currentUser.discordUsername = du;
  currentUser.discordUid = uid;
  saveSession(currentUser);
  renderTabs();
  toast("Discord info saved!");
  saveState(toast);
}

async function adminPingUser(pid) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const u = getUser(pid);
  if (!u) return toast("Player not found.");
  const m = getMeta(pid);
  const poolId = m.draftGroupId || 1;
  const webhookUrl = getPoolWebhookUrl(poolId);
  if (!webhookUrl) return toast(`Missing Firestore webhook URL for ${poolId === 1 ? "Pool_A (webhookPoolA)" : "Pool_B (webhookPoolB)"}.`);
  const poolName = poolId === 1 ? "Pool_A" : "Pool_B";
  const mention = u.discordUid
    ? `<@${u.discordUid.replace(/[^0-9]/g, "")}>`
    : (u.discordUsername ? `@${u.discordUsername}` : `@${u.username}`);
  const payload = {
    content: `ur time to pick now ${mention} (${poolName})`,
    allowed_mentions: { parse: ["users"] }
  };
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      toast(`Pinged "${u.username}" in ${poolName}!`);
    } else {
      toast(`Discord ping failed (${res.status}).`);
    }
  } catch (err) {
    console.warn("Admin ping error:", err);
    toast("Discord ping failed.");
  }
}

function openDiscordModal() {
  if (!currentUser) return;
  const u = getUser(currentUser.id) || currentUser;
  const du = (u.discordUsername || "").replace(/"/g, "&quot;");
  const uid = (u.discordUid || "").replace(/"/g, "&quot;");
  document.getElementById("modalTitle").textContent = "Discord Ping Settings";
  document.getElementById("modalBody").innerHTML = `
    <p class="card-sub" style="margin-bottom:14px;">Add your Discord Username and User ID so you get pinged in your pool channel when your draft timer starts.</p>
    <div class="form-group">
      <label>Discord Username</label>
      <input id="modalDiscordUser" placeholder="e.g. trainer_red" value="${du}" />
    </div>
    <div class="form-group">
      <label>Discord User ID (17–19 digits for real @ping)</label>
      <input id="modalDiscordUid" placeholder="Copy ID from Discord Developer Mode" value="${uid}" />
    </div>
    <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px;">
      <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn btn-success" onclick="saveDiscordModal()">Save Discord Info</button>
    </div>
  `;
  document.getElementById("rosterModal").classList.remove("hidden");
}

function saveDiscordModal() {
  if (!currentUser) return;
  const du = (document.getElementById("modalDiscordUser")?.value || "").trim();
  const uid = (document.getElementById("modalDiscordUid")?.value || "").trim().replace(/[^0-9]/g, "");
  const u = getUser(currentUser.id);
  if (!u) return toast("Player account not found.");
  u.discordUsername = du;
  u.discordUid = uid;
  currentUser.discordUsername = du;
  currentUser.discordUid = uid;
  saveSession(currentUser);
  closeModal();
  renderTabs();
  toast("Discord info saved for draft pings!");
  saveState(toast);
}

async function adminSetDiscord(pid) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const u = getUser(pid);
  if (!u) return toast("Player not found.");
  const du = prompt(`Enter Discord Username for "${u.username}":`, u.discordUsername || "");
  if (du === null) return;
  const uid = prompt(`Enter Discord User ID (17–19 digits, for real @ping) for "${u.username}":`, u.discordUid || "");
  if (uid === null) return;
  u.discordUsername = du.trim();
  u.discordUid = uid.trim().replace(/[^0-9]/g, "");
  renderTabs();
  toast(`Saved Discord info for "${u.username}".`);
  saveState(toast);
}

async function adminRestoreAll32() {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const poolA = [
    { id: "iOqaQJvvAjZo8GhFTp9VERVjqmB2", authUid: "iOqaQJvvAjZo8GhFTp9VERVjqmB2", username: "Red", role: "player" },
    { id: "koTNgN6WyNY4Tw8GGdMuqmZ0MTi2", authUid: "koTNgN6WyNY4Tw8GGdMuqmZ0MTi2", username: "Yugch8", role: "player" },
    { id: "D5L5GrZWreeKjQHDCJIXnOzepQE3", authUid: "D5L5GrZWreeKjQHDCJIXnOzepQE3", username: "WantingEiffel", role: "player" },
    { id: "PaUyZte3zwQQbDDcEsZtiU9mwgN2", authUid: "PaUyZte3zwQQbDDcEsZtiU9mwgN2", username: "Vissu", role: "player" },
    { id: "ogDm8Pf4owYoKrhTHgXkW5cbhm32", authUid: "ogDm8Pf4owYoKrhTHgXkW5cbhm32", username: "TAG2Y2", role: "player" },
    { id: "DQs2yIIXhohMx3vu6f0n6xcDDc13", authUid: "DQs2yIIXhohMx3vu6f0n6xcDDc13", username: "Lucifer7359", role: "player" },
    { id: "W3q8FxEtrig7HoN1jcpsJZx0yCg2", authUid: "W3q8FxEtrig7HoN1jcpsJZx0yCg2", username: "Cloud", role: "player" },
    { id: "OXcfQSeT3XO2WlDtcpvJdRpIPSA2", authUid: "OXcfQSeT3XO2WlDtcpvJdRpIPSA2", username: "Grookeygreninja", role: "player" },
    { id: "aPqIgDdNTeXxDtsgPikk0v1zsNd2", authUid: "aPqIgDdNTeXxDtsgPikk0v1zsNd2", username: "Samsai", role: "player" },
    { id: "obwqVrD3afSzLNELhIakUssO2du1", authUid: "obwqVrD3afSzLNELhIakUssO2du1", username: "Frankenstein", role: "player" },
    { id: "mWL5KmkD98OtdrEPnAcRTL65zuB2", authUid: "mWL5KmkD98OtdrEPnAcRTL65zuB2", username: "CHETRY", role: "player" },
    { id: "pTR94PoOSiUAOu9ombT5J3ZZFLl2", authUid: "pTR94PoOSiUAOu9ombT5J3ZZFLl2", username: "Rishit", role: "player" },
    { id: "22CFzJcW0agGDUec8m7gtccIw2K3", authUid: "22CFzJcW0agGDUec8m7gtccIw2K3", username: "EmperorAry", role: "player" },
    { id: "Zb7NxiWUoXNuZg5N1mLJo5GIxrY2", authUid: "Zb7NxiWUoXNuZg5N1mLJo5GIxrY2", username: "Sparrow", role: "player" },
    { id: "vhVCDkvhpAMYPesUxf5rhfLpf4J2", authUid: "vhVCDkvhpAMYPesUxf5rhfLpf4J2", username: "Narutouzumaki98", role: "player" },
    { id: "M7TYkd5aSZS64n76yMg4PDqSZfD2", authUid: "M7TYkd5aSZS64n76yMg4PDqSZfD2", username: "Army", role: "player" }
  ];
  const poolB = [
    { id: "yxBTqF4ux6P4K3GdFaEVqNpjdRh1", authUid: "yxBTqF4ux6P4K3GdFaEVqNpjdRh1", username: "lixard", role: "player" },
    { id: "VUoscBXtlyNuVn67iXqLMmNUusc2", authUid: "VUoscBXtlyNuVn67iXqLMmNUusc2", username: "Gauravgc", role: "player" },
    { id: "BcnjdyJEITN3cajTot7tSvQrVz73", authUid: "BcnjdyJEITN3cajTot7tSvQrVz73", username: "Karan Jot", role: "player" },
    { id: "utJcYVDDV6XajvYPKEQ2Dy0p4023", authUid: "utJcYVDDV6XajvYPKEQ2Dy0p4023", username: "INSANESPIDER", role: "player" },
    { id: "9Dr3r6NaSBgDVrCFVUQIStpMJq12", authUid: "9Dr3r6NaSBgDVrCFVUQIStpMJq12", username: "RAJVIKRAMOP", role: "player" },
    { id: "zG055HTTeUeAntqcSxosdayDVVl1", authUid: "zG055HTTeUeAntqcSxosdayDVVl1", username: "Sohamtoogood", role: "player" },
    { id: "zohBEPfsNoRJcalKiCxn54wQz252", authUid: "zohBEPfsNoRJcalKiCxn54wQz252", username: "Love", role: "player" },
    { id: "7sVIDV7NJqR2krRNkXnphMsTCve2", authUid: "7sVIDV7NJqR2krRNkXnphMsTCve2", username: "Jimskuli", role: "player" },
    { id: "DeSgWATX4pP98ejaG1HHJjsewSo2", authUid: "DeSgWATX4pP98ejaG1HHJjsewSo2", username: "Prabulu", role: "player" },
    { id: "4iE7myyyZxdBa8qzPCRemUmc0zO2", authUid: "4iE7myyyZxdBa8qzPCRemUmc0zO2", username: "SANJI", role: "player" },
    { id: "T5REU2Y0VfXTgy4HrmRe4nfxHSg1", authUid: "T5REU2Y0VfXTgy4HrmRe4nfxHSg1", username: "Sasuke", role: "player" },
    { id: "SBflSoW7tPgSvwcbNdO7oFkpVvv2", authUid: "SBflSoW7tPgSvwcbNdO7oFkpVvv2", username: "HumraN", role: "player" },
    { id: "WLG0ZtDBJJQHGL2kIAgWcddMURg1", authUid: "WLG0ZtDBJJQHGL2kIAgWcddMURg1", username: "Grenade29", role: "player" },
    { id: "9I5t8GGyyzcZ2YB7jrESaFV7Qco1", authUid: "9I5t8GGyyzcZ2YB7jrESaFV7Qco1", username: "R3AL", role: "player" },
    { id: "rbuYsS7T7fO9FBLoKBzvXnwqwdF2", authUid: "rbuYsS7T7fO9FBLoKBzvXnwqwdF2", username: "DeadDragon", role: "player" },
    { id: "tIWcxEH601UDKRY3tZYSjBHAVCl1", authUid: "tIWcxEH601UDKRY3tZYSjBHAVCl1", username: "SAIRO", role: "player" }
  ];
  const allRecovered = [...poolA, ...poolB];

  if (!Array.isArray(state.users)) state.users = [];
  if (!state.playersMeta) state.playersMeta = {};
  if (!Array.isArray(state.draftGroups) || state.draftGroups.length < 2) {
    state.draftGroups = [
      { id: 1, name: "Draft Pool A", playerIds: [], draftOrder: [], draftStarted: false, draftComplete: false, pickIndex: 0, deadline: null },
      { id: 2, name: "Draft Pool B", playerIds: [], draftOrder: [], draftStarted: false, draftComplete: false, pickIndex: 0, deadline: null }
    ];
  }

  // 1. Add/update all 32 users WITHOUT wiping existing discordUid/discordUsername
  let added = 0;
  allRecovered.forEach(p => {
    const existing = state.users.find(u => u.id === p.id || u.authUid === p.authUid);
    if (!existing) {
      state.users.push({ ...p });
      added++;
    } else {
      existing.id = p.id;
      existing.authUid = p.authUid;
      existing.username = p.username;
      existing.role = "player";
    }
    if (!state.playersMeta[p.id]) {
      state.playersMeta[p.id] = { draftGroupId: null, orderNo: null, battleGroupId: null, pointsSpent: 0, roster: [], wins: 0, losses: 0 };
    }
  });

  // 2. Lock exact Pool A (1-16) and Pool B (1-16) order
  const gA = state.draftGroups.find(x => x.id === 1);
  const gB = state.draftGroups.find(x => x.id === 2);
  gA.playerIds = poolA.map(p => p.id);
  gA.draftOrder = poolA.map(p => p.id);
  gB.playerIds = poolB.map(p => p.id);
  gB.draftOrder = poolB.map(p => p.id);

  poolA.forEach((p, idx) => {
    state.playersMeta[p.id].draftGroupId = 1;
    state.playersMeta[p.id].orderNo = idx + 1;
  });
  poolB.forEach((p, idx) => {
    state.playersMeta[p.id].draftGroupId = 2;
    state.playersMeta[p.id].orderNo = idx + 1;
  });

  state.draftRolled = true;
  state.ordersRolled = true;

  updateRegCounter();
  renderTabs();
  const ok = await saveState(toast);
  if (ok) {
    toast(`Restored all 32 players + locked Pool A (1–16) & Pool B (1–16) in Firebase!`);
  } else {
    toast(`Restored locally (check Firebase sync).`);
  }
}

const MAX_QUEUE_SLOTS = 15;

function getEffectiveQueue(uid, poolId) {
  const m = getMeta(uid);
  const taken = getDraftedInPool(poolId);
  const cleaned = Array.isArray(m.queue) ? m.queue.filter(n => !taken.has(n.toLowerCase())) : [];
  m.queue = cleaned;
  return cleaned;
}

function pruneTakenFromPoolQueues(poolId, monNameLower) {
  const g = state.draftGroups.find(x => x.id === poolId);
  if (!g) return;
  g.playerIds.forEach(pid => {
    const pm = getMeta(pid);
    if (Array.isArray(pm.queue) && pm.queue.length) {
      pm.queue = pm.queue.filter(n => n.toLowerCase() !== monNameLower);
    }
  });
}

async function addToQueue() {
  if (!currentUser || currentUser.role === "admin") return;
  const input = document.getElementById("queueInput");
  if (!input) return;
  const rawName = input.value.trim();
  const mon = POKEMON_MAP[rawName.toLowerCase()];
  if (!mon) return toast("Pokémon not found.");
  const uid = currentUser.id;
  const mLocal = getMeta(uid);
  const gLocal = state.draftGroups.find(x => x.id === mLocal.draftGroupId);
  if (!gLocal) return toast("Wait until assigned to a draft pool.");
  if (getDraftedInPool(gLocal.id).has(mon.name.toLowerCase())) return toast(`${mon.name} is already drafted in your pool.`);
  const qLocal = getEffectiveQueue(uid, gLocal.id);
  if (qLocal.some(n => String(n || "").trim().toLowerCase() === mon.name.toLowerCase())) return toast(`${mon.name} is already in your queue.`);
  if (qLocal.length >= MAX_QUEUE_SLOTS) return toast(`Queue is full (max ${MAX_QUEUE_SLOTS} slots).`);
  input.value = "";

  const turnLocal = gLocal.draftStarted && !gLocal.draftComplete && !gLocal.draftPaused ? getSnakeTurn(gLocal.draftOrder, gLocal.pickIndex) : null;
  if (turnLocal && turnLocal.playerId === uid) {
    const txRes = await runLeagueTransaction((st) => {
      beginDeferredPings();
      const m = getMeta(uid);
      const g = st.draftGroups.find(x => x.id === m.draftGroupId);
      if (!g) return { ok: false, error: "Draft pool not found." };
      if (getDraftedInPool(g.id).has(mon.name.toLowerCase())) return { ok: false, error: `${mon.name} is already drafted in your pool.` };
      const q = getEffectiveQueue(uid, g.id);
      if (!q.some(n => String(n || "").trim().toLowerCase() === mon.name.toLowerCase())) q.push(mon.name);
      m.queue = q;
      const drafted = processAutoDraftQueue(g);
      if (drafted && !g.draftComplete) sendDiscordTurnPing(g);
      return { ok: true, drafted, queueLen: m.queue.length };
    }, toast);
    if (txRes.ok) {
      flushDeferredPings();
      if (!txRes.result.drafted) toast(`Added ${mon.name} to queue (#${txRes.result.queueLen}).`);
    } else {
      discardDeferredPings();
    }
    renderTabs();
    return;
  }

  qLocal.push(mon.name);
  mLocal.queue = qLocal;
  renderTabs();
  const saved = await savePlayerQueue(uid, qLocal, toast);
  if (saved) toast(`Added ${mon.name} to queue (#${qLocal.length}).`);
}

async function moveQueueItem(index, delta) {
  if (!currentUser || currentUser.role === "admin") return;
  const uid = currentUser.id;
  const m = getMeta(uid);
  const g = state.draftGroups.find(x => x.id === m.draftGroupId);
  if (!g) return;
  const q = getEffectiveQueue(uid, g.id);
  const newIdx = index + delta;
  if (newIdx < 0 || newIdx >= q.length) return;
  const tmp = q[index];
  q[index] = q[newIdx];
  q[newIdx] = tmp;
  m.queue = q;
  renderTabs();
  await savePlayerQueue(uid, q, toast);
}

async function removeFromQueue(index) {
  if (!currentUser || currentUser.role === "admin") return;
  const uid = currentUser.id;
  const m = getMeta(uid);
  const g = state.draftGroups.find(x => x.id === m.draftGroupId);
  if (!g) return;
  const q = getEffectiveQueue(uid, g.id);
  const removed = q.splice(index, 1)[0];
  m.queue = q;
  renderTabs();
  await savePlayerQueue(uid, q, toast);
  if (removed) toast(`Removed ${removed} from queue.`);
}

function pickTopFromQueue() {
  if (!currentUser || currentUser.role === "admin") return;
  const m = getMeta(currentUser.id);
  const g = state.draftGroups.find(x => x.id === m.draftGroupId);
  if (!g) return;
  const turn = g.draftStarted && !g.draftComplete ? getSnakeTurn(g.draftOrder, g.pickIndex) : null;
  if (!turn || turn.playerId !== currentUser.id) return toast("Not your turn right now.");
  const q = getEffectiveQueue(currentUser.id, g.id);
  if (!q.length) return toast("Your queue has no available Pokémon.");
  const topName = q[0];
  const pickInput = document.getElementById("pickName");
  if (pickInput) {
    pickInput.value = topName;
    previewPick();
    toast(`Loaded #1 priority (${topName}) — enter your password and click Confirm Selection!`);
  }
}


function processAutoDraftQueue(g) {
  if (!g || g.draftPaused) return false;
  let safety = 0;
  let draftedAny = false;
  while (g && g.draftStarted && !g.draftComplete && !g.draftPaused && safety < 50) {
    safety++;
    const turn = getSnakeTurn(g.draftOrder, g.pickIndex);
    if (!turn || !turn.playerId) break;
    const pid = turn.playerId;
    const m = getMeta(pid);
    if (!m || !Array.isArray(m.queue) || m.queue.length === 0) break;
    if (m.roster.length >= MAX_PICK_MONS) break;
    const taken = getDraftedInPool(g.id);
    // Prune already-taken mons from this player's queue without clearing the rest
    m.queue = m.queue
      .map(n => String(n || "").trim())
      .filter(n => n && !taken.has(n.toLowerCase()));
    if (m.queue.length === 0) break;
    // Find the first queued Pokémon that fits the remaining budget
    let chosenIdx = -1;
    let chosenMon = null;
    for (let i = 0; i < m.queue.length; i++) {
      const candidate = POKEMON_MAP[m.queue[i].toLowerCase()];
      if (candidate && !taken.has(candidate.name.toLowerCase()) && (m.pointsSpent || 0) + candidate.points <= BUDGET) {
        chosenIdx = i;
        chosenMon = candidate;
        break;
      }
    }
    if (!chosenMon) break;
    // Draft the chosen mon and remove only that mon from the pool's queues (remaining stay!)
    m.roster.push({ ...chosenMon });
    m.pointsSpent += chosenMon.points;
    m.tookCurrentTurnPick = false;
    if (!canPlayerDraftMore(g.id, pid)) m.missedPicks = 0;
    m.queue.splice(chosenIdx, 1);
    pruneTakenFromPoolQueues(g.id, chosenMon.name.toLowerCase());
    draftedAny = true;
    const u = getUser(pid);
    recordRoundPick(g, turn.round, pid, chosenMon.name, false);
    sendQueuePickDiscordPing(g, u, chosenMon.name, turn.round, g.pickIndex, false);
    toast(`Auto-drafted ${chosenMon.name} (${chosenMon.points} pts) for ${u ? u.username : "Player"} from queue!`);
    const nxt = findNextEligible(g, g.pickIndex + 1);
    if (nxt === -1) {
      g.draftComplete = true;
      g.deadline = null;
      g.pickIndex = -1;
      announceRoundSummaryIfDone(g, turn.round, null, true);
      sendPoolClosedDiscordPing(g);
      break;
    } else {
      const nextTurn = getSnakeTurn(g.draftOrder, nxt);
      announceRoundSummaryIfDone(g, turn.round, nextTurn ? nextTurn.round : null, false);
      g.pickIndex = nxt;
      g.deadline = Date.now() + pickDurationMs(nextTurn.playerId);
    }
  }
  return draftedAny;
}

async function togglePauseDraft(gid) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const txRes = await runLeagueTransaction((st) => {
    beginDeferredPings();
    const g = st.draftGroups.find(x => x.id === gid);
    if (!g || !g.draftStarted || g.draftComplete) return { ok: false, error: "Draft is not active." };
    if (g.draftPaused) {
      const turn = getSnakeTurn(g.draftOrder, g.pickIndex);
      const freshMs = turn ? pickDurationMs(turn.playerId) : LATER_PICK_MS;
      g.draftPaused = false;
      g.deadline = Date.now() + freshMs;
      g.pausedRemainingMs = null;
      if (!checkAndClosePoolIfDone(g, turn ? turn.round : null)) {
        processAutoDraftQueue(g);
        if (!g.draftComplete) sendDiscordTurnPing(g);
      }
      return { ok: true, resumed: true, draftComplete: g.draftComplete, groupName: g.name, freshMs };
    } else {
      g.draftPaused = true;
      g.pausedRemainingMs = g.deadline ? Math.max(0, g.deadline - Date.now()) : 0;
      return { ok: true, resumed: false, groupName: g.name, pausedMs: g.pausedRemainingMs };
    }
  }, toast);
  if (txRes.ok) {
    flushDeferredPings();
    const r = txRes.result;
    if (r.resumed) {
      toast(r.draftComplete ? `${r.groupName} is now closed — all players done!` : `${r.groupName} timer restarted! (${fmtTime(r.freshMs)} for current turn in snake order)`);
    } else {
      toast(`${r.groupName} timer stopped (paused at ${fmtTime(r.pausedMs)}).`);
    }
  } else {
    discardDeferredPings();
  }
  renderTabs();
}

window.getPoolWebhookUrl = getPoolWebhookUrl;
window.sendCustomDiscordPing = sendCustomDiscordPing;

window.sendCustomUserPing = sendCustomUserPing;
window.postDiscordWebhook = postDiscordWebhook;
window.sendManualPickDiscordPing = sendManualPickDiscordPing;
window.previewMissedPick = previewMissedPick;
window.submitMissedPick = submitMissedPick;

function adminSelectForManualPick(uid) {
  const sel = document.getElementById("adminManualPickUser");
  const chk = document.getElementById("adminManualPickDecrementMissed");
  const inp = document.getElementById("adminManualPickMon");
  if (sel) sel.value = uid;
  if (chk) chk.checked = true;
  if (inp) {
    inp.scrollIntoView({ behavior: "smooth", block: "center" });
    inp.focus();
  }
}

window.adminAddManualPokemon = adminAddManualPokemon;
window.adminSelectForManualPick = adminSelectForManualPick;
window.sendMakeUpPickDiscordPing = sendMakeUpPickDiscordPing;
window.adminPingCurrentTurn = adminPingCurrentTurn;
