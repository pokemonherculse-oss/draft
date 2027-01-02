import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore, doc, onSnapshot, setDoc, updateDoc, runTransaction } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInAnonymously,
  signOut,
  onAuthStateChanged,
  EmailAuthProvider,
  reauthenticateWithCredential
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  firebaseConfig,
  LEAGUE_DOC_PATH,
  ADMIN_UID,
  PLAYER_EMAIL_DOMAIN,
  STORAGE_KEY,
  MAX_PICK_MONS,
  MIN_TRADE_MONS,
  MAX_PLAYER_TRADES,
  BUDGET,
  FIRST_PICK_MS,
  LATER_PICK_MS
} from "./config.js?v=58";
import { POKEMON_POOL } from "./pokemon.js?v=58";

export function defaultState() {
  return {
    users: [], // Admin is authenticated via Firebase Auth, NOT stored here
    draftGroups: [
      { id: 1, name: "Draft Pool A", playerIds: [], draftOrder: [], draftStarted: false, snakeDone: false, draftComplete: false, pickIndex: 0, deadline: null },
      { id: 2, name: "Draft Pool B", playerIds: [], draftOrder: [], draftStarted: false, snakeDone: false, draftComplete: false, pickIndex: 0, deadline: null }
    ],
    battleGroups: [
      { id: 1, name: "Group A", playerIds: [] },
      { id: 2, name: "Group B", playerIds: [] },
      { id: 3, name: "Group C", playerIds: [] },
      { id: 4, name: "Group D", playerIds: [] }
    ],
    playersMeta: {},
    draftRolled: false,
    ordersRolled: false,
    battleRolled: false,
    seasonStarted: false,
    currentWeek: 0,
    createdWeeks: [],
    startedWeeks: [],
    roundRobinPlan: {},
    matchups: [],
    playoffs: null,
    blockedUids: [],
    tradeRequests: [],
    tradeHistory: [],
    tradesAutoAllowEligible: false
  };
}

export let state = loadLocalState();
let db = null;
let leagueDocRef = null;
let firebaseConnected = false;
let auth = null;

function loadLocalState() {
  try {
    const r = localStorage.getItem(STORAGE_KEY);
    return r ? JSON.parse(r) : defaultState();
  } catch {
    return defaultState();
  }
}

export function setState(newState) {
  state = newState;
}

export function updateSyncBadges(connected, label) {
  firebaseConnected = connected;
  ["authSyncPill", "navSyncPill"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = label;
    el.className = "sync-pill" + (connected ? "" : " local");
  });
}

export function usernameToPlayerEmail(username) {
  const safe = username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
  return `${safe || "player"}@${PLAYER_EMAIL_DOMAIN}`;
}

let pendingSaves = 0;
let lastLocalSaveTs = 0;


function _sanitizeRoundRobinPlan(plan) {
  if (!plan || typeof plan !== "object") return {};
  const out = {};
  Object.keys(plan).forEach(k => {
    const val = plan[k];
    if (Array.isArray(val)) {
      // Legacy nested array: Array<Array<[p1, p2]>> -> { w1: [{p1, p2}, ...], ... }
      const weekMap = {};
      val.forEach((pairs, idx) => {
        const wKey = `w${idx + 1}`;
        weekMap[wKey] = Array.isArray(pairs)
          ? pairs.map(pair => Array.isArray(pair) ? { p1: pair[0], p2: pair[1] } : pair)
          : [];
      });
      out[String(k)] = weekMap;
    } else if (val && typeof val === "object") {
      const weekMap = {};
      Object.keys(val).forEach(wk => {
        const pairs = val[wk];
        weekMap[wk] = Array.isArray(pairs)
          ? pairs.map(pair => Array.isArray(pair) ? { p1: pair[0], p2: pair[1] } : pair)
          : [];
      });
      out[String(k)] = weekMap;
    }
  });
  return out;
}

