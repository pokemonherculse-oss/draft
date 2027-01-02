import {
  MAX_PLAYERS,
  TOTAL_WEEKS,
  BUDGET,
  MAX_PICK_MONS,
  MIN_TRADE_MONS,
  MAX_PLAYER_TRADES,
  ROSTER_SLOTS,
  ADMIN_EMAIL,
  STORAGE_KEY,
  SESSION_KEY,
  LATER_PICK_MS,
  DISCORD_WEBHOOK_POOL_1,
  DISCORD_WEBHOOK_POOL_2
} from "./config.js?v=59";
import { POKEMON_POOL, POKEMON_MAP, renderTypes, spriteImg, toShowdownSlug, TRAINER_AVATARS, getTrainerAvatarId, resolveAvatarInfo, trainerAvatarImg, monTierClass, getPokemonSpriteUrls } from "./pokemon.js?v=59";
import {
  state, defaultState, setState, saveState, initFirebase,
  loginAdminWithFirebase, verifyAdminPassword, verifyCurrentAuthUser, registerPlayerWithFirebase, loginPlayerWithFirebase, logoutFirebase,
  getPlayers, getSpectators, getUser, getMeta, shuffle, getSnakeTurn,
  getDraftedInPool, findNextEligible, pickDurationMs, fmtTime,
  generateRoundRobin, getGroupStandings, getStealableRosterInfo, claimTurnPingLock, releaseTurnPingLock, canPlayerDraftMore, getPendingSkippedPlayers, getMinAvailableCost, markLastPingKeyInFirestore, savePlayerQueue, mutatePlayerQueue, runLeagueTransaction, verifyPlayerPassword, getPlayerTradeEligibility
} from "./state.js?v=59";
import {
  viewAdmin, viewDraftBoards, viewLeaderboards, setLeaderboardSection, setLeaderboardGroupFilter, viewWeeks, setMatchesGroupFilter, setMatchesWeekFilter,
  viewPlayoffs, viewPlayerDraft, viewPlayerRoster, viewPlayerMatchup,
  viewPool, renderPoolRows, viewAllPlayerNames, viewDiscordPings, viewPlayersPicks, setPlayersPicksFilter, onPlayersPicksSearch, viewTrades, setFreeAgentFilter, onFreeAgentSearch, renderFreeAgentRows,
  setAdminTradeStatusFilter, setAdminTradePoolFilter, onAdminTradeSearch,
  toggleAdminTradeSelect, toggleAdminTradeSelectAllShown,
  setAdminTradeHistFilter, onAdminTradeHistSearch,
  getAdminTradeShownCompletedIds, getAdminTradeSelectedIds, clearAdminTradeSelection
} from "./ui.js?v=59";

let currentUser = null;
let currentTab = "";
let tickTimer = null;

function _normMonName(raw) {
  return String(raw || "").replace(/[’`]/g, "'").replace(/\s+/g, " ").trim();
}
function _resolveMon(raw) {
  const key = _normMonName(raw).toLowerCase();
  if (!key) return null;
  return POKEMON_MAP[key] || null;
}
function _findBestQueuedMon(groupId, m) {
  if (!m || !Array.isArray(m.queue) || !m.queue.length) return { idx: -1, mon: null };
  const taken = getDraftedInPool(groupId);
  const spent = Number(m.pointsSpent) || 0;
  for (let i = 0; i < m.queue.length; i++) {
    const candidate = _resolveMon(m.queue[i]);
    if (candidate && !taken.has(candidate.name.toLowerCase()) && spent + candidate.points <= BUDGET) {
      return { idx: i, mon: candidate };
    }
  }
  return { idx: -1, mon: null };
}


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
  document.body.classList.toggle("player-mode", user.role !== "admin");
  document.getElementById("navUsername").textContent = user.username;
  _syncTopbarAvatar(user);
  const rb = document.getElementById("roleBadge");
  rb.textContent = user.role.toUpperCase();
  rb.className = "badge " + (user.role === "admin" ? "b-amber" : user.role === "spectator" ? "b-purple" : "b-blue");
  const dBtn = document.getElementById("navDiscordBtn");
  if (dBtn) dBtn.classList.toggle("hidden", user.role === "admin");
  currentTab = user.role === "admin" ? "admin" : user.role === "spectator" ? "draft_boards" : "player_draft";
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
  document.body.classList.remove("player-mode");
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
        { id: "trades", label: "Trades" },
        { id: "pool", label: "Pokémon Pool (365)" }
      ]
    : currentUser.role === "spectator"
      ? [
          { id: "draft_boards", label: "Draft Boards" },
          { id: "players_picks", label: "Players Picks" },
          { id: "leaderboard", label: "Leaderboards & Groups" },
          { id: "weeks", label: "7-Week Schedule" },
          { id: "playoffs", label: "Playoffs" },
          { id: "trades", label: "Trades (View)" },
          { id: "pool", label: "Pokémon Pool (365)" }
        ]
      : [
          { id: "player_draft", label: "My Draft Pool" },
          { id: "my_roster", label: "My 15 Slots" },
          { id: "players_picks", label: "Players Picks" },
          { id: "leaderboard", label: "Leaderboards & Groups" },
          { id: "my_matchup", label: "My Matchup (Bo3)" },
          { id: "weeks", label: "All Matches" },
          { id: "playoffs", label: "Playoffs" },
          { id: "pool", label: "Pokémon Pool (365)" },
          ...(!getMeta(currentUser.id).tradesFinished ? [{ id: "trades", label: "Trades" }] : []),
          { id: "discord_pings", label: "Discord Pings" }
        ];
  if (currentUser.role === "spectator" && ["admin", "all_names", "player_draft", "my_roster", "my_matchup", "discord_pings"].includes(currentTab)) {
    currentTab = "draft_boards";
  }
  if (currentUser.role !== "admin" && currentTab === "trades" && getMeta(currentUser.id).tradesFinished) {
    currentTab = "player_draft";
  }
  document.getElementById("navTabs").innerHTML = tabs.map(t =>
    `<button class="nav-tab ${currentTab===t.id?'active':''}" onclick="switchTab('${t.id}')">${t.label}</button>`
  ).join("");
  const b = document.getElementById("tabBody");
  if (currentTab === "admin") return viewAdmin(b);
  if (currentTab === "all_names") return viewAllPlayerNames(b);
  if (currentTab === "draft_boards") return viewDraftBoards(b, currentUser);
  if (currentTab === "leaderboard") return viewLeaderboards(b, currentUser);
  if (currentTab === "weeks") return viewWeeks(b, currentUser);
  if (currentTab === "playoffs") return viewPlayoffs(b, currentUser);
  if (currentTab === "player_draft") return viewPlayerDraft(b, currentUser);
  if (currentTab === "my_roster") return viewPlayerRoster(b, currentUser);
  if (currentTab === "my_matchup") return viewPlayerMatchup(b, currentUser);
  if (currentTab === "players_picks") return viewPlayersPicks(b);
  if (currentTab === "pool") return viewPool(b, currentUser);
  if (currentTab === "trades") return viewTrades(b, currentUser);
  if (currentTab === "discord_pings") return viewDiscordPings(b, currentUser);
}

let _renderTabsTimer = null;
function scheduleRenderTabs(delayMs = 80) {
  if (_renderTabsTimer) clearTimeout(_renderTabsTimer);
  _renderTabsTimer = setTimeout(() => {
    _renderTabsTimer = null;
    if (currentUser) renderTabs();
  }, delayMs);
}


async function resetMyPassword() {
  if (!currentUser || currentUser.role === "admin") return;
  const newEl = document.getElementById("myNewPass");
  const confEl = document.getElementById("myNewPassConfirm");
  const newPass = newEl ? newEl.value.trim() : "";
  const confPass = confEl ? confEl.value.trim() : "";

  if (newPass.length < 6) return toast("New password must be at least 6 characters.");
  if (newPass !== confPass) return toast("New passwords do not match.");

  const u = state.users.find(x => x.id === currentUser.id);
  if (!u) return toast("Account not found.");
  u.password = newPass;
  currentUser.password = newPass;
  if (newEl) newEl.value = "";
  if (confEl) confEl.value = "";
  const ok = await saveState(toast);
  if (ok) {
    toast("Password updated! Use your new password for trades and picks.");
  }
  renderTabs();
}


async function adminSetUserRole(pid, newRole) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const u = getUser(pid);
  if (!u || u.role === "admin") return toast("Player not found.");
  const m = getMeta(pid);
  if (newRole === "spectator" && m.draftGroupId) {
    return toast(`Cannot convert "${u.username}" — they are in an active draft pool.`);
  }
  const label = newRole === "spectator" ? "Spectator" : "Player";
  if (!confirm(`Convert "${u.username}" to ${label}?\n(No draft data, rosters, or trades will be changed.)`)) return;
  u.role = newRole;
  renderTabs();
  const ok = await saveState(toast);
  if (ok) toast(`${u.username} is now a ${label}.`);
}

async function adminConvertUnassignedToSpectators() {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const unassigned = getPlayers().filter(p => !getMeta(p.id).draftGroupId);
  if (!unassigned.length) return toast("All players are currently in a draft pool.");
  if (!confirm(`Convert ${unassigned.length} unassigned account(s) (NOT in any draft pool) to Spectators?\n\nExisting draft members, pools, rosters, and trades will NOT be touched.`)) return;
  unassigned.forEach(u => { u.role = "spectator"; });
  renderTabs();
  const ok = await saveState(toast);
  if (ok) toast(`Converted ${unassigned.length} account(s) to Spectators!`);
}

function switchTab(id) {
  if (id === "trades" && currentUser && currentUser.role !== "admin" && getMeta(currentUser.id).tradesFinished) {
    toast("You have finished trading and can't enter the Trade page again.");
    return;
  }
  currentTab = id;
  renderTabs();
  const tb = document.getElementById("tabBody");
  if (tb) {
    tb.classList.remove("tab-anim");
    void tb.offsetWidth;
    tb.classList.add("tab-anim");
  }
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
    g.snakeDone = false;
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
    if (!g || g.draftComplete || g.snakeDone || g.pickIndex < 0) return { ok: false, error: "No active snake turn to skip." };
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
      g.snakeDone = true;
      g.deadline = null;
      g.pickIndex = -1;
      checkAndClosePoolIfDone(g, prevRound);
    } else {
      const nextTurn = getSnakeTurn(g.draftOrder, nxt);
      announceRoundSummaryIfDone(g, prevRound, nextTurn ? nextTurn.round : null, false);
      g.pickIndex = nxt;
      g.deadline = Date.now() + pickDurationMs(nextTurn.playerId);
      processAutoDraftQueue(g);
      if (!g.draftComplete && !g.snakeDone) sendDiscordTurnPing(g);
    }
    const pendingSkippedCount = getPendingSkippedPlayers(g).length;
    return { ok: true, draftComplete: g.draftComplete, catchUp: !g.draftComplete && !!g.snakeDone, pendingSkippedCount, groupName: g.name };
  }, toast);
  if (txRes.ok) {
    flushDeferredPings();
    if (txRes.result.draftComplete) {
      toast(`${txRes.result.groupName} is now closed — all players done!`);
    } else if (txRes.result.catchUp) {
      toast(`Regular turns finished! Waiting for ${txRes.result.pendingSkippedCount} skipped player(s) to pick before closing.`);
    } else {
      toast("Turn skipped.");
    }
  } else {
    discardDeferredPings();
  }
  renderTabs();
}

function _ensureSeasonArrays() {
  if (!Array.isArray(state.createdWeeks)) state.createdWeeks = [];
  if (!Array.isArray(state.startedWeeks)) state.startedWeeks = [];
  if (!state.roundRobinPlan || typeof state.roundRobinPlan !== "object") state.roundRobinPlan = {};
  if (!Array.isArray(state.matchups)) state.matchups = [];
}

function _processBorrowedPokemonForWeek(targetWeek) {
  let returnedCount = 0;
  let deliveredCount = 0;
  const players = getPlayers();

  // 1. Return any temporary stolen Pokémon whose returnWeek <= targetWeek
  players.forEach(p => {
    const pm = getMeta(p.id);
    if (!Array.isArray(pm.roster)) pm.roster = [];
    for (let i = pm.roster.length - 1; i >= 0; i--) {
      const mon = pm.roster[i];
      if (mon && mon.borrowedFrom && Number(mon.returnWeek || 0) <= targetWeek) {
        const ownerM = getMeta(mon.borrowedFrom);
        if (!Array.isArray(ownerM.roster)) ownerM.roster = [];
        const cleanMon = { ...mon };
        delete cleanMon.borrowedFrom;
        delete cleanMon.borrowedFromName;
        delete cleanMon.borrowedWeek;
        delete cleanMon.returnWeek;
        delete cleanMon.matchId;
        if (!ownerM.roster.some(r => r.name.toLowerCase() === cleanMon.name.toLowerCase())) {
          ownerM.roster.push(cleanMon);
        }
        pm.roster.splice(i, 1);
        if (mon.matchId) {
          const mm = state.matchups.find(x => x.id === mon.matchId);
          if (mm) mm.stealReturned = true;
        }
        returnedCount++;
      }
    }
  });

  // 2. Deliver any pending steals from previous week(s) whose deliverWeek <= targetWeek
  (state.matchups || []).forEach(m => {
    if (!m.stealPending || m.stealDelivered || !m.stolenMon || !m.stealFrom || !m.stealTo) return;
    if (Number(m.deliverWeek || (m.week + 1)) > targetWeek) return;
    const fromM = getMeta(m.stealFrom);
    const toM = getMeta(m.stealTo);
    const fromU = getUser(m.stealFrom);
    if (!Array.isArray(fromM.roster) || !Array.isArray(toM.roster)) return;
    const idx = fromM.roster.findIndex(r => r && !r.borrowedFrom && r.name.toLowerCase() === m.stolenMon.toLowerCase());
    if (idx !== -1) {
      const [mon] = fromM.roster.splice(idx, 1);
      toM.roster.push({
        ...mon,
        borrowedFrom: m.stealFrom,
        borrowedFromName: fromU ? fromU.username : "Owner",
        borrowedWeek: m.week,
        returnWeek: Number(m.returnWeek || (m.week + 2)),
        matchId: m.id
      });
      m.stealDelivered = true;
      m.stealPending = false;
      deliveredCount++;
    }
  });

  return { returnedCount, deliveredCount };
}

function _returnAllRegularSeasonBorrows() {
  return _processBorrowedPokemonForWeek(999).returnedCount;
}

async function rollBattleGroups() {
  if (!(await requireAdminPassword("create 4 battle pools"))) return;
  const players = getPlayers();
  const poolA = shuffle(players.filter(p => getMeta(p.id).draftGroupId === 1).map(p => p.id));
  const poolB = shuffle(players.filter(p => getMeta(p.id).draftGroupId === 2).map(p => p.id));
  if (poolA.length < 2 || poolB.length < 2) {
    return toast("Both Pool A and Pool B need assigned players before dividing into 8+8 battle groups.");
  }
  const midA = Math.ceil(poolA.length / 2);
  const midB = Math.ceil(poolB.length / 2);
  const splits = [
    { id: 1, name: "Group A (Pool A)", poolId: 1, playerIds: poolA.slice(0, midA) },
    { id: 2, name: "Group B (Pool A)", poolId: 1, playerIds: poolA.slice(midA) },
    { id: 3, name: "Group C (Pool B)", poolId: 2, playerIds: poolB.slice(0, midB) },
    { id: 4, name: "Group D (Pool B)", poolId: 2, playerIds: poolB.slice(midB) }
  ];
  state.battleGroups = splits;
  state.roundRobinPlan = {};
  splits.forEach(bg => {
    bg.playerIds.forEach(pid => { getMeta(pid).battleGroupId = bg.id; });
    const rrWeeks = generateRoundRobin(bg.playerIds);
    const weekMap = {};
    rrWeeks.forEach((pairs, idx) => {
      weekMap[`w${idx + 1}`] = pairs.map(([p1, p2]) => ({ p1, p2 }));
    });
    state.roundRobinPlan[String(bg.id)] = weekMap;
  });
  state.battleRolled = true;
  state.seasonStarted = false;
  state.currentWeek = 0;
  state.createdWeeks = [];
  state.startedWeeks = [];
  state.matchups = [];
  renderTabs();
  toast(`Created 4 Battle Pools: Pool A (${splits[0].playerIds.length}+${splits[1].playerIds.length}) & Pool B (${splits[2].playerIds.length}+${splits[3].playerIds.length})!`);
  saveState(toast);
}

async function adminCreateWeek(weekNum) {
  if (!(await requireAdminPassword(`create Week ${weekNum} matches`))) return;
  if (!state.battleRolled) return toast("Create the 4 Battle Pools first.");
  _ensureSeasonArrays();
  const w = Number(weekNum);
  if (w < 1 || w > TOTAL_WEEKS) return;
  if (state.createdWeeks.includes(w) || state.matchups.some(m => m.week === w)) {
    return toast(`Week ${w} is already created.`);
  }
  state.battleGroups.forEach(bg => {
    const key = String(bg.id);
    let planForGroup = state.roundRobinPlan[key];
    if (!planForGroup || Array.isArray(planForGroup) || !planForGroup[`w${w}`]) {
      const rrWeeks = Array.isArray(planForGroup) && planForGroup.length ? planForGroup : generateRoundRobin(bg.playerIds);
      const weekMap = {};
      rrWeeks.forEach((ps, idx) => {
        weekMap[`w${idx + 1}`] = (ps || []).map(pair => Array.isArray(pair) ? { p1: pair[0], p2: pair[1] } : pair);
      });
      state.roundRobinPlan[key] = weekMap;
      planForGroup = weekMap;
    }
    const pairs = planForGroup[`w${w}`] || [];
    pairs.forEach((pair, i) => {
      const p1 = Array.isArray(pair) ? pair[0] : pair.p1;
      const p2 = Array.isArray(pair) ? pair[1] : pair.p2;
      state.matchups.push({
        id: `w${w}_g${bg.id}_m${i}`,
        week: w,
        battleGroupId: bg.id,
        format: "Bo3",
        p1, p2,
        games: [null, null, null],
        winner: null,
        score: null,
        reportedBy: null,
        protectedMon: null,
        needsLoserProtect: false,
        stolenMon: null,
        stealCompleted: false,
        stealPending: false,
        stealDelivered: false,
        stealReturned: false,
        deliverWeek: w + 1,
        returnWeek: w + 2,
        stealFrom: null,
        stealTo: null
      });
    });
  });
  state.createdWeeks.push(w);
  state.createdWeeks.sort((a, b) => a - b);
  saveState(toast);
  toast(`Week ${w} Bo3 matchups created across all 4 pools!`);
  renderTabs();
}

async function adminStartWeek(weekNum) {
  if (!(await requireAdminPassword(`start Week ${weekNum}`))) return;
  _ensureSeasonArrays();
  const w = Number(weekNum);
  if (!state.createdWeeks.includes(w) && !state.matchups.some(m => m.week === w)) {
    return toast(`Create Week ${w} first before starting it.`);
  }
  if (state.startedWeeks.includes(w)) {
    return toast(`Week ${w} has already started.`);
  }
  const { returnedCount, deliveredCount } = _processBorrowedPokemonForWeek(w);
  state.startedWeeks.push(w);
  state.startedWeeks.sort((a, b) => a - b);
  state.seasonStarted = true;
  state.currentWeek = Math.max(state.currentWeek || 0, w);
  saveState(toast);
  const parts = [`Week ${w} (Bo3) started!`];
  if (deliveredCount > 0) parts.push(`${deliveredCount} stolen mon(s) delivered to winners`);
  if (returnedCount > 0) parts.push(`${returnedCount} borrowed mon(s) returned to owners`);
  toast(parts.join(" • "));
  renderTabs();
}

// Keep legacy generateSeason & startBattleWeek wrappers for safety
async function generateSeason() {
  for (let w = 1; w <= TOTAL_WEEKS; w++) {
    if (!state.matchups.some(m => m.week === w)) {
      await adminCreateWeek(w);
    }
  }
}

async function startBattleWeek() {
  _ensureSeasonArrays();
  const nextW = (state.startedWeeks.length ? Math.max(...state.startedWeeks) : 0) + 1;
  if (nextW <= TOTAL_WEEKS) await adminStartWeek(nextW);
}

function _finalizeMatchWinner(m, wid, scoreStr, reporterName, isPlayoff = false, stage = null) {
  if (!m || m.winner) return false;
  m.winner = wid;
  m.score = scoreStr || "2-0";
  m.reportedBy = reporterName || "Admin";
  const lid = m.p1 === wid ? m.p2 : m.p1;
  if (!isPlayoff) {
    getMeta(wid).wins = (getMeta(wid).wins || 0) + 1;
    getMeta(lid).losses = (getMeta(lid).losses || 0) + 1;
  } else {
    const po = state.playoffs;
    if (po) {
      if (stage === "playIn") {
        const q = po.qf.find(x => x.fromPlayIn === m.id);
        if (q) q.p2 = wid;
      } else if (stage === "qf") {
        po.sf.forEach(s => {
          if (s.fromA === m.id) s.p1 = wid;
          if (s.fromB === m.id) s.p2 = wid;
        });
      } else if (stage === "sf") {
        if (m.id === "sf_0") po.final.p1 = wid;
        if (m.id === "sf_1") po.final.p2 = wid;
      } else if (stage === "final") {
        po.champion = wid;
      }
    }
  }
  // Evaluate highest-value protection rule for the loser
  if (!isPlayoff || stage !== "final") {
    const info = getStealableRosterInfo(lid, m.protectedMon);
    if (info.needsProtect) {
      m.needsLoserProtect = true;
      m.protectedMon = null;
    } else {
      m.needsLoserProtect = false;
      m.protectedMon = info.activeProtected;
    }
  }
  return true;
}

async function setMatchWinner(mid, wid, scoreStr = "2-0") {
  if (!(await requireAdminPassword("set match winner"))) return;
  const m = state.matchups.find(x => x.id === mid);
  if (!m || m.winner) return;
  const lid = m.p1 === wid ? m.p2 : m.p1;
  m.games = scoreStr === "2-1" ? [wid, lid, wid] : [wid, wid, null];
  _finalizeMatchWinner(m, wid, scoreStr, "Admin", false);
  saveState(toast);
  toast(m.needsLoserProtect
    ? "Result saved! Loser has tied highest-value mons and must protect 1 before winner steals."
    : "Bo3 result saved! Winner may now select 1 Pokémon to steal (arrives next week).");
  renderTabs();
}

async function reportBo3Game(mid, gameIdx, outcome) {
  if (!currentUser || currentUser.role !== "player") return;
  _ensureSeasonArrays();
  const m = state.matchups.find(x => x.id === mid);
  if (!m) return toast("Match not found.");
  if (m.winner) return toast("This match is already completed.");
  if (!state.startedWeeks.includes(m.week) && !(state.seasonStarted && m.week <= state.currentWeek)) {
    return toast(`Week ${m.week} has not started yet. Wait for Admin to click Start Week ${m.week}.`);
  }
  if (m.p1 !== currentUser.id && m.p2 !== currentUser.id) return toast("This is not your match.");
  const pass = document.getElementById("repPass_" + mid)?.value || "";
  const activeUser = getUser(currentUser.id) || currentUser;
  const pwRes = await verifyPlayerPassword(activeUser, pass);
  if (!pwRes.ok) return toast(pwRes.error || "Incorrect password.");

  if (!Array.isArray(m.games) || m.games.length !== 3) m.games = [null, null, null];
  const oppId = m.p1 === currentUser.id ? m.p2 : m.p1;
  const roundWinner = outcome === "win" ? currentUser.id : oppId;
  m.games[gameIdx] = roundWinner;

  const p1Wins = m.games.filter(x => x === m.p1).length;
  const p2Wins = m.games.filter(x => x === m.p2).length;
  if (p1Wins >= 2 || p2Wins >= 2) {
    const wid = p1Wins >= 2 ? m.p1 : m.p2;
    const wScore = Math.max(p1Wins, p2Wins);
    const lScore = Math.min(p1Wins, p2Wins);
    _finalizeMatchWinner(m, wid, `${wScore}-${lScore}`, activeUser.username, false);
    saveState(toast);
    toast(wid === currentUser.id
      ? `Match Won (${wScore}-${lScore} Bo3)! ${m.needsLoserProtect ? "Waiting for opponent to protect 1 tied highest-value mon." : "Select 1 Pokémon to steal!"}`
      : `Match Lost (${wScore}-${lScore} Bo3). ${m.needsLoserProtect ? "You have tied highest-value mons — click Protect to save 1!" : ""}`);
  } else {
    saveState(toast);
    toast(`Round ${gameIdx + 1} recorded! Score: ${p1Wins}-${p2Wins}`);
  }
  renderTabs();
}

async function reportMyMatch(mid, outcome) {
  await reportBo3Game(mid, 0, outcome);
}

async function protectHighestMon(mid, isPlayoff = false, stage = null) {
  if (!currentUser) return;
  const sel = document.getElementById("protSel_" + mid);
  const monName = (sel?.value || "").trim();
  if (!monName) return toast("Select which highest-value Pokémon to protect.");
  let m = null;
  if (isPlayoff && state.playoffs) {
    m = stage === "final" ? state.playoffs.final : (state.playoffs[stage] || []).find(x => x.id === mid);
  } else {
    m = state.matchups.find(x => x.id === mid);
  }
  if (!m || !m.winner) return toast("Match not completed yet.");
  const loserId = m.p1 === m.winner ? m.p2 : m.p1;
  if (currentUser.role !== "admin") {
    if (currentUser.id !== loserId) return toast("Only the losing player can choose which tied highest-value Pokémon to protect.");
    const pass = document.getElementById("protPass_" + mid)?.value || "";
    const activeUser = getUser(currentUser.id) || currentUser;
    const pwRes = await verifyPlayerPassword(activeUser, pass);
    if (!pwRes.ok) return toast(pwRes.error || "Incorrect password.");
  }
  const info = getStealableRosterInfo(loserId, monName);
  if (!info.activeProtected || info.activeProtected.toLowerCase() !== monName.toLowerCase()) {
    return toast("You can only protect one of your highest-value Pokémon.");
  }
  m.protectedMon = info.activeProtected;
  m.needsLoserProtect = false;
  saveState(toast);
  toast(`🛡️ Protected ${m.protectedMon}! Winner can now choose from your remaining Pokémon.`);
  renderTabs();
}

async function generatePlayoffs() {
  if (!(await requireAdminPassword("create Playoffs"))) return;
  if (!state.battleRolled) return toast("Create Battle Pools first.");
  // Return any remaining regular-season temporary borrowed mons so everyone enters Playoffs clean
  const returned = _returnAllRegularSeasonBorrows();
  const playIn = [], qf = [], seed1Steals = [];
  state.battleGroups.forEach((bg, i) => {
    const st = getGroupStandings(bg.id);
    const pi = `pi_${i}`;
    seed1Steals.push({
      groupId: bg.id,
      groupName: bg.name,
      seed1Id: st[0] || null,
      rank4to8Ids: st.slice(3, 8),
      stolenMon: null,
      stolenFromId: null,
      stolenFromName: null,
      completed: false
    });
    playIn.push({
      id: pi, groupId: bg.id, label: `${bg.name} Play-In (#2 vs #3)`,
      p1: st[1] || null, p2: st[2] || null,
      games: [null, null, null], winner: null, score: null,
      protectedMon: null, needsLoserProtect: false, stolenMon: null, stealCompleted: false
    });
    qf.push({
      id: `qf_${i}`, groupId: bg.id, label: `${bg.name} QF (#1 vs Play-In W)`,
      p1: st[0] || null, p2: null, fromPlayIn: pi,
      games: [null, null, null], winner: null, score: null,
      protectedMon: null, needsLoserProtect: false, stolenMon: null, stealCompleted: false
    });
  });
  state.playoffs = {
    seed1Steals,
    stagesOpen: { playIn: true, qf: false, sf: false, final: false },
    playIn, qf,
    sf: [
      { id: "sf_0", label: "Semifinal 1 (Grp A vs Grp B)", p1: null, p2: null, fromA: "qf_0", fromB: "qf_1", games: [null, null, null], winner: null, score: null, protectedMon: null, needsLoserProtect: false, stolenMon: null, stealCompleted: false },
      { id: "sf_1", label: "Semifinal 2 (Grp C vs Grp D)", p1: null, p2: null, fromA: "qf_2", fromB: "qf_3", games: [null, null, null], winner: null, score: null, protectedMon: null, needsLoserProtect: false, stolenMon: null, stealCompleted: false }
    ],
    final: { id: "final", label: "Grand Final (Bo3)", p1: null, p2: null, games: [null, null, null], winner: null, score: null },
    champion: null
  };
  currentTab = "playoffs";
  renderTabs();
  toast(`Playoffs created! #1 Seeds can steal from ranks #4–#8, and #2 vs #3 Play-Ins are live!${returned ? ` (${returned} temp borrow(s) returned first)` : ""}`);
  saveState(toast);
}