function _stripNestedArrays(val) {
  if (Array.isArray(val)) {
    return val.map(item => Array.isArray(item) ? { _items: _stripNestedArrays(item) } : _stripNestedArrays(item));
  }
  if (val && typeof val === "object") {
    const res = {};
    Object.keys(val).forEach(k => {
      if (val[k] !== undefined) res[k] = _stripNestedArrays(val[k]);
    });
    return res;
  }
  return val;
}

export async function saveState(onError, allowEmptyUsers = false) {
  if (auth && !auth.currentUser) {
    try { await signInAnonymously(auth); } catch (e) {}
  }
  lastLocalSaveTs = Date.now();
  const serialized = JSON.stringify(state);
  localStorage.setItem(STORAGE_KEY, serialized);
  if (leagueDocRef) {
    // Safety guard: never wipe Firestore users array accidentally
    if (!allowEmptyUsers && (!Array.isArray(state.users) || state.users.length === 0)) {
      console.warn("Blocked Firestore save: state.users is empty.");
      if (onError) onError("Save blocked to protect players (user list is empty).");
      return false;
    }
    pendingSaves++;
    try {
      const cleanState = JSON.parse(serialized);
      if (cleanState.roundRobinPlan) {
        cleanState.roundRobinPlan = _sanitizeRoundRobinPlan(cleanState.roundRobinPlan);
        state.roundRobinPlan = cleanState.roundRobinPlan;
      }
      const firestoreSafe = _stripNestedArrays(cleanState);
      await setDoc(leagueDocRef, firestoreSafe, { merge: true });
      return true;
    } catch (err) {
      console.error("Firebase save error:", err);
      const code = err?.code ? ` (${err.code})` : "";
      if (onError) onError(`Firebase sync error${code} — saved locally.`);
      return false;
    } finally {
      pendingSaves = Math.max(0, pendingSaves - 1);
    }
  }
  return false;
}

export async function registerPlayerWithFirebase(username, password) {
  if (!auth) throw new Error("Firebase Auth not initialized.");
  const email = usernameToPlayerEmail(username);
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function loginPlayerWithFirebase(username, password) {
  if (!auth) throw new Error("Firebase Auth not initialized.");
  const email = usernameToPlayerEmail(username);
  try {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    return cred.user;
  } catch (err) {
    // Fallback for accounts whose password was changed by Admin (custom/dummy emails)
    // App-level password check in app.js validates against state.users
    const anon = await signInAnonymously(auth);
    return anon.user;
  }
}

export async function loginAdminWithFirebase(email, password) {
  if (!auth) throw new Error("Firebase Auth not initialized.");
  const cred = await signInWithEmailAndPassword(auth, email, password);
  if (cred.user.uid !== ADMIN_UID) {
    await signOut(auth);
    throw new Error("This Firebase account is not authorized as Admin.");
  }
  return { id: cred.user.uid, username: "Admin", role: "admin" };
}

export async function logoutFirebase() {
  if (auth) {
    try {
      await signOut(auth);
    } catch (err) {
      console.warn("Sign out error:", err);
    }
  }
}

export function initFirebase(onSync, onAuthRestore) {
  const isConfigured = firebaseConfig.apiKey && !firebaseConfig.apiKey.startsWith("YOUR_");
  if (!isConfigured) {
    updateSyncBadges(false, "Local Mode (Add Firebase Config)");
    return;
  }
  try {
    const app = initializeApp(firebaseConfig);
    db = getFirestore(app);
    auth = getAuth(app);
    leagueDocRef = doc(db, ...LEAGUE_DOC_PATH);

    // Restore admin or player session automatically across refreshes
    onAuthStateChanged(auth, (user) => {
      if (!user || !onAuthRestore) return;
      if (user.uid === ADMIN_UID) {
        onAuthRestore({ id: user.uid, username: "Admin", role: "admin" });
      } else {
        const blocked = Array.isArray(state.blockedUids) && state.blockedUids.includes(user.uid);
        const matched = state.users.find(u => u.authUid === user.uid || u.id === user.uid);
        if (blocked) {
          signOut(auth).catch(() => {});
          return;
        }
        if (matched) onAuthRestore(matched);
      }
    });

    // Real-time Firestore listener
    onSnapshot(
      leagueDocRef,
      (snap) => {
        if (pendingSaves > 0) return;
        if (snap.exists()) {
          const incoming = snap.data();
          // Skip stale snapshot right after a local write
          if (Date.now() - lastLocalSaveTs < 400 && snap.metadata.fromCache) return;
          state = incoming;
          setTimeout(() => {
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
          }, 0);
        } else {
          if (auth.currentUser && auth.currentUser.uid === ADMIN_UID) {
            setDoc(leagueDocRef, state).catch(e => console.warn("Initial doc write failed:", e));
          }
        }
        updateSyncBadges(true, "● Firebase Live");
        if (onSync) onSync();
      },
      (err) => {
        console.error("Firestore listener error:", err);
        updateSyncBadges(false, "Firebase Error (Local Fallback)");
      }
    );
  } catch (err) {
    console.error("Firebase init failed:", err);
    updateSyncBadges(false, "Local Mode");
  }
}

export const getPlayers = () => state.users.filter(u => u.role === "player");
export const getSpectators = () => state.users.filter(u => u.role === "spectator");
export const getUser = (id) => state.users.find(u => u.id === id);

export function getMeta(uid) {
  if (!state.playersMeta[uid]) {
    state.playersMeta[uid] = { draftGroupId: null, orderNo: null, battleGroupId: null, pointsSpent: 0, roster: [], wins: 0, losses: 0 };
  }
  return state.playersMeta[uid];
}

export function shuffle(arr) {
  const x = [...arr];
  for (let i = x.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [x[i], x[j]] = [x[j], x[i]];
  }
  return x;
}

export function getSnakeTurn(order, idx) {
  const n = order.length;
  if (!n || idx < 0) return null;
  const r = Math.floor(idx / n);
  const p = idx % n;
  return { playerId: order[r % 2 === 0 ? p : n - 1 - p], round: r + 1 };
}

export function getDraftedInPool(gid) {
  const g = state.draftGroups.find(x => x.id === gid);
  const s = new Set();
  if (g && Array.isArray(g.playerIds)) {
    g.playerIds.forEach(pid => {
      const roster = getMeta(pid).roster;
      if (Array.isArray(roster)) roster.forEach(r => { if (r && r.name) s.add(String(r.name).toLowerCase()); });
    });
  }
  return s;
}

export function getMinAvailableCost(gid, takenSet = null) {
  const taken = takenSet || getDraftedInPool(gid);
  let minCost = Infinity;
  for (let i = 0; i < POKEMON_POOL.length; i++) {
    const p = POKEMON_POOL[i];
    if (p.points < minCost && !taken.has(p.name.toLowerCase())) {
      minCost = p.points;
      if (minCost <= 1) return 1;
    }
  }
  return minCost;
}

export function canPlayerDraftMore(gid, pid, cachedMinCost = null) {
  const m = getMeta(pid);
  if (!m) return false;
  const rosterLen = Array.isArray(m.roster) ? m.roster.length : 0;
  if (rosterLen >= MAX_PICK_MONS) return false;
  const budgetLeft = BUDGET - (Number(m.pointsSpent) || 0);
  if (budgetLeft <= 0) return false;
  const minCost = cachedMinCost !== null ? cachedMinCost : getMinAvailableCost(gid);
  return budgetLeft >= minCost;
}

export function getPendingSkippedPlayers(group, cachedMinCost = null) {
  if (!group) return [];
  const minCost = cachedMinCost !== null ? cachedMinCost : getMinAvailableCost(group.id);
  const seen = new Set();
  const ids = [];
  const pools = [
    ...(Array.isArray(group.playerIds) ? group.playerIds : []),
    ...(Array.isArray(group.draftOrder) ? group.draftOrder : [])
  ];
  for (let i = 0; i < pools.length; i++) {
    const pid = pools[i];
    if (!pid || seen.has(pid)) continue;
    seen.add(pid);
    const m = getMeta(pid);
    if ((m.missedPicks || 0) > 0 && canPlayerDraftMore(group.id, pid, minCost)) {
      ids.push(pid);
    }
  }
  return ids;
}

export function findNextEligible(g, start) {
  if (!g || !Array.isArray(g.draftOrder) || !g.draftOrder.length) return -1;
  const max = g.draftOrder.length * MAX_PICK_MONS;
  const minCost = getMinAvailableCost(g.id);
  if (!Number.isFinite(minCost)) return -1;
  for (let i = start; i < max; i++) {
    const t = getSnakeTurn(g.draftOrder, i);
    if (t && canPlayerDraftMore(g.id, t.playerId, minCost)) {
      return i;
    }
  }
  return -1;
}

export const MIN_PENALTY_MS = 30 * 60 * 1000; // 30 min minimum
export const pickDurationMs = (pid) => {
  const m = getMeta(pid);
  const base = m.roster.length === 0 ? FIRST_PICK_MS : LATER_PICK_MS;
  const skips = m.skipCount || 0;
  if (skips <= 0) return base;
  return Math.max(MIN_PENALTY_MS, Math.round(base / Math.pow(2, skips)));
};

export function fmtTime(ms) {
  if (ms <= 0) return "00:00:00";
  const s = Math.floor(ms / 1000);
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map(v => String(v).padStart(2, "0")).join(":");
}

export function generateRoundRobin(ids) {
  const list = [...ids], weeks = [];
  for (let r = 0; r < list.length - 1; r++) {
    const pairs = [];
    for (let i = 0; i < list.length / 2; i++) pairs.push([list[i], list[list.length - 1 - i]]);
    weeks.push(pairs);
    list.splice(1, 0, list.pop());
  }
  return weeks;
}

export function getGroupStandings(bgId) {
  const bg = state.battleGroups.find(x => x.id === bgId);
  if (!bg) return [];
  return [...bg.playerIds].sort((a, b) => {
    const ma = getMeta(a), mb = getMeta(b);
    if (mb.wins !== ma.wins) return mb.wins - ma.wins;
    if (ma.losses !== mb.losses) return ma.losses - mb.losses;
    return getUser(a).username.localeCompare(getUser(b).username);
  });
}

export function getGlobalLeaderboard() {
  return [...getPlayers()].sort((a, b) => {
    const ma = getMeta(a.id), mb = getMeta(b.id);
    if (mb.wins !== ma.wins) return mb.wins - ma.wins;
    if (ma.losses !== mb.losses) return ma.losses - mb.losses;
    if (mb.roster.length !== ma.roster.length) return mb.roster.length - ma.roster.length;
    return a.username.localeCompare(b.username);
  });
}


export function getStealableRosterInfo(loserId, protectedMonName = null) {
  const m = getMeta(loserId);
  const roster = Array.isArray(m.roster) ? m.roster : [];
  // Only own Pokémon (not currently temporarily borrowed from someone else) can be stolen
  const ownMons = roster.filter(r => r && r.name && !r.borrowedFrom);
  if (!ownMons.length) {
    return { ownMons: [], maxPts: 0, topMons: [], needsProtect: false, activeProtected: null, stealableMons: [] };
  }
  const maxPts = Math.max(...ownMons.map(r => Number(r.points) || 0));
  const topMons = ownMons.filter(r => (Number(r.points) || 0) === maxPts);
  if (topMons.length === 1) {
    const activeProtected = topMons[0].name;
    const stealableMons = ownMons.filter(r => r.name.toLowerCase() !== activeProtected.toLowerCase());
    return { ownMons, maxPts, topMons, needsProtect: false, activeProtected, stealableMons };
  }
  // 2 or more tied highest-value Pokémon: loser may protect ONLY ONE of them
  const protLower = protectedMonName ? String(protectedMonName).trim().toLowerCase() : "";
  const validProt = protLower ? topMons.find(r => r.name.toLowerCase() === protLower) : null;
  if (validProt) {
    const stealableMons = ownMons.filter(r => r.name.toLowerCase() !== validProt.name.toLowerCase());
    return { ownMons, maxPts, topMons, needsProtect: false, activeProtected: validProt.name, stealableMons };
  }
  return { ownMons, maxPts, topMons, needsProtect: true, activeProtected: null, stealableMons: [] };
}

export async function verifyAdminPassword(password) {
  if (!auth) throw new Error("Firebase Auth not initialized.");
  if (!auth.currentUser || auth.currentUser.uid !== ADMIN_UID) {
    throw new Error("Please sign in as Admin first.");
  }
  const email = auth.currentUser.email;
  await signInWithEmailAndPassword(auth, email, password);
  return true;
}

export async function verifyCurrentAuthUser() {
  if (!auth || !auth.currentUser) return { ok: true, skipped: true };
  try {
    await auth.currentUser.reload();
    return { ok: true };
  } catch (err) {
    const code = err?.code || "";
    if (code === "auth/user-not-found" || code === "auth/user-disabled" || code === "auth/invalid-user-token") {
      return { ok: false, uid: auth.currentUser.uid, code };
    }
    return { ok: true, error: code };
  }
}


export async function claimTurnPingLock(groupId, pingKey) {
  if (!db || !leagueDocRef || !pingKey) return false;
  if (auth && !auth.currentUser) {
    try { await signInAnonymously(auth); } catch (e) {}
  }
  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(leagueDocRef);
      if (!snap.exists()) return false;
      const data = snap.data();
      if (!Array.isArray(data.draftGroups)) return false;
      const groups = data.draftGroups.map(x => ({ ...x }));
      const idx = groups.findIndex(x => x.id === groupId);
      if (idx === -1) return false;
      const g = groups[idx];
      if (!g.draftStarted || g.draftComplete || g.draftPaused || g.snakeDone || g.pickIndex < 0) return false;
      if (g.lastPingKey === pingKey) return false;
      const sentKeys = Array.isArray(g.sentWebhookKeys) ? [...g.sentWebhookKeys] : [];
      if (sentKeys.includes(pingKey)) return false;
      g.lastPingKey = pingKey;
      sentKeys.push(pingKey);
      if (sentKeys.length > 200) sentKeys.shift();
      g.sentWebhookKeys = sentKeys;
      tx.update(leagueDocRef, { draftGroups: groups });
      return true;
    });
  } catch (err) {
    console.warn("Turn ping lock transaction aborted/failed:", err);
    return false;
  }
}