async function adminStartPlayoffStage(stage) {
  if (!(await requireAdminPassword(`start Playoff stage (${stage.toUpperCase()})`))) return;
  const po = state.playoffs;
  if (!po) return toast("Create Playoffs first.");
  if (!po.stagesOpen) po.stagesOpen = { playIn: true, qf: false, sf: false, final: false };
  po.stagesOpen[stage] = true;
  saveState(toast);
  const label = stage === "qf" ? "Quarterfinals (#1 vs Play-In Winners)" : (stage === "sf" ? "Semifinals" : "Grand Final");
  toast(`${label} started!`);
  renderTabs();
}

async function setPlayoffWinner(stage, mid, wid, scoreStr = "2-0") {
  if (!(await requireAdminPassword("set playoff winner"))) return;
  const po = state.playoffs;
  if (!po) return;
  const match = stage === "final" ? po.final : po[stage].find(x => x.id === mid);
  if (!match || match.winner || !match.p1 || !match.p2) return;
  const lid = match.p1 === wid ? match.p2 : match.p1;
  match.games = scoreStr === "2-1" ? [wid, lid, wid] : [wid, wid, null];
  _finalizeMatchWinner(match, wid, scoreStr, "Admin", true, stage);
  renderTabs();
  toast(`${getUser(wid).username} advances!${stage !== "final" ? " Winner may steal 1 Pokémon permanently." : " 🏆 LEAGUE CHAMPION!"}`);
  saveState(toast);
}

async function reportPlayoffBo3Game(stage, mid, gameIdx, outcome) {
  if (!currentUser || currentUser.role !== "player") return;
  const po = state.playoffs;
  if (!po) return;
  if (po.stagesOpen && !po.stagesOpen[stage]) {
    return toast(`Wait for Admin to start ${stage.toUpperCase()} first.`);
  }
  const match = stage === "final" ? po.final : (po[stage] || []).find(x => x.id === mid);
  if (!match || match.winner || !match.p1 || !match.p2) return toast("Match is not ready or already finished.");
  if (match.p1 !== currentUser.id && match.p2 !== currentUser.id) return toast("This is not your playoff match.");
  const pass = document.getElementById("repPass_" + mid)?.value || "";
  const activeUser = getUser(currentUser.id) || currentUser;
  const pwRes = await verifyPlayerPassword(activeUser, pass);
  if (!pwRes.ok) return toast(pwRes.error || "Incorrect password.");

  if (!Array.isArray(match.games) || match.games.length !== 3) match.games = [null, null, null];
  const oppId = match.p1 === currentUser.id ? match.p2 : match.p1;
  match.games[gameIdx] = outcome === "win" ? currentUser.id : oppId;

  const p1Wins = match.games.filter(x => x === match.p1).length;
  const p2Wins = match.games.filter(x => x === match.p2).length;
  if (p1Wins >= 2 || p2Wins >= 2) {
    const wid = p1Wins >= 2 ? match.p1 : match.p2;
    const wScore = Math.max(p1Wins, p2Wins);
    const lScore = Math.min(p1Wins, p2Wins);
    _finalizeMatchWinner(match, wid, `${wScore}-${lScore}`, activeUser.username, true, stage);
    saveState(toast);
    toast(stage === "final"
      ? `🏆 ${getUser(wid).username} wins the Grand Final (${wScore}-${lScore})!`
      : `${getUser(wid).username} wins (${wScore}-${lScore})! Winner gets a PERMANENT steal.`);
  } else {
    saveState(toast);
    toast(`Playoff Round ${gameIdx + 1} recorded! Score: ${p1Wins}-${p2Wins}`);
  }
  renderTabs();
}

async function doPlayoffSeed1Steal(groupId) {
  if (!currentUser) return;
  const po = state.playoffs;
  if (!po || !Array.isArray(po.seed1Steals)) return;
  const entry = po.seed1Steals.find(x => x.groupId === groupId);
  if (!entry || entry.completed) return toast("This #1 Seed steal is already completed.");
  if (currentUser.role !== "admin" && currentUser.id !== entry.seed1Id) {
    return toast("Only the #1 seed of this group can claim this steal.");
  }
  const val = (document.getElementById("seed1StealSel_" + groupId)?.value || "").trim();
  if (!val || !val.includes("::")) return toast("Select a Pokémon from ranks #4–#8.");
  const [targetPid, monName] = val.split("::");
  if (!entry.rank4to8Ids.includes(targetPid)) return toast("Selected player is not ranked 4th–8th.");
  if (currentUser.role !== "admin") {
    const pass = document.getElementById("seed1StealPass_" + groupId)?.value || "";
    const activeUser = getUser(currentUser.id) || currentUser;
    const pwRes = await verifyPlayerPassword(activeUser, pass);
    if (!pwRes.ok) return toast(pwRes.error || "Incorrect password.");
  }
  const fromM = getMeta(targetPid);
  const toM = getMeta(entry.seed1Id);
  const idx = (fromM.roster || []).findIndex(r => r && r.name.toLowerCase() === monName.toLowerCase());
  if (idx === -1) return toast("Pokémon not found on that player's roster.");
  const [stolen] = fromM.roster.splice(idx, 1);
  toM.roster.push({ ...stolen, permanentStealFrom: getUser(targetPid)?.username || "Player" });
  entry.stolenMon = stolen.name;
  entry.stolenFromId = targetPid;
  entry.stolenFromName = getUser(targetPid)?.username || "Player";
  entry.completed = true;
  saveState(toast);
  toast(`🏆 #1 Seed permanently stole ${stolen.name} from ${entry.stolenFromName}!`);
  renderTabs();
}

async function doPlayoffMatchSteal(stage, mid) {
  if (!currentUser) return;
  const po = state.playoffs;
  if (!po) return;
  const m = (po[stage] || []).find(x => x.id === mid);
  if (!m || !m.winner || m.stealCompleted) return toast("Steal unavailable or already completed.");
  if (currentUser.role !== "admin" && currentUser.id !== m.winner) return toast("Only the match winner can steal.");
  const loserId = m.p1 === m.winner ? m.p2 : m.p1;
  const info = getStealableRosterInfo(loserId, m.protectedMon);
  if (info.needsProtect) return toast("Waiting for the losing player to protect 1 of their tied highest-value Pokémon.");
  const name = (document.getElementById("stSel_" + mid)?.value || "").trim();
  if (!name) return toast("Choose a Pokémon to steal.");
  if (!info.stealableMons.some(r => r.name.toLowerCase() === name.toLowerCase())) {
    return toast(`${name} is protected (highest-value Pokémon) and cannot be stolen.`);
  }
  if (currentUser.role !== "admin") {
    const pass = document.getElementById("stPass_" + mid)?.value || "";
    const activeUser = getUser(currentUser.id) || currentUser;
    const pwRes = await verifyPlayerPassword(activeUser, pass);
    if (!pwRes.ok) return toast(pwRes.error || "Incorrect password.");
  }
  const oppM = getMeta(loserId);
  const winM = getMeta(m.winner);
  const idx = oppM.roster.findIndex(r => r && !r.borrowedFrom && r.name.toLowerCase() === name.toLowerCase());
  if (idx === -1) return toast("Pokémon not found.");
  const [stolen] = oppM.roster.splice(idx, 1);
  winM.roster.push({ ...stolen, permanentStealFrom: getUser(loserId)?.username || "Opponent" });
  m.stolenMon = stolen.name;
  m.stealCompleted = true;
  saveState(toast);
  toast(`🗡️ Permanently stole ${stolen.name}! Added to roster immediately.`);
  renderTabs();
}