export async function releaseTurnPingLock(groupId, pingKey) {
  if (!db || !leagueDocRef || !pingKey) return false;
  if (auth && !auth.currentUser) {
    try { await signInAnonymously(auth); } catch (e) {}
  }
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(leagueDocRef);
      if (!snap.exists()) return;
      const data = snap.data();
      if (!Array.isArray(data.draftGroups)) return;
      const groups = data.draftGroups.map(x => ({ ...x }));
      const idx = groups.findIndex(x => x.id === groupId);
      if (idx === -1) return;
      const g = groups[idx];
      if (g.lastPingKey === pingKey) g.lastPingKey = null;
      if (Array.isArray(g.sentWebhookKeys)) {
        g.sentWebhookKeys = g.sentWebhookKeys.filter(k => k !== pingKey);
      }
      tx.update(leagueDocRef, { draftGroups: groups });
    });
    return true;
  } catch (err) {
    console.warn("releaseTurnPingLock failed:", err);
    return false;
  }
}

export async function markLastPingKeyInFirestore(groupId, pingKey) {
  if (!db || !leagueDocRef || !pingKey) return false;
  if (auth && !auth.currentUser) {
    try { await signInAnonymously(auth); } catch (e) {}
  }
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(leagueDocRef);
      if (!snap.exists()) return;
      const data = snap.data();
      if (!Array.isArray(data.draftGroups)) return;
      const groups = data.draftGroups.map(x => ({ ...x }));
      const idx = groups.findIndex(x => x.id === groupId);
      if (idx === -1) return;
      const g = groups[idx];
      g.lastPingKey = pingKey;
      const sentKeys = Array.isArray(g.sentWebhookKeys) ? [...g.sentWebhookKeys] : [];
      if (!sentKeys.includes(pingKey)) {
        sentKeys.push(pingKey);
        if (sentKeys.length > 200) sentKeys.shift();
      }
      g.sentWebhookKeys = sentKeys;
      tx.update(leagueDocRef, { draftGroups: groups });
    });
    return true;
  } catch (err) {
    console.warn("markLastPingKeyInFirestore failed:", err);
    return false;
  }
}


export async function savePlayerQueue(uid, queueArray, onError) {
  if (!uid) return false;
  const cleanQ = Array.isArray(queueArray)
    ? queueArray.map(x => String(x || "").replace(/[’`]/g, "'").replace(/\s+/g, " ").trim()).filter(Boolean)
    : [];
  getMeta(uid).queue = cleanQ;
  lastLocalSaveTs = Date.now();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  if (!leagueDocRef) return true;
  if (auth && !auth.currentUser) {
    try { await signInAnonymously(auth); } catch (e) {}
  }
  pendingSaves++;
  try {
    await updateDoc(leagueDocRef, { [`playersMeta.${uid}.queue`]: cleanQ });
    return true;
  } catch (err) {
    console.warn("Targeted queue updateDoc failed, falling back to setDoc merge:", err);
    try {
      await setDoc(leagueDocRef, { playersMeta: { [uid]: { queue: cleanQ } } }, { merge: true });
      return true;
    } catch (err2) {
      console.error("Queue save error:", err2);
      if (onError) onError("Failed to save queue to Firebase.");
      return false;
    }
  } finally {
    pendingSaves = Math.max(0, pendingSaves - 1);
  }
}

export function mutatePlayerQueue(uid, poolId, mutatorFn, onError) {
  const exec = async () => {
    if (!uid) return { ok: false, error: "Missing player ID." };
    const norm = (v) => String(v || "").replace(/[’`]/g, "'").replace(/\s+/g, " ").trim();
    const getTakenFrom = (data, gid) => {
      const s = new Set();
      const g = Array.isArray(data.draftGroups) ? data.draftGroups.find(x => x.id === gid) : null;
      if (g && Array.isArray(g.playerIds)) {
        g.playerIds.forEach(pid => {
          const pm = data.playersMeta && data.playersMeta[pid];
          if (pm && Array.isArray(pm.roster)) {
            pm.roster.forEach(r => { if (r && r.name) s.add(norm(r.name).toLowerCase()); });
          }
        });
      }
      return s;
    };

    if (!db || !leagueDocRef) {
      const taken = getTakenFrom(state, poolId);
      const curQ = (Array.isArray(getMeta(uid).queue) ? getMeta(uid).queue : [])
        .map(norm)
        .filter(n => n && !taken.has(n.toLowerCase()));
      const out = mutatorFn(curQ, taken, state);
      if (!out || out.error) {
        if (out && out.error && onError) onError(out.error);
        return { ok: false, error: out?.error || "Queue unchanged." };
      }
      const nextQ = Array.isArray(out.queue) ? out.queue.map(norm).filter(Boolean) : curQ;
      getMeta(uid).queue = nextQ;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return { ok: true, queue: nextQ, meta: out.meta || {} };
    }

    if (auth && !auth.currentUser) {
      try { await signInAnonymously(auth); } catch (e) {}
    }
    let resultOut = null;
    pendingSaves++;
    try {
      const ok = await runTransaction(db, async (tx) => {
        const snap = await tx.get(leagueDocRef);
        const data = snap.exists() ? snap.data() : state;
        const taken = getTakenFrom(data, poolId);
        const pm = (data.playersMeta && data.playersMeta[uid]) ? data.playersMeta[uid] : {};
        const curQ = (Array.isArray(pm.queue) ? pm.queue : [])
          .map(norm)
          .filter(n => n && !taken.has(n.toLowerCase()));
        resultOut = mutatorFn(curQ, taken, data);
        if (!resultOut || resultOut.error) return false;
        const nextQ = Array.isArray(resultOut.queue) ? resultOut.queue.map(norm).filter(Boolean) : curQ;
        resultOut._savedQueue = nextQ;
        tx.update(leagueDocRef, { [`playersMeta.${uid}.queue`]: nextQ });
        return true;
      });
      if (ok && resultOut) {
        getMeta(uid).queue = resultOut._savedQueue;
        lastLocalSaveTs = Date.now();
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        return { ok: true, queue: resultOut._savedQueue, meta: resultOut.meta || {} };
      } else {
        if (resultOut && resultOut.error && onError) onError(resultOut.error);
        return { ok: false, error: resultOut?.error || null };
      }
    } catch (err) {
      console.error("Queue transaction error:", err);
      const code = err?.code ? ` (${err.code})` : "";
      if (onError) onError(`Failed to save queue${code} — please try again.`);
      return { ok: false, error: err?.message || "Queue save failed" };
    } finally {
      pendingSaves = Math.max(0, pendingSaves - 1);
    }
  };
  const next = _localTxChain.then(exec, exec);
  _localTxChain = next.catch(() => {});
  return next;
}