async function adminReset() {
  if (!(await requireAdminPassword("reset the draft (keep all registered players)"))) return;
  if (!confirm("Reset Draft Pools, Orders, Rosters, Battle Groups, and Playoffs?\n\nAll registered players will STAY in your player list.")) return;
  state.draftGroups = [
    { id: 1, name: "Draft Pool A", playerIds: [], draftOrder: [], draftStarted: false, snakeDone: false, draftComplete: false, pickIndex: 0, deadline: null },
    { id: 2, name: "Draft Pool B", playerIds: [], draftOrder: [], draftStarted: false, snakeDone: false, draftComplete: false, pickIndex: 0, deadline: null }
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


let _avatarPickerTab = "trainers"; // "trainers" | "pokemon" | "custom"
let _avatarPickerQuery = "";
let _avatarPickerShiny = false;

function _syncTopbarAvatar(u) {
  const el = document.getElementById("navAvatar");
  if (!el || !u) return;
  const id = getTrainerAvatarId(u);
  const info = resolveAvatarInfo(id);
  el.className = `trainer-avatar trainer-sm ${info.kind === "poke" ? "avatar-poke" : (info.kind === "url" ? "avatar-url" : "avatar-trainer")}`;
  el.innerHTML = `<img src="${info.url}" data-fallbacks="${info.fallbacks}" alt="${u.username}" onerror="window._pokeSpriteFallback(this)" />`;
}

function _renderAvatarPickerBody() {
  const body = document.getElementById("avatarModalBody");
  if (!body || !currentUser) return;
  const activeUser = getUser(currentUser.id) || currentUser;
  const curId = getTrainerAvatarId(activeUser);
  const q = (_avatarPickerQuery || "").trim().toLowerCase();

  let contentHtml = "";
  if (_avatarPickerTab === "trainers") {
    const list = TRAINER_AVATARS.filter(t => !q || t.label.toLowerCase().includes(q) || t.id.includes(q));
    contentHtml = `
      <div style="margin-bottom:12px;">
        <input id="avatarSearchInput" type="text" value="${_avatarPickerQuery.replace(/"/g, "&quot;")}" placeholder="Search trainers (e.g. Cynthia, Red, Leon, N, Marnie...)" oninput="filterAvatarPicker(this.value)" />
      </div>
      <div class="avatar-grid">
        ${list.map(t => `
          <button type="button" class="avatar-tile ${t.id === curId ? "active" : ""}" onclick="selectMyAvatar('${t.id}')">
            <img src="https://play.pokemonshowdown.com/sprites/trainers/${t.id}.png" alt="${t.label}" loading="lazy" />
            <span>${t.label}</span>
          </button>
        `).join("") || `<div class="card-sub" style="grid-column:1/-1;text-align:center;padding:20px;">No trainers matched. Try the Custom tab to use any Showdown trainer ID!</div>`}
      </div>`;
  } else if (_avatarPickerTab === "pokemon") {
    const list = POKEMON_POOL.filter(p => !q || p.name.toLowerCase().includes(q)).slice(0, 72);
    const prefix = _avatarPickerShiny ? "poke-shiny:" : "poke:";
    const folder = _avatarPickerShiny ? "ani-shiny" : "ani";
    const fbFolder = _avatarPickerShiny ? "home-shiny" : "home";
    contentHtml = `
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px;">
        <input id="avatarSearchInput" type="text" style="flex:1;min-width:200px;" value="${_avatarPickerQuery.replace(/"/g, "&quot;")}" placeholder="Search any Pokémon (e.g. Charizard, Gengar, Rayquaza, Mega Lucario...)" oninput="filterAvatarPicker(this.value)" />
        <button type="button" class="btn btn-sm ${_avatarPickerShiny ? "btn-warning" : "btn-secondary"}" onclick="toggleAvatarShiny()">${_avatarPickerShiny ? "✨ Shiny ON" : "✨ Shiny OFF"}</button>
      </div>
      <div class="avatar-grid">
        ${list.map(p => {
          const slug = toShowdownSlug(p.name);
          const val = prefix + slug;
          const pUrls = getPokemonSpriteUrls(slug, true, _avatarPickerShiny);
          return `<button type="button" class="avatar-tile ${val === curId ? "active" : ""}" onclick="selectMyAvatar('${val}')">
            <img class="avatar-poke-preview" src="${pUrls[0]}" data-fallbacks="${pUrls.slice(1).join("|")}" alt="${p.name}" loading="lazy" onerror="window._pokeSpriteFallback(this)" />
            <span>${p.name}</span>
          </button>`;
        }).join("")}
      </div>`;
  } else {
    contentHtml = `
      <div style="display:grid;gap:14px;">
        <div style="padding:14px;border-radius:14px;background:rgba(15,23,42,0.8);border:1px solid rgba(56,189,248,0.28);">
          <div style="font-size:0.76rem;font-weight:700;color:var(--cyan);text-transform:uppercase;margin-bottom:6px;">Option A — Any Pokémon Showdown Trainer ID or Any Pokémon Name</div>
          <div class="card-sub" style="margin-bottom:10px;">Examples: <code>cynthia-masters</code>, <code>ash</code>, <code>red-gen1</code>, <code>poke:rayquaza-mega</code>, <code>poke-shiny:umbreon</code></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <input id="customSpriteVal" type="text" style="flex:1;min-width:220px;" placeholder="Enter Showdown trainer ID, poke:name, or https://image-url..." />
            <button type="button" class="btn btn-primary" onclick="applyCustomAvatar()">Equip Sprite</button>
          </div>
        </div>
        <div style="padding:14px;border-radius:14px;background:rgba(15,23,42,0.8);border:1px solid rgba(168,85,247,0.3);">
          <div style="font-size:0.76rem;font-weight:700;color:#d8b4fe;text-transform:uppercase;margin-bottom:6px;">Option B — Any Direct Image URL (PNG / GIF / WebP)</div>
          <div class="card-sub">Paste any <code>https://...</code> image or GIF link in the box above and click <strong>Equip Sprite</strong> to use it as your custom account avatar!</div>
        </div>
      </div>`;
  }

  body.innerHTML = `
    <div style="display:flex;align-items:center;gap:16px;padding:14px 18px;border-radius:16px;background:linear-gradient(135deg,rgba(14,165,233,0.14),rgba(15,23,42,0.92));border:1px solid rgba(56,189,248,0.35);margin-bottom:16px;">
      ${trainerAvatarImg(activeUser, "trainer-xl")}
      <div>
        <div style="font-size:0.72rem;color:var(--cyan);text-transform:uppercase;font-weight:800;letter-spacing:0.08em;">Equipped Account Sprite</div>
        <div style="font-size:1.25rem;font-weight:800;">${activeUser.username}</div>
        <div class="card-sub">Use any Trainer, any 3D Animated Pokémon (Normal or Shiny), or any custom image URL!</div>
      </div>
    </div>
    <div class="avatar-tabs">
      <button type="button" class="btn btn-sm ${_avatarPickerTab === "trainers" ? "btn-primary" : "btn-secondary"}" onclick="setAvatarPickerTab('trainers')">🎭 Trainers (48)</button>
      <button type="button" class="btn btn-sm ${_avatarPickerTab === "pokemon" ? "btn-primary" : "btn-secondary"}" onclick="setAvatarPickerTab('pokemon')">⚡ Any Pokémon (3D)</button>
      <button type="button" class="btn btn-sm ${_avatarPickerTab === "custom" ? "btn-purple" : "btn-secondary"}" onclick="setAvatarPickerTab('custom')">🌐 Custom URL / ID</button>
    </div>
    ${contentHtml}`;

  const inp = document.getElementById("avatarSearchInput");
  if (inp && _avatarPickerQuery) {
    inp.focus();
    inp.setSelectionRange(inp.value.length, inp.value.length);
  }
}

function openAvatarPickerModal() {
  if (!currentUser) return;
  if (currentUser.role === "admin") {
    toast("Admin uses the Champion Leon sprite!");
    return;
  }
  const modal = document.getElementById("avatarModal");
  if (!modal) return;
  _avatarPickerQuery = "";
  _renderAvatarPickerBody();
  modal.classList.remove("hidden");
}

function setAvatarPickerTab(tab) {
  _avatarPickerTab = tab || "trainers";
  _avatarPickerQuery = "";
  _renderAvatarPickerBody();
}

function filterAvatarPicker(val) {
  _avatarPickerQuery = val || "";
  _renderAvatarPickerBody();
}

function toggleAvatarShiny() {
  _avatarPickerShiny = !_avatarPickerShiny;
  _renderAvatarPickerBody();
}

function applyCustomAvatar() {
  const raw = (document.getElementById("customSpriteVal")?.value || "").trim();
  if (!raw) return toast("Enter a trainer ID, poke:name, or https:// image URL.");
  if (raw.startsWith("http://") || raw.startsWith("https://")) {
    return selectMyAvatar("url:" + raw);
  }
  return selectMyAvatar(raw);
}

function closeAvatarModal() {
  const modal = document.getElementById("avatarModal");
  if (modal) modal.classList.add("hidden");
}

async function selectMyAvatar(avatarId) {
  if (!currentUser || currentUser.role === "admin") return;
  const clean = String(avatarId || "").trim();
  if (!clean) return;
  const u = state.users.find(x => x.id === currentUser.id);
  if (!u) return toast("Account not found.");
  u.avatar = clean;
  currentUser.avatar = clean;
  _syncTopbarAvatar(u);
  closeAvatarModal();
  renderTabs();
  const ok = await saveState(toast);
  if (ok) {
    toast("🎭 Account sprite updated!");
  }
}

function openRosterModal(pid) {
  const u = getUser(pid), m = getMeta(pid);
  document.getElementById("modalTitle").innerHTML = `<span style="display:inline-flex;align-items:center;gap:10px;">${trainerAvatarImg(u, "trainer-md")}<span>${u.username}'s Roster <span style="font-size:0.85rem;color:var(--text-dim);">(${m.roster.length}/${ROSTER_SLOTS} • ${m.pointsSpent}/100 pts)</span></span></span>`;
  document.getElementById("modalBody").innerHTML = `<div class="roster-grid">${Array.from({ length: ROSTER_SLOTS }, (_, i) =>
    m.roster[i]
      ? `<div class="roster-slot ${monTierClass(m.roster[i].points)}"><div class="slot-idx">Slot ${i+1}</div><div class="holo-pedestal">${spriteImg(m.roster[i].name,"sprite-lg")}<span class="pedestal-ring"></span></div><div class="slot-name">${m.roster[i].name}</div><span class="badge b-blue">${m.roster[i].points} pts</span><div style="margin-top:6px;">${renderTypes(m.roster[i].types)}</div></div>`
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
  if (!currentUser || currentUser.role !== "player") return;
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
      if (!g || g.draftComplete || g.snakeDone || g.pickIndex < 0) return { ok: false, error: "Regular snake rounds are finished for this pool." };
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
        g.snakeDone = true;
        g.deadline = null;
        g.pickIndex = -1;
        checkAndClosePoolIfDone(g, prevRound);
      } else {
        const nextTurn = getSnakeTurn(g.draftOrder, nxt);
        announceRoundSummaryIfDone(g, prevRound, nextTurn ? nextTurn.round : null, false);
        g.pickIndex = nxt;
        g.deadline = Date.now() + pickDurationMs(nextTurn.playerId);
        processAutoDraftQueue(g);
        if (!g.draftComplete && !g.snakeDone) sendDiscordTurnPing(g);
      }
      const pendingSkippedCount = getPendingSkippedPlayers(g).length;
      return { ok: true, draftComplete: g.draftComplete, catchUp: !g.draftComplete && !!g.snakeDone, pendingSkippedCount, groupName: g.name };
    }, toast);

    if (txRes.ok) {
      flushDeferredPings();
      if (txRes.result.draftComplete) {
        toast(`Drafted ${mon.name}! ${txRes.result.groupName} is now closed!`);
      } else if (txRes.result.catchUp) {
        toast(`Drafted ${mon.name}! Pool stays open for ${txRes.result.pendingSkippedCount} skipped player(s).`);
      } else {
        toast(`Drafted ${mon.name} (${mon.points} pts)!`);
      }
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
  if (!currentUser || currentUser.role !== "player") return;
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
      if (!g.draftComplete) checkAndClosePoolIfDone(g, curRound);
      return { ok: true, remainingMissed: m.missedPicks, poolClosedNow: !!g.draftComplete };
    }, toast);

    if (txRes.ok) {
      flushDeferredPings();
      toast(`Claimed ${mon.name} (${mon.points} pts) for your missed turn! (${txRes.result.remainingMissed} missed pick(s) left)${txRes.result.poolClosedNow ? " Pool is now closed!" : ""}`);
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
    if (!g.draftComplete) checkAndClosePoolIfDone(g, curRound);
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

async function doSteal(mid, oppId) {
  if (!currentUser || currentUser.role !== "player") return;
  const m = state.matchups.find(x => x.id === mid);
  if (!m || m.winner !== currentUser.id || m.stealCompleted) return toast("Steal unavailable.");
  const info = getStealableRosterInfo(oppId, m.protectedMon);
  if (info.needsProtect) {
    return toast("Waiting for opponent to protect 1 of their tied highest-value Pokémon first.");
  }
  const name = (document.getElementById("stSel_" + mid)?.value || "").trim();
  if (!name) return toast("Choose a Pokémon to steal.");
  if (!info.stealableMons.some(r => r.name.toLowerCase() === name.toLowerCase())) {
    return toast(`${name} is protected (highest-value Pokémon) and cannot be stolen.`);
  }
  const pass = document.getElementById("stPass_" + mid)?.value || "";
  const activeUser = getUser(currentUser.id) || currentUser;
  const pwRes = await verifyPlayerPassword(activeUser, pass);
  if (!pwRes.ok) return toast(pwRes.error || "Incorrect password.");

  m.stealCompleted = true;
  m.stealPending = true;
  m.stealDelivered = false;
  m.stealReturned = false;
  m.stolenMon = name;
  m.stealFrom = oppId;
  m.stealTo = currentUser.id;
  m.deliverWeek = m.week + 1;
  m.returnWeek = m.week + 2;
  saveState(toast);
  toast(`🗡️ Selected ${name} to steal! It will arrive on your roster when Week ${m.deliverWeek} starts and return when Week ${m.returnWeek} starts.`);
  renderTabs();
}

// Expose handlers globally for inline HTML attributes
Object.assign(window, {
  setAuthMode, handleRegister, handleLogin, logout, switchTab,
  rollDraftPools, rollDraftOrders, startDraft, skipTurn,
  rollBattleGroups, generateSeason, startBattleWeek, adminCreateWeek, adminStartWeek, setMatchWinner, reportMyMatch, reportBo3Game, protectHighestMon, setLeaderboardSection, setLeaderboardGroupFilter, setMatchesGroupFilter, setMatchesWeekFilter,
  generatePlayoffs, adminStartPlayoffStage, setPlayoffWinner, reportPlayoffBo3Game, doPlayoffSeed1Steal, doPlayoffMatchSteal, adminReset, adminAddPlayer, adminRemoveUser, adminRenameUser, adminChangePassword, adminSetUserRole, adminConvertUnassignedToSpectators, adminBulkAssignToDraft, adminAddSingleToDraft, adminRemoveFromDraft, adminRemoveFromPlayoff,
  openRosterModal, closeModal, openAvatarPickerModal, closeAvatarModal, selectMyAvatar, setAvatarPickerTab, filterAvatarPicker, toggleAvatarShiny, applyCustomAvatar, previewPick, submitPick, doSteal, renderPoolRows, saveMyDiscordProfile, resetMyPassword,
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
      if (refreshed) { currentUser = refreshed; _syncTopbarAvatar(refreshed); }
    }
    // Passive Firestore snapshots sync UI + arm the atomic 4.5s Turn Ping Watchdog (rescues missed turn pings via Firestore transaction)
    scheduleQueueAutoDraftWatchdog();
    scheduleTurnPingWatchdog();
    if (currentUser) scheduleRenderTabs();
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
let _deferredToastBuffer = null;
function beginDeferredPings() {
  _deferredPingBuffer = [];
  _deferredToastBuffer = [];
}
function queueDeferredToast(msg) {
  if (_deferredToastBuffer !== null) _deferredToastBuffer.push(msg);
  else toast(msg);
}
function flushDeferredPings() {
  const buf = _deferredPingBuffer;
  const tbuf = _deferredToastBuffer;
  _deferredPingBuffer = null;
  _deferredToastBuffer = null;
  if (Array.isArray(tbuf)) tbuf.forEach(m => toast(m));
  if (!Array.isArray(buf)) return;
  // Let the browser paint the updated UI frame before firing Discord webhooks
  setTimeout(() => {
    buf.forEach(item => postDiscordWebhook(item.groupId, item.payload, item.dedupKey, item.onSuccess, item.opts || {}));
  }, 60);
}
function discardDeferredPings() {
  _deferredPingBuffer = null;
  _deferredToastBuffer = null;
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

function sendCatchUpDiscordPing(group, pendingPids) {
  if (!group || !Array.isArray(pendingPids) || !pendingPids.length) return;
  const key = `catchup_${group.id}`;
  const mentions = pendingPids.map(pid => formatDiscordMention(getUser(pid))).join(" ");
  const listText = pendingPids.map(pid => {
    const u = getUser(pid);
    const m = getMeta(pid);
    const owed = m.missedPicks || 0;
    return `• ${formatDiscordMention(u)} — **${owed}** skipped turn${owed > 1 ? "s" : ""} owed`;
  }).join("\n");
  postDiscordWebhook(group.id, {
    content: `⏳ **${group.name} — Catch-Up Phase!**\nRegular rounds ended, waiting for skipped players to claim their Pokémon:\n${mentions}`,
    embeds: [{
      title: `⏳ ${group.name} — Waiting for Skipped Players`,
      description: `The pool stays **open** until all skipped players claim their owed Pokémon via the **Catch-Up Missed Turn Pick** card:\n\n${listText}`,
      color: 0xF59E0B,
      footer: { text: `${group.name} • Pool closes automatically once all skipped picks are done` },
      timestamp: new Date().toISOString()
    }]
  }, key);
}

function checkAndClosePoolIfDone(group, prevRound = null) {
  if (!group || !group.draftStarted || group.draftComplete) return false;
  const minCost = getMinAvailableCost(group.id);
  const allIds = Array.from(new Set([
    ...(Array.isArray(group.playerIds) ? group.playerIds : []),
    ...(Array.isArray(group.draftOrder) ? group.draftOrder : [])
  ]));
  // Clear owed picks for anyone who can no longer draft (10 mons or insufficient budget for any remaining mon)
  allIds.forEach(pid => {
    if (!canPlayerDraftMore(group.id, pid, minCost)) getMeta(pid).missedPicks = 0;
  });

  const pendingSkipped = getPendingSkippedPlayers(group, minCost);
  const nextEligible = (!group.snakeDone && group.pickIndex >= 0) ? findNextEligible(group, group.pickIndex) : -1;

  if (nextEligible === -1) {
    group.snakeDone = true;
    group.deadline = null;
    group.pickIndex = -1;
    if (prevRound) announceRoundSummaryIfDone(group, prevRound, null, true);
    if (pendingSkipped.length > 0) {
      // NEVER close the pool while skipped players still owe picks!
      group.draftComplete = false;
      sendCatchUpDiscordPing(group, pendingSkipped);
      return false;
    }
    group.draftComplete = true;
    sendPoolClosedDiscordPing(group);
    return true;
  }
  return false;
}

function postDiscordWebhook(groupId, payloadOrContent, dedupKey = null, onSuccess = null, opts = {}) {
  if (_deferredPingBuffer !== null) {
    _deferredPingBuffer.push({ groupId, payload: payloadOrContent, dedupKey, onSuccess, opts });
    return Promise.resolve(true);
  }
  const webhookUrl = getPoolWebhookUrl(groupId);
  if (!webhookUrl || !payloadOrContent) return Promise.resolve(false);
  const group = Array.isArray(state.draftGroups) ? state.draftGroups.find(x => x.id === groupId) : null;
  const payload = typeof payloadOrContent === "string"
    ? { content: payloadOrContent, allowed_mentions: { parse: ["users"] } }
    : { allowed_mentions: { parse: ["users"] }, ...payloadOrContent };
  const effectiveKey = dedupKey || `auto_${groupId}_${JSON.stringify(payload).slice(0, 120)}`;
  const isAutoTurnPing = String(effectiveKey).startsWith("turn_") && !String(effectiveKey).startsWith("turn_manual_");
  if (!opts.lockAlreadyClaimed && (_hasSentWebhookKey(group, effectiveKey) || (isAutoTurnPing && group && group.lastPingKey === effectiveKey))) return Promise.resolve(false);
  // Mark in-memory immediately to prevent same-tab double-send
  _sentWebhookKeys.add(effectiveKey);
  if (isAutoTurnPing) _sentPingKeys.add(effectiveKey);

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
    let claimedHere = !!opts.lockAlreadyClaimed;
    try {
      // Atomic Firestore cross-tab lock for automatic turn pings (eliminates Watchdog vs Picker double-ping!)
      if (isAutoTurnPing && !claimedHere) {
        const won = await claimTurnPingLock(groupId, effectiveKey);
        if (!won) {
          // Another tab or the Watchdog already sent this exact turn ping
          _markSentWebhookKey(group, effectiveKey);
          return false;
        }
        claimedHere = true;
        if (group) group.lastPingKey = effectiveKey;
      }
      const ok = await sendWithRetry();
      if (ok) {
        _markSentWebhookKey(group, effectiveKey);
        if (typeof onSuccess === "function") onSuccess();
      } else {
        if (isAutoTurnPing && claimedHere) {
          await releaseTurnPingLock(groupId, effectiveKey);
        }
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

function sendDiscordTurnPing(group, force = false, lockAlreadyClaimed = false) {
  if (!group || !group.draftStarted || group.draftComplete || group.draftPaused || group.snakeDone || group.pickIndex < 0) return;
  const webhookUrl = getPoolWebhookUrl(group.id);
  if (!webhookUrl) return;
  const turn = getSnakeTurn(group.draftOrder, group.pickIndex);
  if (!turn) return;
  const pingKey = force
    ? `turn_manual_${group.id}_${group.pickIndex}_${turn.playerId}_${Date.now()}`
    : `turn_${group.id}_${group.pickIndex}_${turn.playerId}`;
  if (!force && !lockAlreadyClaimed && (group.lastPingKey === pingKey || _sentPingKeys.has(pingKey) || _hasSentWebhookKey(group, pingKey))) return;
  const m = getMeta(turn.playerId);
  if (!force && !lockAlreadyClaimed && m && (Array.isArray(m.roster) ? m.roster.length : 0) < MAX_PICK_MONS && _findBestQueuedMon(group.id, m).mon) {
    return;
  }
  const u = getUser(turn.playerId);
  if (!u) return;
  if (!force && !lockAlreadyClaimed && _deferredPingBuffer === null) _sentPingKeys.add(pingKey);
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
        { name: "Budget Left", value: `${BUDGET - (m.pointsSpent || 0)} / ${BUDGET} pts`, inline: true },
        { name: "Roster", value: `${m.roster.length} / ${MAX_PICK_MONS}`, inline: true }
      ],
      footer: { text: `${group.name} • Round ${turn.round}` },
      timestamp: new Date().toISOString()
    }]
  }, pingKey, () => {
    if (!force && group) group.lastPingKey = pingKey;
  }, { lockAlreadyClaimed });
}


const _turnWatchdogTimers = {};
function scheduleTurnPingWatchdog() {
  if (!Array.isArray(state.draftGroups)) return;
  state.draftGroups.forEach(g => {
    const gid = g.id;
    if (!g.draftStarted || g.draftComplete || g.draftPaused || g.snakeDone || g.pickIndex < 0) {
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
    if (m && (Array.isArray(m.roster) ? m.roster.length : 0) < MAX_PICK_MONS && _findBestQueuedMon(gid, m).mon) {
      return;
    }
    if (_turnWatchdogTimers[gid] && _turnWatchdogTimers[gid].pingKey === pingKey) return;
    if (_turnWatchdogTimers[gid]) clearTimeout(_turnWatchdogTimers[gid].timer);
    // 9s delay gives the active picker's browser plenty of time to finish Pick → Queue → Round → Turn cleanly
    // AND claimTurnPingLock inside postDiscordWebhook guarantees only 1 browser can EVER send this pingKey
    const timer = setTimeout(async () => {
      delete _turnWatchdogTimers[gid];
      const latestG = Array.isArray(state.draftGroups) ? state.draftGroups.find(x => x.id === gid) : null;
      if (!latestG || !latestG.draftStarted || latestG.draftComplete || latestG.draftPaused || latestG.snakeDone || latestG.pickIndex < 0) return;
      const latestTurn = getSnakeTurn(latestG.draftOrder, latestG.pickIndex);
      if (!latestTurn || !latestTurn.playerId) return;
      const latestKey = `turn_${gid}_${latestG.pickIndex}_${latestTurn.playerId}`;
      if (latestKey !== pingKey) return;
      if (latestG.lastPingKey === pingKey || _sentPingKeys.has(pingKey) || _hasSentWebhookKey(latestG, pingKey)) return;
      const wonLock = await claimTurnPingLock(gid, pingKey);
      if (!wonLock) return;
      latestG.lastPingKey = pingKey;
      _sentPingKeys.add(pingKey);
      sendDiscordTurnPing(latestG, false, true);
    }, 14000);
    _turnWatchdogTimers[gid] = { pingKey, timer };
  });
}


const _queueWatchdogTimers = {};
const _queueWatchdogRetries = {};
function scheduleQueueAutoDraftWatchdog(delayOverrideMs = null) {
  if (!Array.isArray(state.draftGroups)) return;
  state.draftGroups.forEach(g => {
    const gid = g.id;
    if (!g.draftStarted || g.draftComplete || g.draftPaused || g.snakeDone || g.pickIndex < 0) {
      if (_queueWatchdogTimers[gid]) {
        clearTimeout(_queueWatchdogTimers[gid].timer);
        delete _queueWatchdogTimers[gid];
      }
      return;
    }
    const turn = getSnakeTurn(g.draftOrder, g.pickIndex);
    if (!turn || !turn.playerId) return;
    const m = getMeta(turn.playerId);
    const hasValidQueued = m && (Array.isArray(m.roster) ? m.roster.length : 0) < MAX_PICK_MONS && !!_findBestQueuedMon(gid, m).mon;
    if (!hasValidQueued) {
      if (_queueWatchdogTimers[gid]) {
        clearTimeout(_queueWatchdogTimers[gid].timer);
        delete _queueWatchdogTimers[gid];
      }
      return;
    }
    const qKey = `q_${gid}_${g.pickIndex}_${turn.playerId}`;
    if (_queueWatchdogRetries[gid]?.qKey !== qKey) {
      _queueWatchdogRetries[gid] = { qKey, tries: 0 };
    }
    if (_queueWatchdogTimers[gid] && _queueWatchdogTimers[gid].qKey === qKey) return;
    if (_queueWatchdogTimers[gid]) clearTimeout(_queueWatchdogTimers[gid].timer);
    const waitMs = delayOverrideMs !== null ? delayOverrideMs : 1200;
    const timer = setTimeout(async () => {
      delete _queueWatchdogTimers[gid];
      let abortedForNoWork = false;
      const txRes = await runLeagueTransaction((st) => {
        beginDeferredPings();
        const latestG = st.draftGroups.find(x => x.id === gid);
        if (!latestG || !latestG.draftStarted || latestG.draftComplete || latestG.draftPaused || latestG.snakeDone || latestG.pickIndex < 0) {
          abortedForNoWork = true;
          return { ok: false };
        }
        const latestTurn = getSnakeTurn(latestG.draftOrder, latestG.pickIndex);
        if (!latestTurn || !latestTurn.playerId || `q_${gid}_${latestG.pickIndex}_${latestTurn.playerId}` !== qKey) {
          abortedForNoWork = true;
          return { ok: false };
        }
        const drafted = processAutoDraftQueue(latestG);
        if (!drafted) {
          abortedForNoWork = true;
          return { ok: false };
        }
        if (!latestG.draftComplete && !latestG.snakeDone) sendDiscordTurnPing(latestG);
        return { ok: true };
      }, (err) => console.warn("Queue watchdog transaction retry:", err));
      if (txRes.ok) {
        delete _queueWatchdogRetries[gid];
        flushDeferredPings();
        renderTabs();
        scheduleQueueAutoDraftWatchdog();
      } else {
        discardDeferredPings();
        if (!abortedForNoWork) {
          const stInfo = _queueWatchdogRetries[gid] || { qKey, tries: 0 };
          if (stInfo.qKey === qKey && stInfo.tries < 6) {
            stInfo.tries++;
            _queueWatchdogRetries[gid] = stInfo;
            scheduleQueueAutoDraftWatchdog(1800 + stInfo.tries * 800);
          }
        }
      }
    }, waitMs);
    _queueWatchdogTimers[gid] = { qKey, timer };
  });
}

function adminPingCurrentTurn(gid) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const g = state.draftGroups.find(x => x.id === gid);
  if (!g || !g.draftStarted || g.draftComplete || g.snakeDone || g.pickIndex < 0) return toast("No active snake turn right now.");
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
      { id: 1, name: "Draft Pool A", playerIds: [], draftOrder: [], draftStarted: false, snakeDone: false, draftComplete: false, pickIndex: 0, deadline: null },
      { id: 2, name: "Draft Pool B", playerIds: [], draftOrder: [], draftStarted: false, snakeDone: false, draftComplete: false, pickIndex: 0, deadline: null }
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
  const cleaned = Array.isArray(m.queue)
    ? m.queue.map(_normMonName).filter(n => n && !taken.has(n.toLowerCase()))
    : [];
  m.queue = cleaned;
  return cleaned;
}

function pruneTakenFromPoolQueues(poolId, monNameLower) {
  const g = state.draftGroups.find(x => x.id === poolId);
  if (!g || !Array.isArray(g.playerIds)) return;
  const target = _normMonName(monNameLower).toLowerCase();
  g.playerIds.forEach(pid => {
    const pm = getMeta(pid);
    if (Array.isArray(pm.queue) && pm.queue.length) {
      pm.queue = pm.queue
        .map(_normMonName)
        .filter(n => n && n.toLowerCase() !== target);
    }
  });
}

async function addToQueue() {
  if (!currentUser || currentUser.role !== "player") return;
  if (!currentUser || currentUser.role === "admin") return;
  const input = document.getElementById("queueInput");
  if (!input) return;
  const rawName = input.value.trim();
  const mon = _resolveMon(rawName);
  if (!mon) return toast("Pokémon not found.");
  const uid = currentUser.id;
  const mLocal = getMeta(uid);
  const gLocal = state.draftGroups.find(x => x.id === mLocal.draftGroupId);
  if (!gLocal) return toast("Wait until assigned to a draft pool.");
  if (getDraftedInPool(gLocal.id).has(mon.name.toLowerCase())) return toast(`${mon.name} is already drafted in your pool.`);
  const qLocal = getEffectiveQueue(uid, gLocal.id);
  if (qLocal.some(n => _normMonName(n).toLowerCase() === mon.name.toLowerCase())) return toast(`${mon.name} is already in your queue.`);
  if (qLocal.length >= MAX_QUEUE_SLOTS) return toast(`Queue is full (max ${MAX_QUEUE_SLOTS} slots).`);
  input.value = "";

  // Check live state via atomic transaction if player is currently on the clock
  const turnLocal = (gLocal.draftStarted && !gLocal.draftComplete && !gLocal.draftPaused && !gLocal.snakeDone && gLocal.pickIndex >= 0)
    ? getSnakeTurn(gLocal.draftOrder, gLocal.pickIndex)
    : null;
  if (turnLocal && turnLocal.playerId === uid) {
    const txRes = await runLeagueTransaction((st) => {
      beginDeferredPings();
      const m = getMeta(uid);
      const g = st.draftGroups.find(x => x.id === m.draftGroupId);
      if (!g) return { ok: false, error: "Draft pool not found." };
      if (getDraftedInPool(g.id).has(mon.name.toLowerCase())) return { ok: false, error: `${mon.name} is already drafted in your pool.` };
      const q = getEffectiveQueue(uid, g.id);
      if (q.length >= MAX_QUEUE_SLOTS) return { ok: false, error: `Queue is full (max ${MAX_QUEUE_SLOTS} slots).` };
      if (!q.some(n => _normMonName(n).toLowerCase() === mon.name.toLowerCase())) q.push(mon.name);
      m.queue = q;
      const drafted = processAutoDraftQueue(g);
      if (drafted && !g.draftComplete && !g.snakeDone) sendDiscordTurnPing(g);
      return { ok: true, drafted, queueLen: m.queue.length };
    }, toast);
    if (txRes.ok) {
      flushDeferredPings();
      if (!txRes.result.drafted) toast(`Added ${mon.name} to queue (#${txRes.result.queueLen}).`);
    } else {
      discardDeferredPings();
    }
    renderTabs();
    scheduleQueueAutoDraftWatchdog();
    return;
  }

  // Atomic queue-only transaction (rapid taps never overwrite each other or other players!)
  qLocal.push(mon.name);
  mLocal.queue = qLocal;
  renderTabs();
  const res = await mutatePlayerQueue(uid, gLocal.id, (curQ, taken) => {
    if (taken.has(mon.name.toLowerCase())) return { error: `${mon.name} is already drafted in your pool.` };
    if (curQ.some(n => _normMonName(n).toLowerCase() === mon.name.toLowerCase())) return { error: `${mon.name} is already in your queue.` };
    if (curQ.length >= MAX_QUEUE_SLOTS) return { error: `Queue is full (max ${MAX_QUEUE_SLOTS} slots).` };
    curQ.push(mon.name);
    return { queue: curQ };
  }, toast);
  if (res.ok) {
    toast(`Added ${mon.name} to queue (#${res.queue.length}).`);
    scheduleQueueAutoDraftWatchdog(400);
  }
  renderTabs();
}

async function moveQueueItem(index, delta) {
  if (!currentUser || currentUser.role === "admin") return;
  const uid = currentUser.id;
  const m = getMeta(uid);
  const g = state.draftGroups.find(x => x.id === m.draftGroupId);
  if (!g) return;
  const q = getEffectiveQueue(uid, g.id);
  const targetName = q[index];
  if (!targetName) return;
  const newIdx = index + delta;
  if (newIdx < 0 || newIdx >= q.length) return;
  const tmp = q[index];
  q[index] = q[newIdx];
  q[newIdx] = tmp;
  m.queue = q;
  renderTabs();
  await mutatePlayerQueue(uid, g.id, (curQ) => {
    const i = curQ.findIndex(n => _normMonName(n).toLowerCase() === _normMonName(targetName).toLowerCase());
    if (i === -1) return { queue: curQ };
    const ni = i + delta;
    if (ni < 0 || ni >= curQ.length) return { queue: curQ };
    const t = curQ[i];
    curQ[i] = curQ[ni];
    curQ[ni] = t;
    return { queue: curQ };
  }, toast);
  renderTabs();
}

async function removeFromQueue(index) {
  if (!currentUser || currentUser.role === "admin") return;
  const uid = currentUser.id;
  const m = getMeta(uid);
  const g = state.draftGroups.find(x => x.id === m.draftGroupId);
  if (!g) return;
  const q = getEffectiveQueue(uid, g.id);
  const targetName = q[index];
  if (!targetName) return;
  const removed = q.splice(index, 1)[0];
  m.queue = q;
  renderTabs();
  const res = await mutatePlayerQueue(uid, g.id, (curQ) => {
    return { queue: curQ.filter(n => _normMonName(n).toLowerCase() !== _normMonName(targetName).toLowerCase()) };
  }, toast);
  if (res.ok && removed) toast(`Removed ${removed} from queue.`);
  renderTabs();
}

function pickTopFromQueue() {
  if (!currentUser || currentUser.role === "admin") return;
  const m = getMeta(currentUser.id);
  const g = state.draftGroups.find(x => x.id === m.draftGroupId);
  if (!g) return;
  const turn = g.draftStarted && !g.draftComplete && !g.snakeDone && g.pickIndex >= 0 ? getSnakeTurn(g.draftOrder, g.pickIndex) : null;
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
  if (!g || g.draftPaused || g.snakeDone || g.pickIndex < 0) return false;
  let safety = 0;
  let draftedAny = false;
  while (g && g.draftStarted && !g.draftComplete && !g.draftPaused && !g.snakeDone && g.pickIndex >= 0 && safety < 50) {
    safety++;
    const turn = getSnakeTurn(g.draftOrder, g.pickIndex);
    if (!turn || !turn.playerId) break;
    const pid = turn.playerId;
    const m = getMeta(pid);
    if (!m || !Array.isArray(m.queue) || m.queue.length === 0) break;
    if (!Array.isArray(m.roster)) m.roster = [];
    if (m.roster.length >= MAX_PICK_MONS) break;
    const taken = getDraftedInPool(g.id);
    // Prune already-taken mons from this player's queue without clearing the rest
    m.queue = m.queue
      .map(_normMonName)
      .filter(n => n && !taken.has(n.toLowerCase()));
    if (m.queue.length === 0) break;
    // Find the first queued Pokémon that fits the remaining budget
    const { idx: chosenIdx, mon: chosenMon } = _findBestQueuedMon(g.id, m);
    if (!chosenMon || chosenIdx === -1) break;
    // Draft the chosen mon and remove only that mon from the pool's queues (remaining stay!)
    m.roster.push({ ...chosenMon });
    m.pointsSpent = (Number(m.pointsSpent) || 0) + chosenMon.points;
    m.tookCurrentTurnPick = false;
    if (!canPlayerDraftMore(g.id, pid)) m.missedPicks = 0;
    m.queue.splice(chosenIdx, 1);
    pruneTakenFromPoolQueues(g.id, chosenMon.name.toLowerCase());
    draftedAny = true;
    const u = getUser(pid);
    recordRoundPick(g, turn.round, pid, chosenMon.name, false);
    sendQueuePickDiscordPing(g, u, chosenMon.name, turn.round, g.pickIndex, false);
    queueDeferredToast(`Auto-drafted ${chosenMon.name} (${chosenMon.points} pts) for ${u ? u.username : "Player"} from queue!`);
    const nxt = findNextEligible(g, g.pickIndex + 1);
    if (nxt === -1) {
      g.snakeDone = true;
      g.deadline = null;
      g.pickIndex = -1;
      checkAndClosePoolIfDone(g, turn.round);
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

let _claimingMissedFromQueue = false;
async function claimMissedPickFromQueue() {
  if (_claimingMissedFromQueue) return;
  _claimingMissedFromQueue = true;
  try {
    if (!currentUser || currentUser.role === "admin") return;
    const pass = document.getElementById("missedPickPass")?.value || "";
    if (currentUser.password && pass !== currentUser.password) return toast("Incorrect password.");
    const uid = currentUser.id;
    const txRes = await runLeagueTransaction((st) => {
      beginDeferredPings();
      const m = getMeta(uid);
      if ((m.missedPicks || 0) <= 0) return { ok: false, error: "You have no missed turns to claim." };
      const g = st.draftGroups.find(x => x.id === m.draftGroupId);
      if (!g || !g.draftStarted) return { ok: false, error: "Draft has not started yet." };
      if (g.draftPaused) return { ok: false, error: "Draft timer is stopped. Picking is disabled." };
      if (!Array.isArray(m.roster)) m.roster = [];
      if (m.roster.length >= MAX_PICK_MONS) return { ok: false, error: "Max 10 drafted Pokémon reached." };
      const { idx: chosenIdx, mon: chosenMon } = _findBestQueuedMon(g.id, m);
      if (!chosenMon || chosenIdx === -1) return { ok: false, error: "No affordable available Pokémon in your queue." };

      const curTurn = (!g.snakeDone && g.pickIndex >= 0) ? getSnakeTurn(g.draftOrder, g.pickIndex) : null;
      const curRound = curTurn ? curTurn.round : Math.max(1, m.roster.length + 1);
      const activeUser = getUser(uid) || currentUser;
      m.roster.push({ ...chosenMon });
      m.pointsSpent = (Number(m.pointsSpent) || 0) + chosenMon.points;
      m.missedPicks = Math.max(0, (m.missedPicks || 0) - 1);
      if (!canPlayerDraftMore(g.id, uid)) m.missedPicks = 0;
      m.queue.splice(chosenIdx, 1);
      pruneTakenFromPoolQueues(g.id, chosenMon.name.toLowerCase());
      recordRoundPick(g, curRound, uid, chosenMon.name, true);
      sendQueuePickDiscordPing(g, activeUser, chosenMon.name, curRound, `missed_${m.roster.length}`, true);
      if (!g.draftComplete) checkAndClosePoolIfDone(g, curRound);
      return { ok: true, monName: chosenMon.name, pts: chosenMon.points, remMissed: m.missedPicks, closedNow: !!g.draftComplete };
    }, toast);
    if (txRes.ok) {
      flushDeferredPings();
      toast(`Claimed ${txRes.result.monName} (${txRes.result.pts} pts) from queue! (${txRes.result.remMissed} skipped left)${txRes.result.closedNow ? " Pool is now closed!" : ""}`);
    } else {
      discardDeferredPings();
    }
    renderTabs();
  } finally {
    _claimingMissedFromQueue = false;
  }
}

async function adminAutoPickMissedFromQueue(uid) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const txRes = await runLeagueTransaction((st) => {
    beginDeferredPings();
    const u = getUser(uid);
    if (!u) return { ok: false, error: "Player not found." };
    const m = getMeta(uid);
    if ((m.missedPicks || 0) <= 0) return { ok: false, error: `${u.username} has no skipped turns owed.` };
    const g = st.draftGroups.find(x => x.id === m.draftGroupId);
    if (!g) return { ok: false, error: "Draft pool not found." };
    if (!Array.isArray(m.roster)) m.roster = [];
    if (m.roster.length >= MAX_PICK_MONS) return { ok: false, error: `${u.username} already has 10 Pokémon.` };
    const { idx: chosenIdx, mon: chosenMon } = _findBestQueuedMon(g.id, m);
    if (!chosenMon || chosenIdx === -1) return { ok: false, error: `No affordable available Pokémon in ${u.username}'s queue.` };

    const curTurn = (!g.snakeDone && g.pickIndex >= 0) ? getSnakeTurn(g.draftOrder, g.pickIndex) : null;
    const curRound = curTurn ? curTurn.round : Math.max(1, m.roster.length + 1);
    m.roster.push({ ...chosenMon });
    m.pointsSpent = (Number(m.pointsSpent) || 0) + chosenMon.points;
    m.missedPicks = Math.max(0, (m.missedPicks || 0) - 1);
    if (!canPlayerDraftMore(g.id, uid)) m.missedPicks = 0;
    m.queue.splice(chosenIdx, 1);
    pruneTakenFromPoolQueues(g.id, chosenMon.name.toLowerCase());
    recordRoundPick(g, curRound, uid, chosenMon.name, true);
    sendQueuePickDiscordPing(g, u, chosenMon.name, curRound, `admin_missed_${m.roster.length}`, true);
    if (!g.draftComplete) checkAndClosePoolIfDone(g, curRound);
    return { ok: true, username: u.username, monName: chosenMon.name, closedNow: !!g.draftComplete };
  }, toast);
  if (txRes.ok) {
    flushDeferredPings();
    toast(`Assigned ${txRes.result.monName} from ${txRes.result.username}'s queue!${txRes.result.closedNow ? " Pool is now closed!" : ""}`);
  } else {
    discardDeferredPings();
  }
  renderTabs();
}

async function adminClearSkippedPlayer(uid) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  if (!(await requireAdminPassword("clear this player's skipped turn(s)"))) return;
  const u = getUser(uid);
  if (!u) return toast("Player not found.");
  if (!confirm(`Clear all remaining skipped turns for "${u.username}" without adding a Pokémon?`)) return;
  const txRes = await runLeagueTransaction((st) => {
    beginDeferredPings();
    const m = getMeta(uid);
    const g = st.draftGroups.find(x => x.id === m.draftGroupId);
    m.missedPicks = 0;
    let closedNow = false;
    if (g && !g.draftComplete) closedNow = checkAndClosePoolIfDone(g, null);
    return { ok: true, username: u.username, closedNow, poolName: g ? g.name : "" };
  }, toast);
  if (txRes.ok) {
    flushDeferredPings();
    toast(`Cleared skipped turns for ${txRes.result.username}.${txRes.result.closedNow ? ` ${txRes.result.poolName} is now closed!` : ""}`);
  } else {
    discardDeferredPings();
  }
  renderTabs();
}

async function adminReopenPoolForCatchUp(gid) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  if (!(await requireAdminPassword("reopen this pool for skipped players"))) return;
  const txRes = await runLeagueTransaction((st) => {
    const g = st.draftGroups.find(x => x.id === gid);
    if (!g || !g.draftStarted) return { ok: false, error: "Draft pool has not started." };
    const pending = getPendingSkippedPlayers(g);
    if (!pending.length) return { ok: false, error: "No skipped players with remaining picks in this pool." };
    g.draftComplete = false;
    g.snakeDone = true;
    g.pickIndex = -1;
    g.deadline = null;
    return { ok: true, poolName: g.name, count: pending.length };
  }, toast);
  if (txRes.ok) toast(`Reopened ${txRes.result.poolName} in Catch-Up mode (${txRes.result.count} skipped player(s) pending).`);
  renderTabs();
}

async function togglePauseDraft(gid) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const txRes = await runLeagueTransaction((st) => {
    beginDeferredPings();
    const g = st.draftGroups.find(x => x.id === gid);
    if (!g || !g.draftStarted || g.draftComplete) return { ok: false, error: "Draft is not active." };
    if (g.draftPaused) {
      g.draftPaused = false;
      g.pausedRemainingMs = null;
      if (g.snakeDone || g.pickIndex < 0) {
        g.deadline = null;
        checkAndClosePoolIfDone(g, null);
        return { ok: true, resumed: true, catchUp: !g.draftComplete, draftComplete: g.draftComplete, groupName: g.name, freshMs: 0 };
      }
      const turn = getSnakeTurn(g.draftOrder, g.pickIndex);
      const freshMs = turn ? pickDurationMs(turn.playerId) : LATER_PICK_MS;
      g.deadline = Date.now() + freshMs;
      if (!checkAndClosePoolIfDone(g, turn ? turn.round : null)) {
        processAutoDraftQueue(g);
        if (!g.draftComplete && !g.snakeDone) sendDiscordTurnPing(g);
      }
      return { ok: true, resumed: true, catchUp: !g.draftComplete && !!g.snakeDone, draftComplete: g.draftComplete, groupName: g.name, freshMs };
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
      toast(r.draftComplete ? `${r.groupName} is now closed — all players done!` : (r.catchUp ? `${r.groupName} resumed in Catch-Up mode for skipped players.` : `${r.groupName} timer restarted! (${fmtTime(r.freshMs)} for current turn in snake order)`));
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

// ==========================================
// TRADES SYSTEM (Bench Free-Agent + Player-to-Player + Admin Access)
// ==========================================
function _poolTakenExcluding(poolId, excludeUid = null, excludeMonLower = null) {
  const g = state.draftGroups.find(x => x.id === poolId);
  const s = new Set();
  if (!g) return s;
  g.playerIds.forEach(pid => {
    const roster = getMeta(pid).roster || [];
    roster.forEach(r => {
      const rl = r.name.toLowerCase();
      if (excludeUid && pid === excludeUid && excludeMonLower && rl === excludeMonLower) return;
      s.add(rl);
    });
  });
  return s;
}


function _markRecentlyDropped(g, mon, uid, username) {
  if (!g || !mon) return;
  if (!Array.isArray(g.recentlyDropped)) g.recentlyDropped = [];
  const lower = mon.name.toLowerCase();
  g.recentlyDropped = g.recentlyDropped.filter(d => String(d.name || "").toLowerCase() !== lower);
  g.recentlyDropped.unshift({
    name: mon.name,
    points: mon.points,
    byId: uid,
    byName: username || "Player",
    ts: Date.now()
  });
  if (g.recentlyDropped.length > 40) g.recentlyDropped.length = 40;
}

function _clearRecentlyDropped(g, monNameLower) {
  if (!g || !Array.isArray(g.recentlyDropped)) return;
  g.recentlyDropped = g.recentlyDropped.filter(d => String(d.name || "").toLowerCase() !== monNameLower);
}

function _findPoolMonOwner(g, monNameLower) {
  if (!g || !Array.isArray(g.playerIds)) return null;
  for (const pid of g.playerIds) {
    const pm = getMeta(pid);
    if (Array.isArray(pm.roster) && pm.roster.some(r => r.name.toLowerCase() === monNameLower)) {
      const u = getUser(pid);
      return u ? u.username : "Another player";
    }
  }
  return null;
}

function previewDropFreeAgent() {
  if (!currentUser || currentUser.role === "admin") return;
  const outName = (document.getElementById("faDropSel")?.value || "").trim();
  const box = document.getElementById("faDropPreview");
  const btn = document.getElementById("faDropBtn");
  if (!box) return;
  const outMon = POKEMON_MAP[outName.toLowerCase()];
  if (!outMon) {
    box.innerHTML = "";
    if (btn) btn.disabled = true;
    return;
  }
  const m = getMeta(currentUser.id);
  const oldSpent = m.pointsSpent || 0;
  const newSpent = Math.max(0, oldSpent - outMon.points);
  const newLeft = BUDGET - newSpent;
  const rosterCount = (m.roster || []).length;
  const canDrop = rosterCount > 1;
  box.innerHTML = `
    <div style="margin-top:12px;padding:12px;border-radius:10px;background:rgba(15,23,42,0.85);border:1px solid ${canDrop ? "rgba(245,158,11,0.45)" : "rgba(244,63,94,0.45)"};">
      <div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-bottom:6px;">
        ${spriteImg(outMon.name, "sprite-sm")}
        <div><div style="font-weight:700;">${outMon.name}</div><span class="badge b-amber">+${outMon.points}p freed</span></div>
      </div>
      <div style="font-size:0.82rem;text-align:center;">
        ${canDrop
          ? `Frees <strong>+${outMon.points} pt${outMon.points > 1 ? "s" : ""}</strong> → new budget left: <strong>${newLeft} / ${BUDGET} pts</strong><br><span style="color:var(--text-dim);">Roster: ${rosterCount} → ${rosterCount - 1}/${MAX_PICK_MONS} • Opens 1 slot. Dropped mon enters the pool immediately!</span>`
          : `<span style="color:#fda4af;">You must keep at least 1 Pokémon on your roster.</span>`}
      </div>
    </div>`;
  if (btn) btn.disabled = !canDrop;
}

let _droppingFA = false;
async function submitDropFreeAgent() {
  if (!currentUser || currentUser.role !== "player") return;
  if (_droppingFA) return;
  _droppingFA = true;
  try {
    if (!currentUser || currentUser.role === "admin") return;
    const outName = (document.getElementById("faDropSel")?.value || "").trim();
    const pass = document.getElementById("faDropPass")?.value || "";
    if (!outName) return toast("Select a Pokémon to drop.");
    const outMon = POKEMON_MAP[outName.toLowerCase()];
    if (!outMon) return toast("Invalid Pokémon selection.");

    const localM = getMeta(currentUser.id);
    if ((localM.roster || []).length <= 1) return toast("You must keep at least 1 Pokémon on your roster.");

    const activeUser = getUser(currentUser.id) || currentUser;
    const pwRes = await verifyPlayerPassword(activeUser, pass);
    if (!pwRes.ok) return toast(pwRes.error || "Incorrect password.");

    const uid = currentUser.id;
    const txRes = await runLeagueTransaction((st) => {
      beginDeferredPings();
      const elig = getPlayerTradeEligibility(uid);
      if (elig.tradesFinished) return { ok: false, error: "You have finished trading and can't enter the Trade page again." };
      if (!elig.canTrade) return { ok: false, error: "You do not have trade access yet." };
      const g = elig.g;
      if (!g) return { ok: false, error: "You are not assigned to a draft pool." };
      const m = getMeta(uid);
      if ((m.roster || []).length <= 1) return { ok: false, error: "You must keep at least 1 Pokémon on your roster." };
      const outIdx = m.roster.findIndex(r => r.name.toLowerCase() === outMon.name.toLowerCase());
      if (outIdx === -1) return { ok: false, error: `${outMon.name} is no longer on your roster.` };

      const oldSpent = m.pointsSpent || 0;
      const newSpent = Math.max(0, oldSpent - outMon.points);
      m.roster.splice(outIdx, 1);
      m.pointsSpent = newSpent;
      m.benchTradesUsed = (m.benchTradesUsed || 0) + 1;
      m.openBenchSlots = (m.openBenchSlots || 0) + 1;
      _markRecentlyDropped(g, outMon, uid, activeUser.username);

      if (Array.isArray(st.tradeRequests)) {
        st.tradeRequests.forEach(req => {
          if (req.status !== "pending") return;
          if ((req.fromId === uid && req.giveMon.toLowerCase() === outMon.name.toLowerCase()) ||
              (req.toId === uid && req.wantMon.toLowerCase() === outMon.name.toLowerCase())) {
            req.status = "cancelled";
            req.resolvedAt = Date.now();
            req.note = "Pokémon dropped into free-agent pool";
          }
        });
      }

      if (!Array.isArray(st.tradeHistory)) st.tradeHistory = [];
      st.tradeHistory.unshift({
        id: `td_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: "drop",
        ts: Date.now(),
        poolId: g.id,
        poolName: g.name,
        playerId: uid,
        playerName: activeUser.username,
        outMon: outMon.name,
        outPts: outMon.points,
        oldSpent,
        newSpent
      });
      if (st.tradeHistory.length > 200) st.tradeHistory.length = 200;

      const u = getUser(uid) || activeUser;
      const mention = formatDiscordMention(u);
      const key = `fa_drop_${g.id}_${uid}_${m.benchTradesUsed}_${outMon.name.toLowerCase()}`;
      postDiscordWebhook(g.id, {
        content: `📤 ${mention} dropped **${outMon.name}** (${outMon.points}p) into the free-agent pool!`,
        embeds: [{
          title: `📤 Released to Free-Agent Pool — ${g.name}`,
          color: 0xF59E0B,
          thumbnail: { url: _monSpriteUrl(outMon.name) },
          fields: [
            { name: "Player", value: mention, inline: true },
            { name: "Released", value: `**${outMon.name}** (${outMon.points}p)`, inline: true },
            { name: "Points Freed", value: `+${outMon.points} pts`, inline: true },
            { name: "Budget Left", value: `${BUDGET - newSpent} / ${BUDGET} pts`, inline: true },
            { name: "Roster", value: `${m.roster.length} / ${MAX_PICK_MONS}`, inline: true },
            { name: "Pool Rule", value: "Available first-come, first-served", inline: true }
          ],
          footer: { text: `${g.name} • Free-Agent Release` },
          timestamp: new Date().toISOString()
        }]
      }, key);

      return { ok: true, newLeft: BUDGET - newSpent, rosterLen: m.roster.length };
    }, toast);

    if (txRes.ok) {
      flushDeferredPings();
      toast(`Dropped ${outMon.name} into the free-agent pool! You now have ${txRes.result.newLeft} pts left (${txRes.result.rosterLen}/${MAX_PICK_MONS} mons).`);
    } else {
      discardDeferredPings();
    }
    renderTabs();
  } finally {
    _droppingFA = false;
  }
}

function previewClaimFreeAgent() {
  if (!currentUser || currentUser.role === "admin") return;
  const inName = (document.getElementById("faClaimSel")?.value || "").trim();
  const box = document.getElementById("faClaimPreview");
  const btn = document.getElementById("faClaimBtn");
  if (!box) return;
  const inMon = POKEMON_MAP[inName.toLowerCase()];
  if (!inMon) {
    box.innerHTML = "";
    if (btn) btn.disabled = true;
    return;
  }
  const m = getMeta(currentUser.id);
  const g = state.draftGroups.find(x => x.id === m.draftGroupId);
  const oldSpent = m.pointsSpent || 0;
  const newSpent = oldSpent + inMon.points;
  const newLeft = BUDGET - newSpent;
  const rosterCount = (m.roster || []).length;
  const alreadyTaken = g ? getDraftedInPool(g.id).has(inMon.name.toLowerCase()) : false;
  const slotOk = rosterCount < MAX_PICK_MONS;
  const budgetOk = newSpent <= BUDGET;
  const valid = !alreadyTaken && slotOk && budgetOk;
  let msg = "";
  if (alreadyTaken) {
    const owner = g ? _findPoolMonOwner(g.id, inMon.name.toLowerCase()) : null;
    msg = `<span style="color:#fda4af;">Already claimed by <strong>${owner || "another player"}</strong>. Choose from the remaining Pokémon.</span>`;
  } else if (!slotOk) {
    msg = `<span style="color:#fda4af;">Roster full (${rosterCount}/${MAX_PICK_MONS}). Drop a Pokémon first.</span>`;
  } else if (!budgetOk) {
    msg = `<span style="color:#fda4af;">Not enough budget! Need <strong>${newSpent - BUDGET} more pt${newSpent - BUDGET > 1 ? "s" : ""}</strong> (you have ${BUDGET - oldSpent} pts left).</span>`;
  } else {
    msg = `<span style="color:#6ee7b7;">Ready to claim! First-come, first-served — locks immediately on submit.</span><br><span style="color:var(--text-dim);">Budget: ${oldSpent} → ${newSpent}/${BUDGET} pts (${newLeft} left) • Roster: ${rosterCount} → ${rosterCount + 1}/${MAX_PICK_MONS}</span>`;
  }
  box.innerHTML = `
    <div style="margin-top:12px;padding:12px;border-radius:10px;background:rgba(15,23,42,0.85);border:1px solid ${valid ? "rgba(16,185,129,0.45)" : "rgba(244,63,94,0.45)"};">
      <div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-bottom:6px;">
        ${spriteImg(inMon.name, "sprite-sm")}
        <div><div style="font-weight:700;">${inMon.name}</div><span class="badge ${valid ? "b-green" : "b-red"}">-${inMon.points}p</span></div>
      </div>
      <div style="font-size:0.82rem;text-align:center;">${msg}</div>
    </div>`;
  if (btn) btn.disabled = !valid;
}

function selectFreeAgentForClaim(monName) {
  const sel = document.getElementById("faClaimSel");
  if (!sel) return toast("Unlock trade access to claim free agents.");
  sel.value = monName;
  previewClaimFreeAgent();
  sel.scrollIntoView({ behavior: "smooth", block: "center" });
  const pw = document.getElementById("faClaimPass");
  if (pw) pw.focus();
}

let _claimingFA = false;
async function submitClaimFreeAgent() {
  if (!currentUser || currentUser.role !== "player") return;
  if (_claimingFA) return;
  _claimingFA = true;
  try {
    if (!currentUser || currentUser.role === "admin") return;
    const inName = (document.getElementById("faClaimSel")?.value || "").trim();
    const pass = document.getElementById("faClaimPass")?.value || "";
    if (!inName) return toast("Select a replacement Pokémon to claim.");
    const inMon = POKEMON_MAP[inName.toLowerCase()];
    if (!inMon) return toast("Invalid Pokémon selection.");

    const preM = getMeta(currentUser.id);
    const preG = state.draftGroups.find(x => x.id === preM.draftGroupId);
    if (!preG) return toast("You are not assigned to a draft pool.");
    if ((preM.roster || []).length >= MAX_PICK_MONS) return toast(`Max ${MAX_PICK_MONS} Pokémon reached. Drop a Pokémon first.`);
    if ((preM.pointsSpent || 0) + inMon.points > BUDGET) return toast(`Not enough budget (${BUDGET - (preM.pointsSpent || 0)} pts left).`);
    if (getDraftedInPool(preG.id).has(inMon.name.toLowerCase())) {
      const owner = _findPoolMonOwner(preG.id, inMon.name.toLowerCase());
      renderTabs();
      return toast(`⚡ Already claimed! ${owner || "Another player"} picked ${inMon.name} first (first-come, first-served). Choose another Pokémon.`);
    }

    const activeUser = getUser(currentUser.id) || currentUser;
    const pwRes = await verifyPlayerPassword(activeUser, pass);
    if (!pwRes.ok) return toast(pwRes.error || "Incorrect password.");

    const uid = currentUser.id;
    const txRes = await runLeagueTransaction((st) => {
      beginDeferredPings();
      const elig = getPlayerTradeEligibility(uid);
      if (elig.tradesFinished) return { ok: false, error: "You have finished trading and can't enter the Trade page again." };
      if (!elig.canTrade) return { ok: false, error: "You do not have trade access yet." };
      const g = elig.g;
      if (!g) return { ok: false, error: "You are not assigned to a draft pool." };
      const m = getMeta(uid);
      if ((m.roster || []).length >= MAX_PICK_MONS) {
        return { ok: false, error: `Max ${MAX_PICK_MONS} Pokémon reached. Drop a Pokémon first.` };
      }
      if (getDraftedInPool(g.id).has(inMon.name.toLowerCase())) {
        const owner = _findPoolMonOwner(g.id, inMon.name.toLowerCase());
        return { ok: false, error: `⚡ Too late! ${owner || "Another player"} claimed ${inMon.name} first (first-come, first-served). Please choose from the remaining available Pokémon.` };
      }
      const oldSpent = m.pointsSpent || 0;
      const newSpent = oldSpent + inMon.points;
      if (newSpent > BUDGET) {
        return { ok: false, error: `Not enough budget (need ${newSpent - BUDGET} more pts).` };
      }

      m.roster.push({ ...inMon });
      m.pointsSpent = newSpent;
      m.benchTradesUsed = (m.benchTradesUsed || 0) + 1;
      if ((m.openBenchSlots || 0) > 0) m.openBenchSlots = Math.max(0, m.openBenchSlots - 1);
      _clearRecentlyDropped(g, inMon.name.toLowerCase());
      pruneTakenFromPoolQueues(g.id, inMon.name.toLowerCase());

      if (!Array.isArray(st.tradeHistory)) st.tradeHistory = [];
      const claimSeq = st.tradeHistory.filter(h => h.type === "claim" && h.poolId === g.id).length + 1;
      st.tradeHistory.unshift({
        id: `tc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: "claim",
        fcfsSeq: claimSeq,
        ts: Date.now(),
        poolId: g.id,
        poolName: g.name,
        playerId: uid,
        playerName: activeUser.username,
        inMon: inMon.name,
        inPts: inMon.points,
        oldSpent,
        newSpent
      });
      if (st.tradeHistory.length > 200) st.tradeHistory.length = 200;

      const u = getUser(uid) || activeUser;
      const mention = formatDiscordMention(u);
      const key = `fa_claim_${g.id}_${uid}_${m.benchTradesUsed}_${inMon.name.toLowerCase()}`;
      postDiscordWebhook(g.id, {
        content: `📥 ${mention} claimed **${inMon.name}** (${inMon.points}p) from the free-agent pool! *(FCFS #${claimSeq})*`,
        embeds: [{
          title: `📥 Free Agent Claimed — ${g.name}`,
          color: 0x10B981,
          thumbnail: { url: _monSpriteUrl(inMon.name) },
          fields: [
            { name: "Player", value: mention, inline: true },
            { name: "Claimed", value: `**${inMon.name}** (${inMon.points}p)`, inline: true },
            { name: "Priority", value: `FCFS #${claimSeq}`, inline: true },
            { name: "Budget Left", value: `${BUDGET - newSpent} / ${BUDGET} pts`, inline: true },
            { name: "Roster", value: `${m.roster.length} / ${MAX_PICK_MONS}`, inline: true }
          ],
          footer: { text: `${g.name} • First-Come, First-Served` },
          timestamp: new Date().toISOString()
        }]
      }, key);

      return { ok: true, newLeft: BUDGET - newSpent, rosterLen: m.roster.length };
    }, toast);

    if (txRes.ok) {
      flushDeferredPings();
      toast(`Claimed ${inMon.name} (${inMon.points} pts)! Budget left: ${txRes.result.newLeft} pts (${txRes.result.rosterLen}/${MAX_PICK_MONS} mons).`);
    } else {
      discardDeferredPings();
    }
    renderTabs();
  } finally {
    _claimingFA = false;
  }
}

function previewBenchTrade() {
  if (!currentUser || currentUser.role === "admin") return;
  const outName = (document.getElementById("benchOutSel")?.value || "").trim();
  const inName = (document.getElementById("benchInSel")?.value || "").trim();
  const box = document.getElementById("benchTradePreview");
  const btn = document.getElementById("benchTradeBtn");
  if (!box) return;
  const outMon = POKEMON_MAP[outName.toLowerCase()];
  const inMon = POKEMON_MAP[inName.toLowerCase()];
  if (!outMon || !inMon) {
    box.innerHTML = "";
    if (btn) btn.disabled = true;
    return;
  }
  const m = getMeta(currentUser.id);
  const oldSpent = m.pointsSpent || 0;
  const oldLeft = BUDGET - oldSpent;
  const newSpent = oldSpent - outMon.points + inMon.points;
  const newLeft = BUDGET - newSpent;
  const diff = outMon.points - inMon.points; // >0 frees pts, <0 uses pts
  const valid = newSpent <= BUDGET && outMon.name.toLowerCase() !== inMon.name.toLowerCase();
  const caseMsg = diff === 0
    ? `<span style="color:#6ee7b7;">Same-point swap — budget stays unchanged (${newLeft} pts left).</span>`
    : diff > 0
      ? `<span style="color:#6ee7b7;">Frees <strong>+${diff} pt${diff > 1 ? "s" : ""}</strong> — new budget left: <strong>${newLeft} pts</strong> (kept for future trades).</span>`
      : newSpent <= BUDGET
        ? `<span style="color:#fcd34d;">Uses <strong>${Math.abs(diff)} pt${Math.abs(diff) > 1 ? "s" : ""}</strong> from your remaining budget — new budget left: <strong>${newLeft} pts</strong>.</span>`
        : `<span style="color:#fda4af;">Over budget! Need <strong>${newSpent - BUDGET} more pt${newSpent - BUDGET > 1 ? "s" : ""}</strong> (max available: ${oldLeft + outMon.points} pts).</span>`;
  box.innerHTML = `
    <div style="margin-top:12px;padding:12px;border-radius:10px;background:rgba(15,23,42,0.85);border:1px solid ${valid ? "rgba(16,185,129,0.4)" : "rgba(244,63,94,0.45)"};">
      <div style="display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap;margin-bottom:8px;">
        <div style="text-align:center;">${spriteImg(outMon.name, "sprite-sm")}<div style="font-size:0.84rem;font-weight:700;">${outMon.name}</div><span class="badge b-red">-${outMon.points}p</span></div>
        <span style="font-size:1.3rem;">⇄</span>
        <div style="text-align:center;">${spriteImg(inMon.name, "sprite-sm")}<div style="font-size:0.84rem;font-weight:700;">${inMon.name}</div><span class="badge b-green">+${inMon.points}p</span></div>
      </div>
      <div style="font-size:0.82rem;text-align:center;">${caseMsg}</div>
      <div style="font-size:0.76rem;color:var(--text-dim);text-align:center;margin-top:4px;">Roster stays ${m.roster.length}/${MAX_PICK_MONS} • Spent: ${oldSpent} → ${newSpent}/${BUDGET} pts</div>
    </div>`;
  if (btn) btn.disabled = !valid;
}

let _submittingBenchTrade = false;
async function submitBenchTrade() {
  if (!currentUser || currentUser.role !== "player") return;
  if (_submittingBenchTrade) return;
  _submittingBenchTrade = true;
  try {
    if (!currentUser || currentUser.role === "admin") return;
    const outName = (document.getElementById("benchOutSel")?.value || "").trim();
    const inName = (document.getElementById("benchInSel")?.value || "").trim();
    const pass = document.getElementById("benchTradePass")?.value || "";
    if (!outName || !inName) return toast("Select both Pokémon to swap.");
    const outMon = POKEMON_MAP[outName.toLowerCase()];
    const inMon = POKEMON_MAP[inName.toLowerCase()];
    if (!outMon || !inMon) return toast("Invalid Pokémon selection.");
    if (outMon.name.toLowerCase() === inMon.name.toLowerCase()) return toast("Choose a different Pokémon.");

    const activeUser = getUser(currentUser.id) || currentUser;
    const pwRes = await verifyPlayerPassword(activeUser, pass);
    if (!pwRes.ok) return toast(pwRes.error || "Incorrect password.");

    const uid = currentUser.id;
    const txRes = await runLeagueTransaction((st) => {
      beginDeferredPings();
      const elig = getPlayerTradeEligibility(uid);
      if (elig.tradesFinished) return { ok: false, error: "You have finished trading and can't enter the Trade page again." };
      if (!elig.canTrade) return { ok: false, error: "You do not have trade access yet. Check the 3 rules or wait for Admin." };
      const g = elig.g;
      if (!g) return { ok: false, error: "You are not assigned to a draft pool." };
      const m = getMeta(uid);
      const outIdx = m.roster.findIndex(r => r.name.toLowerCase() === outMon.name.toLowerCase());
      if (outIdx === -1) return { ok: false, error: `${outMon.name} is no longer on your roster.` };
      const taken = _poolTakenExcluding(g.id, uid, outMon.name.toLowerCase());
      if (taken.has(inMon.name.toLowerCase())) return { ok: false, error: `${inMon.name} is already owned in ${g.name}.` };
      const oldSpent = m.pointsSpent || 0;
      const newSpent = oldSpent - outMon.points + inMon.points;
      if (newSpent > BUDGET) return { ok: false, error: `Not enough budget (need ${newSpent - BUDGET} more pts).` };
      if (newSpent < 0) return { ok: false, error: "Invalid budget calculation." };

      m.roster.splice(outIdx, 1, { ...inMon });
      m.pointsSpent = newSpent;
      m.benchTradesUsed = (m.benchTradesUsed || 0) + 1;
      _markRecentlyDropped(g, outMon, uid, activeUser.username);
      _clearRecentlyDropped(g, inMon.name.toLowerCase());
      pruneTakenFromPoolQueues(g.id, inMon.name.toLowerCase());

      // Auto-cancel pending player trade requests that reference the dropped mon
      if (Array.isArray(st.tradeRequests)) {
        st.tradeRequests.forEach(req => {
          if (req.status !== "pending") return;
          if ((req.fromId === uid && req.giveMon.toLowerCase() === outMon.name.toLowerCase()) ||
              (req.toId === uid && req.wantMon.toLowerCase() === outMon.name.toLowerCase())) {
            req.status = "cancelled";
            req.resolvedAt = Date.now();
            req.note = "Pokémon swapped in bench trade";
          }
        });
      }

      if (!Array.isArray(st.tradeHistory)) st.tradeHistory = [];
      st.tradeHistory.unshift({
        id: `tb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: "bench",
        ts: Date.now(),
        poolId: g.id,
        poolName: g.name,
        playerId: uid,
        playerName: activeUser.username,
        outMon: outMon.name,
        outPts: outMon.points,
        inMon: inMon.name,
        inPts: inMon.points,
        oldSpent,
        newSpent
      });
      if (st.tradeHistory.length > 200) st.tradeHistory.length = 200;

      const u = getUser(uid) || activeUser;
      const mention = formatDiscordMention(u);
      const diff = outMon.points - inMon.points;
      const deltaTxt = diff === 0 ? "Budget unchanged" : (diff > 0 ? `+${diff} pt(s) freed` : `-${Math.abs(diff)} pt(s) used`);
      const key = `bench_trade_${g.id}_${uid}_${m.benchTradesUsed}_${inMon.name.toLowerCase()}`;
      postDiscordWebhook(g.id, {
        content: `🔁 ${mention} bench-traded **${outMon.name}** (${outMon.points}p) → **${inMon.name}** (${inMon.points}p)`,
        embeds: [{
          title: `🔁 Bench Trade — ${g.name}`,
          color: 0x06B6D4,
          thumbnail: { url: _monSpriteUrl(inMon.name) },
          fields: [
            { name: "Player", value: mention, inline: true },
            { name: "Released", value: `${outMon.name} (${outMon.points}p)`, inline: true },
            { name: "Picked Up", value: `**${inMon.name}** (${inMon.points}p)`, inline: true },
            { name: "Budget Change", value: deltaTxt, inline: true },
            { name: "Budget Left", value: `${BUDGET - newSpent} / ${BUDGET} pts`, inline: true },
            { name: "Roster", value: `${m.roster.length} / ${MAX_PICK_MONS}`, inline: true }
          ],
          footer: { text: `${g.name} • Bench Trade #${m.benchTradesUsed}` },
          timestamp: new Date().toISOString()
        }]
      }, key);

      return { ok: true, newLeft: BUDGET - newSpent };
    }, toast);

    if (txRes.ok) {
      flushDeferredPings();
      toast(`Bench trade complete! Swapped ${outMon.name} → ${inMon.name} (${txRes.result.newLeft} pts left).`);
    } else {
      discardDeferredPings();
    }
    renderTabs();
  } finally {
    _submittingBenchTrade = false;
  }
}

function onTradeTargetChange() {
  const targetId = document.getElementById("p2pTargetSel")?.value || "";
  const wantSel = document.getElementById("p2pWantSel");
  if (!wantSel) return;
  if (!targetId) {
    wantSel.innerHTML = `<option value="">— Select player first —</option>`;
    previewPlayerTrade();
    return;
  }
  const myM = getMeta(currentUser.id);
  const tm = getMeta(targetId);
  if (!myM.draftGroupId || !tm.draftGroupId || myM.draftGroupId !== tm.draftGroupId) {
    wantSel.innerHTML = `<option value="">— Same-pool players only —</option>`;
    toast("Cross-pool trades are not allowed. You can only trade within your own draft pool.");
    previewPlayerTrade();
    return;
  }
  const roster = Array.isArray(tm.roster) ? tm.roster : [];
  wantSel.innerHTML = `<option value="">— Choose Pokémon —</option>` + roster.map(r => `<option value="${r.name}">${r.name} (${r.points} pts)</option>`).join("");
  previewPlayerTrade();
}

function previewPlayerTrade() {
  if (!currentUser || currentUser.role === "admin") return;
  const targetId = document.getElementById("p2pTargetSel")?.value || "";
  const giveName = (document.getElementById("p2pGiveSel")?.value || "").trim();
  const wantName = (document.getElementById("p2pWantSel")?.value || "").trim();
  const box = document.getElementById("p2pTradePreview");
  const btn = document.getElementById("p2pTradeBtn");
  if (!box) return;
  const giveMon = POKEMON_MAP[giveName.toLowerCase()];
  const wantMon = POKEMON_MAP[wantName.toLowerCase()];
  const targetUser = targetId ? getUser(targetId) : null;
  if (!targetUser || !giveMon || !wantMon) {
    box.innerHTML = "";
    if (btn) btn.disabled = true;
    return;
  }
  const myM = getMeta(currentUser.id);
  const thM = getMeta(targetId);
  const myOldSpent = myM.pointsSpent || 0;
  const thOldSpent = thM.pointsSpent || 0;
  const myNewSpent = myOldSpent - giveMon.points + wantMon.points;
  const thNewSpent = thOldSpent - wantMon.points + giveMon.points;
  const myDiff = giveMon.points - wantMon.points;
  const thDiff = wantMon.points - giveMon.points;
  const samePool = !!(myM.draftGroupId && thM.draftGroupId && myM.draftGroupId === thM.draftGroupId);
  const valid = samePool && myNewSpent <= BUDGET && thNewSpent <= BUDGET && myNewSpent >= 0 && thNewSpent >= 0;

  let noteHtml = "";
  if (!samePool) noteHtml = `<div style="color:#fda4af;margin-top:6px;">Cross-pool trades are not allowed. You can only trade within your own draft pool.</div>`;
  else if (myNewSpent > BUDGET) noteHtml = `<div style="color:#fda4af;margin-top:6px;">You don't have enough budget (need ${myNewSpent - BUDGET} more pt(s)).</div>`;
  else if (thNewSpent > BUDGET) noteHtml = `<div style="color:#fda4af;margin-top:6px;">${targetUser.username} doesn't have enough budget (needs ${thNewSpent - BUDGET} more pt(s)).</div>`;
  else if (myDiff === 0) noteHtml = `<div style="color:#6ee7b7;margin-top:6px;">Same-point trade — both budgets stay unchanged.</div>`;
  else noteHtml = `<div style="color:#fcd34d;margin-top:6px;">Different-point trade — both players stay within 100 pts!</div>`;

  const fmtD = (d) => d === 0 ? "±0p" : (d > 0 ? `+${d}p freed` : `-${Math.abs(d)}p used`);
  box.innerHTML = `
    <div style="margin-top:12px;padding:12px;border-radius:10px;background:rgba(15,23,42,0.85);border:1px solid ${valid ? "rgba(139,92,246,0.45)" : "rgba(244,63,94,0.45)"};font-size:0.82rem;">
      <div style="display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap;margin-bottom:8px;">
        <div style="text-align:center;">${spriteImg(giveMon.name, "sprite-sm")}<div><strong>${giveMon.name}</strong> (${giveMon.points}p)</div><div style="font-size:0.72rem;color:var(--text-dim);">You → ${targetUser.username}</div></div>
        <span style="font-size:1.3rem;">⇄</span>
        <div style="text-align:center;">${spriteImg(wantMon.name, "sprite-sm")}<div><strong>${wantMon.name}</strong> (${wantMon.points}p)</div><div style="font-size:0.72rem;color:var(--text-dim);">${targetUser.username} → You</div></div>
      </div>
      <div style="display:flex;justify-content:space-around;gap:10px;flex-wrap:wrap;">
        <div>You: ${myOldSpent} → <strong>${myNewSpent}/100</strong> (${fmtD(myDiff)})</div>
        <div>${targetUser.username}: ${thOldSpent} → <strong>${thNewSpent}/100</strong> (${fmtD(thDiff)})</div>
      </div>
      <div style="text-align:center;">${noteHtml}</div>
    </div>`;
  if (btn) btn.disabled = !valid;
}

let _sendingTradeReq = false;
async function submitPlayerTradeRequest() {
  if (!currentUser || currentUser.role !== "player") return;
  if (_sendingTradeReq) return;
  _sendingTradeReq = true;
  try {
    if (!currentUser || currentUser.role === "admin") return;
    const targetId = document.getElementById("p2pTargetSel")?.value || "";
    const giveName = (document.getElementById("p2pGiveSel")?.value || "").trim();
    const wantName = (document.getElementById("p2pWantSel")?.value || "").trim();
    const pass = document.getElementById("p2pTradePass")?.value || "";
    if (!targetId || !giveName || !wantName) return toast("Select player and both Pokémon.");
    if (targetId === currentUser.id) return toast("You cannot trade with yourself.");
    const giveMon = POKEMON_MAP[giveName.toLowerCase()];
    const wantMon = POKEMON_MAP[wantName.toLowerCase()];
    if (!giveMon || !wantMon) return toast("Invalid Pokémon.");

    const activeUser = getUser(currentUser.id) || currentUser;
    const pwRes = await verifyPlayerPassword(activeUser, pass);
    if (!pwRes.ok) return toast(pwRes.error || "Incorrect password.");

    const uid = currentUser.id;
    const txRes = await runLeagueTransaction((st) => {
      beginDeferredPings();
      const myElig = getPlayerTradeEligibility(uid);
      const thElig = getPlayerTradeEligibility(targetId);
      if (myElig.tradesFinished) return { ok: false, error: "You have finished trading and can't enter the Trade page again." };
      if (thElig.tradesFinished) return { ok: false, error: "That player has finished trading." };
      if (!myElig.canTrade) return { ok: false, error: "You do not have trade access yet." };
      if (!thElig.canTrade) return { ok: false, error: "That player does not have trade access yet." };
      if (myElig.playerTradesLeft <= 0) return { ok: false, error: `You used all ${MAX_PLAYER_TRADES} player-to-player trades.` };
      if (thElig.playerTradesLeft <= 0) return { ok: false, error: "That player already used all 3 player-to-player trades." };

      const myM = getMeta(uid);
      const thM = getMeta(targetId);
      const fromUser = getUser(uid) || activeUser;
      const toUser = getUser(targetId);
      if (!toUser) return { ok: false, error: "Target player not found." };
      if (!myM.roster.some(r => r.name.toLowerCase() === giveMon.name.toLowerCase())) return { ok: false, error: `${giveMon.name} is not on your roster.` };
      if (!thM.roster.some(r => r.name.toLowerCase() === wantMon.name.toLowerCase())) return { ok: false, error: `${wantMon.name} is not on ${toUser.username}'s roster.` };

      if (!myM.draftGroupId || !thM.draftGroupId || myM.draftGroupId !== thM.draftGroupId) {
        return { ok: false, error: "Cross-pool trades are not allowed. You can only trade with players in your own draft pool." };
      }

      const myNewSpent = (myM.pointsSpent || 0) - giveMon.points + wantMon.points;
      const thNewSpent = (thM.pointsSpent || 0) - wantMon.points + giveMon.points;
      if (myNewSpent > BUDGET || thNewSpent > BUDGET) return { ok: false, error: "One or both players would exceed the 100-pt budget." };

      if (!Array.isArray(st.tradeRequests)) st.tradeRequests = [];
      const dupPending = st.tradeRequests.some(r =>
        r.status === "pending" && r.fromId === uid && r.toId === targetId &&
        r.giveMon.toLowerCase() === giveMon.name.toLowerCase() && r.wantMon.toLowerCase() === wantMon.name.toLowerCase()
      );
      if (dupPending) return { ok: false, error: "You already sent this exact trade request." };

      const reqId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      st.tradeRequests.unshift({
        id: reqId,
        status: "pending",
        createdAt: Date.now(),
        fromId: uid,
        fromName: fromUser.username,
        fromPoolId: myM.draftGroupId,
        toId: targetId,
        toName: toUser.username,
        toPoolId: thM.draftGroupId,
        giveMon: giveMon.name,
        givePts: giveMon.points,
        wantMon: wantMon.name,
        wantPts: wantMon.points
      });

      const fromMention = formatDiscordMention(fromUser);
      const toMention = formatDiscordMention(toUser);
      const pingPool = myM.draftGroupId;
      const reqPoolObj = st.draftGroups.find(x => x.id === pingPool);
      const reqPoolName = reqPoolObj ? reqPoolObj.name : (pingPool === 1 ? "Draft Pool A" : "Draft Pool B");
      postDiscordWebhook(pingPool, {
        content: `📩 ${toMention} — ${fromMention} sent you a trade request: **${giveMon.name}** (${giveMon.points}p) ⇄ **${wantMon.name}** (${wantMon.points}p)`,
        embeds: [{
          title: "📩 New Player Trade Request",
          color: 0x3B82F6,
          fields: [
            { name: "From", value: `${fromMention} gives **${giveMon.name}** (${giveMon.points}p)`, inline: true },
            { name: "To", value: `${toMention} gives **${wantMon.name}** (${wantMon.points}p)`, inline: true },
            { name: "Action Needed", value: `${toUser.username} must open **Trades** tab & enter password to Accept/Reject.`, inline: false }
          ],
          footer: { text: `${reqPoolName} • Pending Confirmation • No trades deducted until accepted` },
          timestamp: new Date().toISOString()
        }]
      }, `trade_req_${reqId}`);

      return { ok: true, toName: toUser.username };
    }, toast);

    if (txRes.ok) {
      flushDeferredPings();
      toast(`Trade request sent to ${txRes.result.toName}! Waiting for their password confirmation.`);
    } else {
      discardDeferredPings();
    }
    renderTabs();
  } finally {
    _sendingTradeReq = false;
  }
}

let _respondingTrade = false;
async function acceptPlayerTrade(reqId) {
  if (_respondingTrade) return;
  _respondingTrade = true;
  try {
    if (!currentUser || currentUser.role === "admin") return;
    const pass = document.getElementById(`tradeAcceptPass_${reqId}`)?.value || "";
    const activeUser = getUser(currentUser.id) || currentUser;
    const pwRes = await verifyPlayerPassword(activeUser, pass);
    if (!pwRes.ok) return toast(pwRes.error || "Incorrect password.");

    const uid = currentUser.id;
    const txRes = await runLeagueTransaction((st) => {
      beginDeferredPings();
      const req = (st.tradeRequests || []).find(r => r.id === reqId);
      if (!req || req.status !== "pending") return { ok: false, error: "This trade request is no longer pending." };
      if (req.toId !== uid) return { ok: false, error: "Only the receiving player can accept this trade." };

      const fromElig = getPlayerTradeEligibility(req.fromId);
      const toElig = getPlayerTradeEligibility(req.toId);
      if (fromElig.tradesFinished) return { ok: false, error: `${req.fromName} has finished trading.` };
      if (toElig.tradesFinished) return { ok: false, error: "You have finished trading and can't enter the Trade page again." };
      if (!fromElig.canTrade || !toElig.canTrade) return { ok: false, error: "Both players must have trade access." };
      if (fromElig.playerTradesLeft <= 0) return { ok: false, error: `${req.fromName} has no player trades left.` };
      if (toElig.playerTradesLeft <= 0) return { ok: false, error: "You have no player trades left." };

      const fromM = getMeta(req.fromId);
      const toM = getMeta(req.toId);
      const fromUser = getUser(req.fromId);
      const toUser = getUser(req.toId);
      if (!fromUser || !toUser) return { ok: false, error: "Player account not found." };

      const gIdx = fromM.roster.findIndex(r => r.name.toLowerCase() === req.giveMon.toLowerCase());
      const wIdx = toM.roster.findIndex(r => r.name.toLowerCase() === req.wantMon.toLowerCase());
      if (gIdx === -1) return { ok: false, error: `${req.fromName} no longer owns ${req.giveMon}.` };
      if (wIdx === -1) return { ok: false, error: `You no longer own ${req.wantMon}.` };

      const giveObj = { ...fromM.roster[gIdx] };
      const wantObj = { ...toM.roster[wIdx] };

      if (!fromM.draftGroupId || !toM.draftGroupId || fromM.draftGroupId !== toM.draftGroupId) {
        return { ok: false, error: "Cross-pool trades are not allowed. Both players must be in the same draft pool." };
      }

      const fOld = fromM.pointsSpent || 0;
      const tOld = toM.pointsSpent || 0;
      const fNew = fOld - giveObj.points + wantObj.points;
      const tNew = tOld - wantObj.points + giveObj.points;
      if (fNew > BUDGET || tNew > BUDGET || fNew < 0 || tNew < 0) {
        return { ok: false, error: "Trade would exceed the 100-pt draft budget." };
      }

      // Execute atomic swap
      fromM.roster.splice(gIdx, 1, wantObj);
      toM.roster.splice(wIdx, 1, giveObj);
      fromM.pointsSpent = fNew;
      toM.pointsSpent = tNew;
      fromM.playerTradesUsed = (fromM.playerTradesUsed || 0) + 1;
      toM.playerTradesUsed = (toM.playerTradesUsed || 0) + 1;
      const poolObj = st.draftGroups.find(x => x.id === fromM.draftGroupId);
      if (poolObj) {
        _clearRecentlyDropped(poolObj, wantObj.name.toLowerCase());
        _clearRecentlyDropped(poolObj, giveObj.name.toLowerCase());
        pruneTakenFromPoolQueues(fromM.draftGroupId, wantObj.name.toLowerCase());
        pruneTakenFromPoolQueues(fromM.draftGroupId, giveObj.name.toLowerCase());
      }

      req.status = "accepted";
      req.resolvedAt = Date.now();

      // Cancel any other pending requests colliding with the swapped Pokémon
      st.tradeRequests.forEach(other => {
        if (other.id === req.id || other.status !== "pending") return;
        const hitsFrom = (other.fromId === req.fromId && other.giveMon.toLowerCase() === giveObj.name.toLowerCase()) ||
                         (other.toId === req.fromId && other.wantMon.toLowerCase() === giveObj.name.toLowerCase());
        const hitsTo = (other.fromId === req.toId && other.giveMon.toLowerCase() === wantObj.name.toLowerCase()) ||
                       (other.toId === req.toId && other.wantMon.toLowerCase() === wantObj.name.toLowerCase());
        if (hitsFrom || hitsTo) {
          other.status = "cancelled";
          other.resolvedAt = Date.now();
          other.note = "Pokémon already traded";
        }
      });

      if (!Array.isArray(st.tradeHistory)) st.tradeHistory = [];
      st.tradeHistory.unshift({
        id: `tp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: "player",
        ts: Date.now(),
        poolId: fromM.draftGroupId,
        fromId: req.fromId,
        fromName: fromUser.username,
        fromPoolId: fromM.draftGroupId,
        toId: req.toId,
        toName: toUser.username,
        toPoolId: toM.draftGroupId,
        giveMon: giveObj.name,
        givePts: giveObj.points,
        wantMon: wantObj.name,
        wantPts: wantObj.points,
        fromOldSpent: fOld,
        fromNewSpent: fNew,
        toOldSpent: tOld,
        toNewSpent: tNew
      });
      if (st.tradeHistory.length > 200) st.tradeHistory.length = 200;

      const fMention = formatDiscordMention(fromUser);
      const tMention = formatDiscordMention(toUser);
      const fDiff = giveObj.points - wantObj.points;
      const tDiff = wantObj.points - giveObj.points;
      const fmtDelta = (d) => d === 0 ? "±0p" : (d > 0 ? `+${d}p freed` : `-${Math.abs(d)}p used`);
      const embedPayload = {
        content: `🤝 ${fMention} ⇄ ${tMention} — Trade Completed! (**${giveObj.name}** for **${wantObj.name}**)`,
        embeds: [{
          title: "🤝 Player-to-Player Trade Complete",
          color: 0x10B981,
          fields: [
            { name: fromUser.username, value: `Gave **${giveObj.name}** (${giveObj.points}p)\nGot **${wantObj.name}** (${wantObj.points}p)\nBudget: ${BUDGET - fNew}/100 left (${fmtDelta(fDiff)})\nTrades left: ${MAX_PLAYER_TRADES - fromM.playerTradesUsed}/${MAX_PLAYER_TRADES}`, inline: true },
            { name: toUser.username, value: `Gave **${wantObj.name}** (${wantObj.points}p)\nGot **${giveObj.name}** (${giveObj.points}p)\nBudget: ${BUDGET - tNew}/100 left (${fmtDelta(tDiff)})\nTrades left: ${MAX_PLAYER_TRADES - toM.playerTradesUsed}/${MAX_PLAYER_TRADES}`, inline: true }
          ],
          footer: { text: poolObj ? poolObj.name : (fromM.draftGroupId === 1 ? "Draft Pool A" : "Draft Pool B") },
          timestamp: new Date().toISOString()
        }]
      };
      postDiscordWebhook(fromM.draftGroupId, embedPayload, `trade_done_${req.id}_p${fromM.draftGroupId}`);

      return { ok: true, give: giveObj.name, want: wantObj.name, fromName: fromUser.username };
    }, toast);

    if (txRes.ok) {
      flushDeferredPings();
      toast(`Trade accepted! Swapped ${txRes.result.want} ↔ ${txRes.result.give} with ${txRes.result.fromName}.`);
    } else {
      discardDeferredPings();
    }
    renderTabs();
  } finally {
    _respondingTrade = false;
  }
}

async function rejectPlayerTrade(reqId) {
  if (!currentUser || currentUser.role === "admin") return;
  const uid = currentUser.id;
  const txRes = await runLeagueTransaction((st) => {
    const req = (st.tradeRequests || []).find(r => r.id === reqId);
    if (!req || req.status !== "pending") return { ok: false, error: "Request no longer pending." };
    if (req.toId !== uid) return { ok: false, error: "Not authorized." };
    req.status = "rejected";
    req.resolvedAt = Date.now();
    return { ok: true };
  }, toast);
  if (txRes.ok) toast("Trade request rejected. No trades deducted.");
  renderTabs();
}

async function cancelPlayerTrade(reqId) {
  if (!currentUser) return;
  const uid = currentUser.id;
  const isAdmin = currentUser.role === "admin";
  const txRes = await runLeagueTransaction((st) => {
    const req = (st.tradeRequests || []).find(r => r.id === reqId);
    if (!req || req.status !== "pending") return { ok: false, error: "Request no longer pending." };
    if (!isAdmin && req.fromId !== uid) return { ok: false, error: "Not authorized." };
    req.status = "cancelled";
    req.resolvedAt = Date.now();
    return { ok: true };
  }, toast);
  if (txRes.ok) toast("Trade request cancelled.");
  renderTabs();
}

// Admin Trade Access Controls
async function adminTogglePlayerTradeAccess(uid, grant) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const txRes = await runLeagueTransaction(() => {
    const u = getUser(uid);
    if (!u) return { ok: false, error: "Player not found." };
    const m = getMeta(uid);
    if (grant && m.tradesFinished) {
      return { ok: false, error: `${u.username} finished trading. Use Admin Reopen if you intentionally want to unlock them.` };
    }
    m.tradeAccess = !!grant;
    return { ok: true, username: u.username, granted: !!grant };
  }, toast);
  if (txRes.ok) toast(`${txRes.result.granted ? "Granted" : "Revoked"} trade access for ${txRes.result.username}.`);
  renderTabs();
}

async function _adminGrantPlayersBulk(targetIds, requireCompletedOnly, emptyMsg) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const idSet = new Set(Array.isArray(targetIds) ? targetIds : []);
  if (!idSet.size) return toast(emptyMsg || "No eligible players selected.");
  const txRes = await runLeagueTransaction((st) => {
    const cache = {};
    const grantedNames = [];
    (st.users || []).filter(u => u.role === "player" && idSet.has(u.id)).forEach(u => {
      const e = getPlayerTradeEligibility(u.id, cache);
      if (e.tradesFinished || e.adminGranted) return;
      if (requireCompletedOnly && !e.allRulesPassed) return;
      getMeta(u.id).tradeAccess = true;
      grantedNames.push(u.username);
    });
    return { ok: true, count: grantedNames.length, names: grantedNames };
  }, toast);
  if (txRes.ok) {
    clearAdminTradeSelection();
    const { count, names } = txRes.result;
    if (count === 0) {
      toast(emptyMsg || "All matching eligible players already have access.");
    } else if (count <= 4) {
      toast(`Granted trade access to ${names.join(", ")}!`);
    } else {
      toast(`Granted trade access to ${count} player(s)!`);
    }
  }
  renderTabs();
}

async function adminGrantAllEligibleTrades() {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const allPlayerIds = getPlayers().map(u => u.id);
  await _adminGrantPlayersBulk(allPlayerIds, true, "All completed (3/3) players already have access.");
}

async function adminGrantShownCompletedTrades() {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const ids = getAdminTradeShownCompletedIds();
  await _adminGrantPlayersBulk(ids, true, "No completed (3/3) ungranted players in the current filter.");
}

async function adminGrantSelectedTrades() {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const ids = getAdminTradeSelectedIds();
  if (!ids.length) return toast("Select at least one player first.");
  const cache = {};
  const incompleteNames = ids
    .map(id => ({ u: getUser(id), e: getPlayerTradeEligibility(id, cache) }))
    .filter(x => x.u && !x.e.allRulesPassed && !x.e.tradesFinished)
    .map(x => x.u.username);
  if (incompleteNames.length > 0) {
    if (!confirm(`Some selected players haven't completed all 3 rules yet (${incompleteNames.join(", ")}). Grant trade access anyway?`)) {
      return;
    }
  }
  await _adminGrantPlayersBulk(ids, false, "No ungranted selected players to update.");
}

async function adminRevokeAllTradeAccess() {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  if (!confirm("Lock trade access for ALL players? (Players will need access granted again to trade.)")) return;
  const txRes = await runLeagueTransaction((st) => {
    st.tradesAutoAllowEligible = false;
    (st.users || []).filter(u => u.role === "player").forEach(u => {
      getMeta(u.id).tradeAccess = false;
    });
    return { ok: true };
  }, toast);
  if (txRes.ok) toast("Trade access locked for all players.");
  renderTabs();
}

async function adminToggleTradesAutoAllow() {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const txRes = await runLeagueTransaction((st) => {
    st.tradesAutoAllowEligible = !st.tradesAutoAllowEligible;
    return { ok: true, on: st.tradesAutoAllowEligible };
  }, toast);
  if (txRes.ok) toast(`Auto-allow eligible (3/3) players: ${txRes.result.on ? "ON" : "OFF"}.`);
  renderTabs();
}

async function adminResetPlayerTrades(uid) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  const u = getUser(uid);
  if (!u) return;
  if (!confirm(`Reset ${u.username}'s player-to-player trades back to ${MAX_PLAYER_TRADES}/${MAX_PLAYER_TRADES}?`)) return;
  const txRes = await runLeagueTransaction(() => {
    getMeta(uid).playerTradesUsed = 0;
    return { ok: true };
  }, toast);
  if (txRes.ok) toast(`Reset ${u.username}'s player trades to ${MAX_PLAYER_TRADES}/${MAX_PLAYER_TRADES}.`);
  renderTabs();
}


function _uiSetFreeAgentFilter(f) { setFreeAgentFilter(f, currentUser); }
function _uiOnFreeAgentSearch(v) { onFreeAgentSearch(v, currentUser); }


function openFinishTradeModal() {
  if (!currentUser || currentUser.role === "admin") return;
  const elig = getPlayerTradeEligibility(currentUser.id);
  if (elig.tradesFinished) {
    return toast("You have already finished trading and can't enter the Trade page again.");
  }
  const modal = document.getElementById("finishTradeModal");
  const body = document.getElementById("finishTradeModalBody");
  const passEl = document.getElementById("finishTradePass");
  const errEl = document.getElementById("finishTradeErr");
  const btn = document.getElementById("finishTradeConfirmBtn");
  if (!modal || !body) return;

  const pendingCount = (Array.isArray(state.tradeRequests) ? state.tradeRequests : [])
    .filter(r => r.status === "pending" && (r.fromId === currentUser.id || r.toId === currentUser.id)).length;

  const extraWarnings = [];
  if (elig.openBenchSlots > 0) {
    extraWarnings.push(`⚠️ You still have <strong>${elig.openBenchSlots} open slot${elig.openBenchSlots > 1 ? "s" : ""}</strong> from dropped Pokémon. You won't be able to claim replacements after finishing.`);
  }
  if (pendingCount > 0) {
    extraWarnings.push(`⚠️ You have <strong>${pendingCount} pending player trade request${pendingCount > 1 ? "s" : ""}</strong> that will be cancelled automatically.`);
  }

  body.innerHTML = `
    <div style="padding:12px 14px;border-radius:10px;background:rgba(244,63,94,0.12);border:1px solid rgba(244,63,94,0.4);color:#fecdd3;margin-bottom:10px;">
      <strong>Warning:</strong> Once you confirm, you <strong>can't enter the Trade page again</strong>. Your roster (${elig.rosterCount}/${MAX_PICK_MONS} mons • ${elig.pointsSpent}/${BUDGET} pts spent) will be locked from all bench drops, claims, swaps, and player trades.
    </div>
    ${extraWarnings.length ? `<div style="padding:10px 12px;border-radius:10px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.4);color:#fde68a;font-size:0.82rem;display:grid;gap:6px;">${extraWarnings.join("<br>")}</div>` : ""}
  `;
  if (passEl) passEl.value = "";
  if (errEl) errEl.textContent = "";
  if (btn) {
    btn.disabled = false;
    btn.textContent = "Confirm Finish Trade";
  }
  modal.classList.remove("hidden");
  if (passEl) setTimeout(() => passEl.focus(), 50);
}

function closeFinishTradeModal() {
  const modal = document.getElementById("finishTradeModal");
  const passEl = document.getElementById("finishTradePass");
  const errEl = document.getElementById("finishTradeErr");
  if (modal) modal.classList.add("hidden");
  if (passEl) passEl.value = "";
  if (errEl) errEl.textContent = "";
}

let _finishingTrade = false;
async function submitFinishTrade(e) {
  if (e && e.preventDefault) e.preventDefault();
  if (_finishingTrade) return;
  if (!currentUser || currentUser.role === "admin") return;

  const passEl = document.getElementById("finishTradePass");
  const errEl = document.getElementById("finishTradeErr");
  const btn = document.getElementById("finishTradeConfirmBtn");
  const pass = passEl ? passEl.value : "";

  if (!pass) {
    if (errEl) errEl.textContent = "Please enter your password to confirm.";
    if (passEl) passEl.focus();
    return;
  }

  _finishingTrade = true;
  if (errEl) errEl.textContent = "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Verifying...";
  }

  try {
    const activeUser = getUser(currentUser.id) || currentUser;
    const pwRes = await verifyPlayerPassword(activeUser, pass);
    if (!pwRes.ok) {
      if (errEl) errEl.textContent = pwRes.error || "Incorrect password.";
      if (passEl) passEl.focus();
      return;
    }

    if (btn) btn.textContent = "Locking Trades...";
    const uid = currentUser.id;
    const txRes = await runLeagueTransaction((st) => {
      beginDeferredPings();
      const m = getMeta(uid);
      if (m.tradesFinished) {
        return { ok: false, error: "You have already finished trading." };
      }
      const u = getUser(uid) || activeUser;
      const g = Array.isArray(st.draftGroups) ? st.draftGroups.find(x => x.id === m.draftGroupId) : null;

      m.tradesFinished = true;
      m.tradesFinishedAt = Date.now();
      m.tradeAccess = false;

      let cancelledReqs = 0;
      if (Array.isArray(st.tradeRequests)) {
        st.tradeRequests.forEach(req => {
          if (req.status === "pending" && (req.fromId === uid || req.toId === uid)) {
            req.status = "cancelled";
            req.resolvedAt = Date.now();
            req.note = "Player finished trading";
            cancelledReqs++;
          }
        });
      }

      const rosterCount = Array.isArray(m.roster) ? m.roster.length : 0;
      const pointsSpent = m.pointsSpent || 0;
      if (!Array.isArray(st.tradeHistory)) st.tradeHistory = [];
      st.tradeHistory.unshift({
        id: `tf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: "finish",
        ts: Date.now(),
        poolId: g ? g.id : null,
        poolName: g ? g.name : "Unassigned",
        playerId: uid,
        playerName: u.username,
        rosterCount,
        pointsSpent,
        cancelledReqs
      });
      if (st.tradeHistory.length > 200) st.tradeHistory.length = 200;

      if (g) {
        const mention = formatDiscordMention(u);
        const key = `trade_finished_${g.id}_${uid}`;
        postDiscordWebhook(g.id, {
          content: `🔒 ${mention} finished trading! (Roster locked: ${rosterCount}/${MAX_PICK_MONS} mons • ${pointsSpent}/${BUDGET} pts)`,
          embeds: [{
            title: `🔒 Trades Finished — ${g.name}`,
            color: 0xEF4444,
            fields: [
              { name: "Player", value: mention, inline: true },
              { name: "Final Roster", value: `${rosterCount} / ${MAX_PICK_MONS}`, inline: true },
              { name: "Points Spent", value: `${pointsSpent} / ${BUDGET} pts`, inline: true }
            ],
            footer: { text: `${g.name} • Trade Page Permanently Locked` },
            timestamp: new Date().toISOString()
          }]
        }, key);
      }

      return { ok: true, rosterCount, pointsSpent };
    }, toast);

    if (txRes.ok) {
      flushDeferredPings();
      closeFinishTradeModal();
      currentTab = "player_draft";
      toast("Trade finished! You can't enter the Trade page again.");
      renderTabs();
    } else {
      discardDeferredPings();
      if (errEl) errEl.textContent = txRes.error || "Could not finish trading. Please try again.";
    }
  } finally {
    _finishingTrade = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Confirm Finish Trade";
    }
  }
}

async function adminReopenPlayerTrades(uid) {
  if (!currentUser || currentUser.role !== "admin") return toast("Admin only.");
  if (!(await requireAdminPassword("reopen a player's finished trade page"))) return;
  const u = getUser(uid);
  if (!u) return toast("Player not found.");
  if (!confirm(`Reopen the Trade page for "${u.username}"? (They previously clicked Finish Trade.)`)) return;
  const txRes = await runLeagueTransaction(() => {
    const m = getMeta(uid);
    m.tradesFinished = false;
    m.tradesFinishedAt = null;
    return { ok: true, username: u.username };
  }, toast);
  if (txRes.ok) toast(`Reopened Trade page for ${txRes.result.username}. (Grant access if needed.)`);
  renderTabs();
}

Object.assign(window, {
  openFinishTradeModal, closeFinishTradeModal, submitFinishTrade, adminReopenPlayerTrades,
  previewDropFreeAgent, submitDropFreeAgent, previewClaimFreeAgent, submitClaimFreeAgent, selectFreeAgentForClaim,
  setFreeAgentFilter: _uiSetFreeAgentFilter, onFreeAgentSearch: _uiOnFreeAgentSearch,
  previewBenchTrade, submitBenchTrade,
  onTradeTargetChange, previewPlayerTrade, submitPlayerTradeRequest,
  acceptPlayerTrade, rejectPlayerTrade, cancelPlayerTrade,
  setAdminTradeStatusFilter, setAdminTradePoolFilter, onAdminTradeSearch,
  toggleAdminTradeSelect, toggleAdminTradeSelectAllShown,
  setAdminTradeHistFilter, onAdminTradeHistSearch, clearAdminTradeSelection,
  adminTogglePlayerTradeAccess, adminGrantAllEligibleTrades,
  adminGrantShownCompletedTrades, adminGrantSelectedTrades,
  adminRevokeAllTradeAccess, adminToggleTradesAutoAllow, adminResetPlayerTrades,
  claimMissedPickFromQueue, adminAutoPickMissedFromQueue, adminClearSkippedPlayer, adminReopenPoolForCatchUp
});

// Interactive 3D Tilt & Holographic Glare Engine (Desktop hover, zero mobile lag)
(function _init3DTiltEngine() {
  if (typeof window === "undefined" || !window.matchMedia || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  let activeCard = null;
  document.addEventListener("pointermove", (e) => {
    const card = e.target && e.target.closest ? e.target.closest(".roster-slot:not(.empty), .player-hero, .vs-arena, .showcase-mon-chip") : null;
    if (activeCard && activeCard !== card) {
      activeCard.style.removeProperty("--rx");
      activeCard.style.removeProperty("--ry");
      activeCard.classList.remove("is-tilting");
      activeCard = null;
    }
    if (!card) return;
    activeCard = card;
    const rect = card.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const px = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const py = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const maxDeg = card.classList.contains("roster-slot") ? 11 : (card.classList.contains("showcase-mon-chip") ? 12 : 4.5);
    const rx = ((0.5 - py) * maxDeg * 2).toFixed(2) + "deg";
    const ry = ((px - 0.5) * maxDeg * 2).toFixed(2) + "deg";
    card.style.setProperty("--rx", rx);
    card.style.setProperty("--ry", ry);
    card.style.setProperty("--mx", (px * 100).toFixed(1) + "%");
    card.style.setProperty("--my", (py * 100).toFixed(1) + "%");
    card.classList.add("is-tilting");
  }, { passive: true });

  document.addEventListener("pointerleave", () => {
    if (activeCard) {
      activeCard.style.removeProperty("--rx");
      activeCard.style.removeProperty("--ry");
      activeCard.classList.remove("is-tilting");
      activeCard = null;
    }
  });
})();