let _localTxChain = Promise.resolve();
export function runLeagueTransaction(mutatorFn, onError) {
  const exec = async () => {
    if (!db || !leagueDocRef) {
      const res = mutatorFn(state);
      if (!res || !res.ok) {
        if (res && res.error && onError) onError(res.error);
        return { ok: false, error: res?.error || "Action aborted." };
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return { ok: true, result: res };
    }
    if (auth && !auth.currentUser) {
      try { await signInAnonymously(auth); } catch (e) {}
    }
    const prevState = state;
    let committedState = null;
    let mutatorResult = null;
    pendingSaves++;
    try {
      const ok = await runTransaction(db, async (tx) => {
        const snap = await tx.get(leagueDocRef);
        const baseData = snap.exists() ? snap.data() : prevState;
        const working = JSON.parse(JSON.stringify(baseData));
        if (!Array.isArray(working.tradeRequests)) working.tradeRequests = [];
        if (!Array.isArray(working.tradeHistory)) working.tradeHistory = [];
        if (typeof working.tradesAutoAllowEligible !== "boolean") working.tradesAutoAllowEligible = false;
        state = working;
        mutatorResult = mutatorFn(working);
        if (!mutatorResult || !mutatorResult.ok) {
          return false;
        }
        const clean = JSON.parse(JSON.stringify(working));
        if (!Array.isArray(clean.users) || clean.users.length === 0) {
          mutatorResult = { ok: false, error: "Save blocked to protect players (user list is empty)." };
          return false;
        }
        tx.update(leagueDocRef, {
          draftGroups: clean.draftGroups,
          playersMeta: clean.playersMeta,
          tradeRequests: Array.isArray(clean.tradeRequests) ? clean.tradeRequests : [],
          tradeHistory: Array.isArray(clean.tradeHistory) ? clean.tradeHistory : [],
          tradesAutoAllowEligible: !!clean.tradesAutoAllowEligible
        });
        committedState = clean;
        return true;
      });
      if (ok && committedState) {
        state = committedState;
        lastLocalSaveTs = Date.now();
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        return { ok: true, result: mutatorResult };
      } else {
        state = prevState;
        if (mutatorResult && mutatorResult.error && onError) onError(mutatorResult.error);
        return { ok: false, error: mutatorResult?.error || null };
      }
    } catch (err) {
      state = prevState;
      console.error("League transaction error:", err);
      const code = err?.code ? ` (${err.code})` : "";
      if (onError) onError(`Firebase sync error${code} — please try again.`);
      return { ok: false, error: err?.message || "Transaction failed" };
    } finally {
      pendingSaves = Math.max(0, pendingSaves - 1);
    }
  };
  const next = _localTxChain.then(exec, exec);
  _localTxChain = next.catch(() => {});
  return next;
}

export async function verifyPlayerPassword(userObj, password) {
  if (!userObj) return { ok: false, error: "Player session not found." };
  const cleanPw = String(password || "").trim();
  if (!cleanPw) return { ok: false, error: "Please enter your password." };
  // Admin-created or player/admin-reset accounts store an explicit override password
  if (userObj.password) {
    return cleanPw === String(userObj.password).trim()
      ? { ok: true }
      : { ok: false, error: "Incorrect password." };
  }
  if (!auth) return { ok: true };
  try {
    const email = usernameToPlayerEmail(userObj.username);
    if (auth.currentUser && !auth.currentUser.isAnonymous && auth.currentUser.email === email) {
      const cred = EmailAuthProvider.credential(email, cleanPw);
      await reauthenticateWithCredential(auth.currentUser, cred);
      return { ok: true };
    }
    const res = await signInWithEmailAndPassword(auth, email, cleanPw);
    if (userObj.authUid && res.user.uid !== userObj.authUid) {
      return { ok: false, error: "Account mismatch. Please sign out and sign in again." };
    }
    return { ok: true };
  } catch (err) {
    const code = err?.code || "";
    if (code === "auth/wrong-password" || code === "auth/invalid-credential" || code === "auth/invalid-login-credentials") {
      return { ok: false, error: "Incorrect password." };
    }
    if (code === "auth/too-many-requests") {
      return { ok: false, error: "Too many failed attempts. Try again shortly." };
    }
    console.warn("Player password verify error:", err);
    return { ok: false, error: `Could not verify password${code ? ` (${code})` : ""}.` };
  }
}

export function getPlayerTradeEligibility(uid, cachedMinCostByPool = null) {
  const m = getMeta(uid);
  const g = Array.isArray(state.draftGroups) ? state.draftGroups.find(x => x.id === m.draftGroupId) : null;
  const roster = Array.isArray(m.roster) ? m.roster : [];
  const rosterCount = roster.length;
  const pointsSpent = m.pointsSpent || 0;
  const budgetLeft = BUDGET - pointsSpent;
  const poolClosed = !!(g && g.draftComplete);
  const rosterOk = rosterCount >= MIN_TRADE_MONS && rosterCount <= MAX_PICK_MONS;
  let minAvail = Infinity;
  if (g) {
    if (cachedMinCostByPool && cachedMinCostByPool[g.id] !== undefined) {
      minAvail = cachedMinCostByPool[g.id];
    } else {
      minAvail = getMinAvailableCost(g.id);
      if (cachedMinCostByPool) cachedMinCostByPool[g.id] = minAvail;
    }
  }
  const budgetComplete = pointsSpent >= BUDGET || (g ? !canPlayerDraftMore(g.id, uid, minAvail) : false);
  const allRulesPassed = budgetComplete && rosterOk && poolClosed;
  const rulesPassedCount = (budgetComplete ? 1 : 0) + (rosterOk ? 1 : 0) + (poolClosed ? 1 : 0);
  const playerTradesUsed = m.playerTradesUsed || 0;
  const playerTradesLeft = Math.max(0, MAX_PLAYER_TRADES - playerTradesUsed);
  const benchTradesUsed = m.benchTradesUsed || 0;
  const openBenchSlots = m.openBenchSlots || 0;
  const tradesFinished = !!m.tradesFinished;
  const tradesFinishedAt = m.tradesFinishedAt || null;
  const adminGranted = !!m.tradeAccess;
  const autoUnlocked = !!state.tradesAutoAllowEligible && (allRulesPassed || benchTradesUsed > 0 || playerTradesUsed > 0 || openBenchSlots > 0);
  const canTrade = !tradesFinished && (adminGranted || autoUnlocked);
  return {
    g,
    poolId: g ? g.id : null,
    poolName: g ? g.name : "Unassigned",
    rosterCount,
    pointsSpent,
    budgetLeft,
    poolClosed,
    rosterOk,
    budgetComplete,
    allRulesPassed,
    rulesPassedCount,
    adminGranted,
    autoUnlocked,
    canTrade,
    playerTradesUsed,
    playerTradesLeft,
    benchTradesUsed,
    openBenchSlots,
    tradesFinished,
    tradesFinishedAt,
    minAvail
  };
}

