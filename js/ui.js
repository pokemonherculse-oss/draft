import { MAX_PLAYERS, TOTAL_WEEKS, BUDGET, MAX_PICK_MONS, MIN_TRADE_MONS, MAX_PLAYER_TRADES, ROSTER_SLOTS } from "./config.js?v=59";
import { POKEMON_POOL, renderTypes, spriteImg, trainerAvatarImg, monTierClass } from "./pokemon.js?v=59";
import { state, getPlayers, getSpectators, getUser, getMeta, getSnakeTurn, fmtTime, getGroupStandings, getGlobalLeaderboard, getStealableRosterInfo, getDraftedInPool, canPlayerDraftMore, getPendingSkippedPlayers, getMinAvailableCost, getPlayerTradeEligibility } from "./state.js?v=59";


function getSkippedPlayersList(poolId = null) {
  const minCostByPool = {};
  const getPoolMin = (gid) => {
    if (minCostByPool[gid] === undefined) minCostByPool[gid] = getMinAvailableCost(gid);
    return minCostByPool[gid];
  };
  return getPlayers()
    .map(u => ({ user: u, meta: getMeta(u.id) }))
    .filter(x => (x.meta.missedPicks || 0) > 0 && (!poolId || x.meta.draftGroupId === poolId) && canPlayerDraftMore(x.meta.draftGroupId, x.user.id, getPoolMin(x.meta.draftGroupId)));
}

function renderSkippedPlayersBanner(poolId, isAdmin = false) {
  const list = getSkippedPlayersList(poolId);
  if (list.length === 0) return "";
  return `<div style="margin-bottom:14px;padding:12px 14px;border-radius:10px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.35);">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
      <strong style="color:#fca5a5;font-size:0.9rem;">⏭️ Skipped Players (${list.length}) — Pending Make-Up Picks</strong>
      <span style="font-size:0.76rem;color:var(--text-dim);">Removed automatically once they claim all skipped turns</span>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      ${list.map(({ user, meta }) => {
        const g = state.draftGroups.find(x => x.id === meta.draftGroupId);
        const poolTag = !poolId && g ? ` • ${g.name}` : "";
        return `<div style="display:inline-flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;background:rgba(15,23,42,0.85);border:1px solid rgba(139,92,246,0.4);font-size:0.84rem;">
          <span><strong>${user.username}</strong>${poolTag}</span>
          <span class="badge b-purple">${meta.missedPicks} skipped</span>
          ${isAdmin ? `<button class="btn btn-success btn-sm" style="padding:3px 8px;font-size:0.74rem;" onclick="adminSelectForManualPick('${user.id}')">Give Mon</button>` : ""}
        </div>`;
      }).join("")}
    </div>
  </div>`;
}

export function viewAdmin(el) {
  const ps = getPlayers();
  const full = ps.length === MAX_PLAYERS;
  const specs = getSpectators();
  const inDraftCount = ps.filter(p => !!getMeta(p.id).draftGroupId).length;
  const unassignedCount = ps.filter(p => !getMeta(p.id).draftGroupId).length;
  const draftPct = Math.round((inDraftCount / MAX_PLAYERS) * 100);
  const wkPct = Math.round((state.currentWeek / TOTAL_WEEKS) * 100);

  el.innerHTML = `
    <div class="grid-4">
      <div class="kpi"><div class="kpi-label">Season 1 • In Draft</div><div class="kpi-val">${inDraftCount} <span style="font-size:1rem;color:var(--text-dim);">/ 32</span></div><div class="kpi-bar"><span style="width:${draftPct}%;"></span></div><div class="card-sub" style="margin-top:4px;">${unassignedCount > 0 ? `${unassignedCount} unassigned` : "All draft slots synced"}</div></div>
      <div class="kpi"><div class="kpi-label">Spectators</div><div class="kpi-val">${specs.length}</div><div class="kpi-bar"><span style="width:${specs.length ? 100 : 0}%;background:linear-gradient(90deg,#a855f7,#ec4899);"></span></div><div class="card-sub" style="margin-top:4px;">Read-only viewers</div></div>
      <div class="kpi"><div class="kpi-label">Draft Pools</div><div class="kpi-val">2 <span style="font-size:1rem;color:var(--text-dim);">× 16</span></div><div class="kpi-bar"><span style="width:${state.draftRolled?100:0}%;"></span></div></div>
      <div class="kpi"><div class="kpi-label">Season Progress</div><div class="kpi-val">Week ${state.currentWeek} <span style="font-size:1rem;color:var(--text-dim);">/ 7</span></div><div class="kpi-bar"><span style="width:${wkPct}%;"></span></div></div>
    </div>

    <div class="card">
      <div class="card-header">
        <div><h2>Phase 1 — Draft Pools (16 + 16)</h2><div class="card-sub">Wait for all 32 real players to register, split into 2 pools (16 each), then reroll snake order (1–16).</div></div>
        <button class="btn btn-danger btn-sm" onclick="adminReset()">Reset Draft (Keep Players)</button>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <button class="btn btn-warning" ${unassignedCount>0?'':'disabled'} onclick="rollDraftPools()">1. Assign Unassigned → 2 Pools (${unassignedCount})</button>
        <button class="btn btn-success" ${unassignedCount>0?'':'disabled'} onclick="adminBulkAssignToDraft()">+ Bulk Add Unassigned (${unassignedCount})</button>
        <button class="btn btn-purple" ${state.draftRolled?'':'disabled'} onclick="rollDraftOrders()">2. Reroll Snake Order</button>
        ${unassignedCount > 0 ? `<button class="btn btn-secondary" onclick="adminConvertUnassignedToSpectators()">👁️ Convert Unassigned → Spectators (${unassignedCount})</button>` : ""}
      </div>
    </div>

    <div class="grid-2">
      ${state.draftGroups.map(g => {
        const _pendSkip = getPendingSkippedPlayers(g).length;
        const _isCatchUp = g.draftStarted && !g.draftComplete && g.snakeDone && _pendSkip > 0;
        const _badgeCls = g.draftComplete ? (_pendSkip > 0 ? 'b-amber' : 'b-green') : (g.draftStarted ? 'b-amber' : 'b-blue');
        const _badgeTxt = g.draftComplete
          ? (_pendSkip > 0 ? `🔒 CLOSED (${_pendSkip} skipped left)` : '🔒 POOL CLOSED')
          : (_isCatchUp ? `⏳ CATCH-UP (${_pendSkip} skipped)` : (g.draftPaused ? 'PAUSED' : (g.draftStarted ? 'LIVE DRAFT' : 'WAITING')));
        const _hasActiveTurn = g.draftStarted && !g.draftComplete && !g.snakeDone && g.pickIndex >= 0;
        return `
        <div class="card">
          <div class="card-header"><h2>${g.name}</h2><span class="badge ${_badgeCls}">${g.draftStarted&&!g.draftComplete?'<span class="live-dot"></span> ':''}${_badgeTxt}</span></div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button class="btn btn-success" ${g.playerIds.length>=2&&!g.draftStarted?'':'disabled'} onclick="startDraft(${g.id})">Start Draft</button>
            <button class="btn btn-secondary" ${_hasActiveTurn?'':'disabled'} onclick="skipTurn(${g.id})">Skip Turn</button>
            <button class="btn ${g.draftPaused?'btn-success':'btn-warning'}" ${g.draftStarted&&!g.draftComplete?'':'disabled'} onclick="togglePauseDraft(${g.id})">${g.draftPaused?'Resume Timer':'Stop Timer'}</button>
            <button class="btn btn-primary" ${_hasActiveTurn&&!g.draftPaused?'':'disabled'} onclick="adminPingCurrentTurn(${g.id})">Ping Turn</button>
            ${g.draftComplete && _pendSkip > 0 ? `<button class="btn btn-purple" onclick="adminReopenPoolForCatchUp(${g.id})">Reopen (Catch-Up)</button>` : ''}
          </div>
        </div>`;
      }).join("")}
    </div>


    <div class="card">
      <div class="card-header">
        <div>
          <h2>Custom Discord Ping (Admin)</h2>
          <div class="card-sub">Send any announcement or reminder directly to Pool_A, Pool_B, or both via your Firestore webhooks (<code>webhookPoolA</code> / <code>webhookPoolB</code>).</div>
        </div>
      </div>
      <div class="form-group" style="margin-bottom:12px;">
        <textarea id="adminCustomPingMsg" rows="3" placeholder="Type your custom Discord message here (supports @everyone, <@userId>, etc.)..." style="width:100%;padding:10px;border-radius:8px;background:rgba(15,23,42,0.8);border:1px solid rgba(148,163,184,0.25);color:#f8fafc;resize:vertical;"></textarea>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">
        <select id="adminCustomPingUser" style="min-width:200px;padding:8px 10px;border-radius:8px;background:rgba(15,23,42,0.85);border:1px solid rgba(148,163,184,0.25);color:#f8fafc;">
          <option value="">— Select Player to Ping —</option>
          ${state.users.filter(u=>u.role!=="admin").map(u => {
            const m = getMeta(u.id);
            const pLabel = m.draftGroupId ? (m.draftGroupId === 1 ? "Pool_A" : "Pool_B") : "Unassigned";
            return `<option value="${u.id}">${u.username} (${pLabel})</option>`;
          }).join("")}
        </select>
        <button class="btn btn-warning btn-sm" onclick="sendCustomUserPing()">Send to Selected Player</button>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <button class="btn btn-primary btn-sm" onclick="sendCustomDiscordPing(1)">Send to Pool_A</button>
        <button class="btn btn-primary btn-sm" onclick="sendCustomDiscordPing(2)">Send to Pool_B</button>
        <button class="btn btn-success btn-sm" onclick="sendCustomDiscordPing('both')">Send to Both Pools</button>
      </div>
    </div>

    ${(() => {
      const _allSkipped = getSkippedPlayersList(null);
      return `<div class="card" style="border-color:${_allSkipped.length ? 'rgba(239,68,68,0.45)' : 'rgba(148,163,184,0.2)'};">
        <div class="card-header">
          <div>
            <h2>⏭️ Skipped Players List</h2>
            <div class="card-sub">Players who missed a turn appear here automatically and are removed once they take (or Admin gives) their skipped Pokémon.</div>
          </div>
          <span class="badge ${_allSkipped.length ? 'b-amber' : 'b-green'}">${_allSkipped.length ? _allSkipped.length + ' Pending' : 'All Clear'}</span>
        </div>
        ${_allSkipped.length ? `<div class="table-wrap"><table>
          <thead><tr><th>Player</th><th>Pool</th><th>Skipped Turns Owed</th><th>Roster</th><th>Budget Left</th><th>Action</th></tr></thead>
          <tbody>${_allSkipped.map(({ user, meta }) => {
            const g = state.draftGroups.find(x => x.id === meta.draftGroupId);
            const _taken = g ? getDraftedInPool(g.id) : new Set();
            const _qTop = (Array.isArray(meta.queue) ? meta.queue : [])
              .map(n => String(n || "").replace(/[’`]/g, "'").replace(/\s+/g, " ").trim())
              .map(n => POKEMON_POOL.find(p => p.name.toLowerCase() === n.toLowerCase()))
              .find(p => p && !_taken.has(p.name.toLowerCase()) && (Number(meta.pointsSpent) || 0) + p.points <= BUDGET);
            return `<tr><td><strong>${user.username}</strong></td><td>${g ? g.name : '-'}</td><td><span class="badge b-purple">${meta.missedPicks} skipped turn${meta.missedPicks > 1 ? 's' : ''}</span></td><td class="mono">${(meta.roster||[]).length}/10</td><td class="mono">${BUDGET - (Number(meta.pointsSpent)||0)} pts</td><td><div style="display:flex;gap:6px;flex-wrap:wrap;"><button class="btn btn-success btn-sm" onclick="adminSelectForManualPick('${user.id}')">Give Mon</button>${_qTop ? `<button class="btn btn-purple btn-sm" onclick="adminAutoPickMissedFromQueue('${user.id}')" title="Draft ${_qTop.name} (${_qTop.points}p) from queue">Queue: ${_qTop.name}</button>` : ''}<button class="btn btn-danger btn-sm" onclick="adminClearSkippedPlayer('${user.id}')">Clear</button></div></td></tr>`;
          }).join("")}</tbody>
        </table></div>` : `<div class="card-sub">No skipped players right now.</div>`}
      </div>`;
    })()}

    <div class="card">
      <div class="card-header">
        <div>
          <h2>Admin — Manual Pokémon Assignment</h2>
          <div class="card-sub">Directly add a Pokémon to any player's roster (validates pool availability, max 10 mons, and 100-pt budget).</div>
        </div>
      </div>
      <div class="grid-2" style="margin-bottom:12px;">
        <div class="form-group" style="margin:0;">
          <label>Select Player</label>
          <select id="adminManualPickUser" style="width:100%;padding:9px 10px;border-radius:8px;background:rgba(15,23,42,0.85);border:1px solid rgba(148,163,184,0.25);color:#f8fafc;">
            <option value="">— Select Player —</option>
            ${state.users.filter(u => u.role !== "admin").map(u => {
              const m = getMeta(u.id);
              const pLabel = m.draftGroupId ? (m.draftGroupId === 1 ? "Pool_A" : "Pool_B") : "Unassigned";
              const missedTxt = (m.missedPicks || 0) > 0 ? ` • ${m.missedPicks} missed` : "";
              return `<option value="${u.id}">${u.username} (${pLabel} • ${m.roster.length}/10 • ${BUDGET - m.pointsSpent} pts left${missedTxt})</option>`;
            }).join("")}
          </select>
        </div>
        <div class="form-group" style="margin:0;">
          <label>Pokémon Name</label>
          <input id="adminManualPickMon" list="adminManualMonList" placeholder="Type Pokémon name..." />
          <datalist id="adminManualMonList">${POKEMON_POOL.map(p => `<option value="${p.name}">${p.points} pts • ${p.types}</option>`).join("")}</datalist>
        </div>
      </div>
      <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;">
        <label style="display:flex;align-items:center;gap:8px;font-size:0.86rem;cursor:pointer;margin:0;">
          <input type="checkbox" id="adminManualPickDecrementMissed" checked />
          Count as missed-turn pick (decrements missed count if player has any)
        </label>
        <button class="btn btn-success btn-sm" onclick="adminAddManualPokemon()">+ Add Pokémon to Player</button>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h2>Phase 2 — 4 Battle Pools, Separate Weeks (1–7) &amp; Playoffs</h2>
          <div class="card-sub">1) Create 4 Pools (Pool A: 8+8, Pool B: 8+8) • 2) Create Weeks 1–7 separately • 3) Start Weeks 1–7 separately (auto-delivers previous week's steals &amp; returns expired borrows) • 4) Create Playoffs, QF, Semis &amp; Grand Final.</div>
        </div>
        <span class="badge ${state.seasonStarted ? "b-green" : (state.matchups.length ? "b-amber" : "b-blue")}">${state.seasonStarted ? `WEEK ${state.currentWeek} / 7 LIVE` : (state.battleRolled ? "POOLS READY" : "NOT STARTED")}</span>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        <button class="btn btn-warning" ${full ? '' : 'disabled'} onclick="rollBattleGroups()">1. Create 4 Battle Pools (Pool A: 8+8 • Pool B: 8+8)</button>
      </div>
      <div style="padding:12px;border-radius:10px;background:rgba(15,23,42,0.55);border:1px solid rgba(56,189,248,0.22);margin-bottom:12px;">
        <div style="font-size:0.78rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--cyan);margin-bottom:8px;">2. Create Weeks 1 – 7 (Separate)</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${Array.from({ length: TOTAL_WEEKS }, (_, i) => i + 1).map(w => {
            const created = (Array.isArray(state.createdWeeks) && state.createdWeeks.includes(w)) || state.matchups.some(m => m.week === w);
            return `<button class="btn btn-sm ${created ? "btn-secondary" : "btn-primary"}" ${(!state.battleRolled || created) ? "disabled" : ""} onclick="adminCreateWeek(${w})">${created ? `✅ W${w} Created` : `Create Week ${w}`}</button>`;
          }).join("")}
        </div>
      </div>
      <div style="padding:12px;border-radius:10px;background:rgba(15,23,42,0.55);border:1px solid rgba(16,185,129,0.25);margin-bottom:12px;">
        <div style="font-size:0.78rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#6ee7b7;margin-bottom:8px;">3. Start Weeks 1 – 7 (Separate • Auto Delivers &amp; Returns Steals)</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${Array.from({ length: TOTAL_WEEKS }, (_, i) => i + 1).map(w => {
            const created = (Array.isArray(state.createdWeeks) && state.createdWeeks.includes(w)) || state.matchups.some(m => m.week === w);
            const started = (Array.isArray(state.startedWeeks) && state.startedWeeks.includes(w)) || (state.seasonStarted && w <= state.currentWeek);
            return `<button class="btn btn-sm ${started ? "btn-secondary" : "btn-success"}" ${(!created || started) ? "disabled" : ""} onclick="adminStartWeek(${w})">${started ? `▶ W${w} Live` : `Start Week ${w}`}</button>`;
          }).join("")}
        </div>
      </div>
      <div style="padding:12px;border-radius:10px;background:rgba(88,28,135,0.18);border:1px solid rgba(168,85,247,0.35);">
        <div style="font-size:0.78rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#d8b4fe;margin-bottom:8px;">4. Playoffs Controls (After Round 7)</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-purple btn-sm" ${state.battleRolled && !state.playoffs ? '' : 'disabled'} onclick="generatePlayoffs()">${state.playoffs ? "✅ Playoffs Created" : "Create Playoffs (#1 Steal + #2 vs #3)"}</button>
          <button class="btn btn-primary btn-sm" ${state.playoffs && !(state.playoffs.stagesOpen && state.playoffs.stagesOpen.qf) ? '' : 'disabled'} onclick="adminStartPlayoffStage('qf')">${state.playoffs && state.playoffs.stagesOpen && state.playoffs.stagesOpen.qf ? "✅ QF Started" : "Start Quarterfinals (#1 vs W)"}</button>
          <button class="btn btn-warning btn-sm" ${state.playoffs && !(state.playoffs.stagesOpen && state.playoffs.stagesOpen.sf) ? '' : 'disabled'} onclick="adminStartPlayoffStage('sf')">${state.playoffs && state.playoffs.stagesOpen && state.playoffs.stagesOpen.sf ? "✅ Semis Started" : "Start Semifinals"}</button>
          <button class="btn btn-success btn-sm" ${state.playoffs && !(state.playoffs.stagesOpen && state.playoffs.stagesOpen.final) ? '' : 'disabled'} onclick="adminStartPlayoffStage('final')">${state.playoffs && state.playoffs.stagesOpen && state.playoffs.stagesOpen.final ? "✅ Final Started" : "Start Grand Final"}</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2>Registered Roster Overview</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap;"><button class="btn btn-warning btn-sm" onclick="adminRestoreAll32()">Restore 32 + Lock Pool A & B Order</button><button class="btn btn-success btn-sm" onclick="adminAddPlayer()">+ Add Player</button></div>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>#</th><th>Player</th><th>Draft Pool</th><th>Order</th><th>Battle Group</th><th>Mons</th><th>Budget</th><th>Record</th><th>Action</th></tr></thead>
        <tbody>${ps.map((p,i) => {
          const m = getMeta(p.id);
          return `<tr><td style="color:var(--text-dim);">${i+1}</td><td><strong>${p.username}</strong>${p.discordUid?`<div style="font-size:0.72rem;color:var(--text-dim);">UID: ${p.discordUid}</div>`:(p.discordUsername?`<div style="font-size:0.72rem;color:var(--text-dim);">@${p.discordUsername}</div>`:``)}</td><td>${m.draftGroupId?state.draftGroups.find(x=>x.id===m.draftGroupId).name:'-'}</td><td>${m.orderNo?'#'+m.orderNo:'-'}</td><td><span class="badge b-blue">${m.battleGroupId?state.battleGroups.find(x=>x.id===m.battleGroupId).name:'-'}</span></td><td>${m.roster.length}/${ROSTER_SLOTS}</td><td class="mono">${m.pointsSpent}/100</td><td class="mono">${m.wins}W–${m.losses}L</td><td><div style="display:flex;gap:6px;flex-wrap:wrap;"><button class="btn btn-secondary btn-sm" onclick="openRosterModal('${p.id}')">View Mons</button>${!m.draftGroupId?`<button class="btn btn-success btn-sm" onclick="adminAddSingleToDraft('${p.id}')">+ Draft</button>`:`<button class="btn btn-danger btn-sm" onclick="adminRemoveFromDraft('${p.id}')">- Draft</button>`}<button class="btn btn-sm" onclick="adminPingUser('${p.id}')">Ping</button><button class="btn btn-secondary btn-sm" onclick="adminSetDiscord('${p.id}')">Discord ID</button><button class="btn btn-warning btn-sm" onclick="adminRenameUser('${p.id}')">Rename</button><button class="btn btn-purple btn-sm" onclick="adminChangePassword('${p.id}')">Password</button><button class="btn btn-danger btn-sm" onclick="adminRemoveUser('${p.id}')">Remove</button></div></td></tr>`;
        }).join("") || `<tr><td colspan="9" style="text-align:center;color:var(--text-dim);padding:24px;">No players registered yet.</td></tr>`}</tbody>
      </table></div>
    </div>`;
}

export function viewDraftBoards(el, currentUser) {
  const isAdmin = currentUser && currentUser.role === "admin";
  el.innerHTML = `<div class="grid-2">${state.draftGroups.map(g => {
    const validOrder = (g.draftOrder || []).filter(pid => !!getUser(pid));
    const poolMinCost = getMinAvailableCost(g.id);
    const _dbSkipCnt = getPendingSkippedPlayers(g, poolMinCost).length;
    const turn = g.draftStarted && !g.draftComplete && !g.snakeDone && g.pickIndex >= 0 ? getSnakeTurn(validOrder, g.pickIndex) : null;
    const turnUser = turn ? getUser(turn.playerId) : null;
    const _dbBadge = g.draftComplete ? '🔒 POOL CLOSED' : (g.snakeDone && _dbSkipCnt > 0 ? `⏳ CATCH-UP (${_dbSkipCnt})` : 'Snake Order');
    return `<div class="card">
      <div class="card-header"><h2>${g.name} (${validOrder.length})</h2><span class="badge ${g.draftComplete?'b-green':(g.snakeDone&&_dbSkipCnt>0?'b-amber':'b-blue')}">${_dbBadge}</span></div>
      ${renderSkippedPlayersBanner(g.id, false)}
      ${turn && turnUser?`<div class="timer-banner"><div><div class="card-sub">Round ${turn.round} • On the clock</div><div style="font-size:1.2rem;font-weight:800;">${turnUser.username}</div></div><div class="timer-clock" ${g.draftPaused?'':`data-deadline="${g.deadline}"`}>${g.draftPaused?'PAUSED ' + fmtTime(g.pausedRemainingMs||0):fmtTime(g.deadline-Date.now())}</div></div>`:""}
      <div class="table-wrap"><table><thead><tr><th>#</th><th>Player</th><th>Pts</th><th>Drafted</th>${isAdmin?'<th>Remove</th>':''}</tr></thead><tbody>${validOrder.map((pid,i)=>{
        const u = getUser(pid), m = getMeta(pid), act = turn && turn.playerId === pid;
        return `<tr class="${act?'row-active':''}"><td><strong>${i+1}</strong></td><td><button class="btn btn-secondary btn-sm player-pill-btn" onclick="openRosterModal('${pid}')">${trainerAvatarImg(u, "trainer-xs")}<span>${u.username}</span></button> ${act?'<span class="badge b-amber"><span class="live-dot"></span> TURN</span>':''}${(m.missedPicks||0)>0 && canPlayerDraftMore(g.id, pid, poolMinCost)?` <span class="badge b-purple">${m.missedPicks} skipped</span>`:''}</td><td class="mono">${m.pointsSpent}/100</td><td><div style="display:flex;gap:4px;flex-wrap:wrap;">${m.roster.map(r=>`<span class="mon-pill" title="${r.name}">${isAdmin ? `${r.name} ` : spriteImg(r.name,"sprite-sm")}${r.points}p</span>`).join("")||'-'}</div></td>${isAdmin?`<td style="display:flex;gap:6px;"><button class="btn btn-sm" onclick="adminPingUser('${pid}')">Ping</button><button class="btn btn-danger btn-sm" onclick="adminRemoveFromDraft('${pid}')">Remove</button></td>`:''}</tr>`;
      }).join("") || `<tr><td colspan="${isAdmin?5:4}" style="text-align:center;color:var(--text-dim);padding:20px;">No players in this draft pool yet.</td></tr>`}</tbody></table></div>
    </div>`;
  }).join("")}</div>`;
}

let _lbSection = "auto"; // "auto" | "groups" | "global"
let _lbGroupFilter = "all"; // "all" | "1" | "2" | "3" | "4"

export function setLeaderboardSection(sec) {
  _lbSection = sec || "groups";
  const el = document.getElementById("tabBody");
  if (el && window._lastLbUser) {
    viewLeaderboards(el, window._lastLbUser);
  }
}

export function setLeaderboardGroupFilter(gid) {
  _lbGroupFilter = gid || "all";
  const el = document.getElementById("tabBody");
  if (el && window._lastLbUser) {
    viewLeaderboards(el, window._lastLbUser);
  }
}

export function viewLeaderboards(el, currentUser) {
  window._lastLbUser = currentUser;
  const global = getGlobalLeaderboard();
  const anyPlayedGlobal = global.some(p => {
    const m = getMeta(p.id);
    return (m.wins || 0) > 0 || (m.losses || 0) > 0;
  });
  const myBgId = (currentUser && currentUser.role === "player") ? (getMeta(currentUser.id).battleGroupId || null) : null;

  // Default to Battle Groups once rolled, otherwise Global Leaderboard
  const activeSec = _lbSection === "auto" ? (state.battleRolled ? "groups" : "global") : _lbSection;

  const switcher = `
    <div class="card lb-switcher-card">
      <div class="lb-switcher-row">
        <div class="lb-switcher-btns">
          <button class="btn ${activeSec === "groups" ? "btn-primary" : "btn-secondary"}" onclick="setLeaderboardSection('groups')">⚔️ Battle Groups (4 × 8)</button>
          <button class="btn ${activeSec === "global" ? "btn-primary" : "btn-secondary"}" onclick="setLeaderboardSection('global')">🏆 Global Leaderboard (All ${global.length})</button>
        </div>
        <span class="badge ${anyPlayedGlobal ? "b-green" : "b-blue"}">${anyPlayedGlobal ? "Live Standings" : "Season Pending • 0 Matches Played"}</span>
      </div>
      ${activeSec === "groups" && state.battleRolled ? `
        <div class="lb-group-filters">
          ${myBgId ? `<button class="btn btn-sm ${String(_lbGroupFilter) === String(myBgId) ? "btn-success" : "btn-secondary"}" onclick="setLeaderboardGroupFilter('${myBgId}')">⭐ My Group</button>` : ""}
          <button class="btn btn-sm ${_lbGroupFilter === "all" ? "btn-purple" : "btn-secondary"}" onclick="setLeaderboardGroupFilter('all')">All 4 Groups</button>
          ${state.battleGroups.map(bg => `<button class="btn btn-sm ${String(_lbGroupFilter) === String(bg.id) ? "btn-primary" : "btn-secondary"}" onclick="setLeaderboardGroupFilter('${bg.id}')">${bg.name}</button>`).join("")}
        </div>` : ""}
    </div>`;

  const shownGroups = state.battleRolled
    ? state.battleGroups.filter(bg => _lbGroupFilter === "all" || String(bg.id) === String(_lbGroupFilter))
    : [];

  const groupsHtml = state.battleRolled
    ? `<div class="groups-grid ${shownGroups.length === 1 ? "groups-grid-single" : ""}">${shownGroups.map(bg => {
        const standings = getGroupStandings(bg.id);
        const groupHasPlayed = standings.some(pid => {
          const mm = getMeta(pid);
          return (mm.wins || 0) > 0 || (mm.losses || 0) > 0;
        });
        const isPoolB = bg.poolId === 2 || bg.id >= 3;
        return `<div class="card group-card-3d ${isPoolB ? "group-pool-b" : "group-pool-a"}">
          <div class="card-header">
            <div>
              <h2>${bg.name}</h2>
              <div class="card-sub">${groupHasPlayed ? "Top 3 advance to Playoffs (#1 Bye to QF, #2 vs #3 Play-In)." : "Standings & Top 3 seeds unlock once Round 1 results are reported."}</div>
            </div>
            <span class="badge ${groupHasPlayed ? "b-green" : "b-blue"}">${groupHasPlayed ? "Top 3 → Playoffs" : "R1 Pending"}</span>
          </div>
          <div class="table-wrap"><table class="group-table">
            <thead><tr><th style="width:54px;">Rank</th><th>Player</th><th style="width:46px;text-align:center;">W</th><th style="width:46px;text-align:center;">L</th><th style="width:118px;">Seed</th></tr></thead>
            <tbody>${standings.map((pid, i) => {
              const u = getUser(pid);
              const m = getMeta(pid);
              const isMe = currentUser && pid === currentUser.id;
              const rowCls = groupHasPlayed
                ? (i === 0 ? "row-top1" : i < 3 ? "row-top3" : (isMe ? "row-active" : ""))
                : (isMe ? "row-active" : "");
              const rankCell = groupHasPlayed ? `<strong>#${i + 1}</strong>` : `<span style="color:var(--text-dim);">—</span>`;
              const seedCell = groupHasPlayed
                ? (i === 0 ? `<span class="badge b-amber">#1 BYE → QF</span>` : i < 3 ? `<span class="badge b-green">#${i + 1} PLAY-IN</span>` : "-")
                : `<span class="badge b-blue" style="opacity:0.65;">Pending</span>`;
              return `<tr class="${rowCls}">
                <td>${rankCell}</td>
                <td><button class="btn btn-secondary btn-sm player-pill-btn" onclick="openRosterModal('${pid}')">${trainerAvatarImg(u, "trainer-xs")}<span>${u ? u.username : "Player"}</span></button></td>
                <td class="mono" style="text-align:center;">${m.wins || 0}</td>
                <td class="mono" style="text-align:center;">${m.losses || 0}</td>
                <td>${seedCell}</td>
              </tr>`;
            }).join("")}</tbody>
          </table></div>
        </div>`;
      }).join("")}</div>`
    : `<div class="card"><div class="card-sub">Battle Groups (Pool A: 8+8 &amp; Pool B: 8+8) have not been created yet.</div></div>`;

  const globalHtml = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2>Global Leaderboard (All ${global.length} Players)</h2>
          <div class="card-sub">${anyPlayedGlobal ? "Click any player to inspect their 15-slot roster." : "Rankings will activate once matches are completed. Click any player to inspect their roster."}</div>
        </div>
        <span class="badge b-blue">${global.length} Players</span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Rank</th><th>Player</th><th>Group</th><th>W</th><th>L</th><th>Roster</th><th>Budget</th></tr></thead>
        <tbody>${global.map((p, i) => {
          const m = getMeta(p.id);
          const bgObj = m.battleGroupId ? state.battleGroups.find(x => x.id === m.battleGroupId) : null;
          const bg = bgObj ? bgObj.name : "-";
          return `<tr class="${currentUser && p.id === currentUser.id ? 'row-active' : ''}">
            <td>${anyPlayedGlobal ? `<strong>#${i + 1}</strong>` : `<span style="color:var(--text-dim);">—</span>`}</td>
            <td><button class="btn btn-secondary btn-sm player-pill-btn" onclick="openRosterModal('${p.id}')">${trainerAvatarImg(p, "trainer-xs")}<span>${p.username}</span></button></td>
            <td><span class="badge b-purple">${bg}</span></td>
            <td class="mono">${m.wins || 0}</td>
            <td class="mono">${m.losses || 0}</td>
            <td>${m.roster.length}/${ROSTER_SLOTS}</td>
            <td class="mono">${m.pointsSpent}/100</td>
          </tr>`;
        }).join("") || `<tr><td colspan="7" style="text-align:center;color:var(--text-dim);padding:20px;">No players registered yet.</td></tr>`}</tbody>
      </table></div>
    </div>`;

  el.innerHTML = switcher + (activeSec === "groups" ? groupsHtml : globalHtml);
}

let _matchesGroupFilter = "mine"; // "mine" | "all" | "1" | "2" | "3" | "4"
let _matchesWeekFilter = "all";   // "all" | "1".."7"

export function setMatchesGroupFilter(val) {
  _matchesGroupFilter = val || "all";
  if (typeof window.renderTabs === "function") window.renderTabs();
  else {
    const el = document.getElementById("tabBody");
    if (el) viewWeeks(el, window._lastWeeksUser);
  }
}

export function setMatchesWeekFilter(val) {
  _matchesWeekFilter = val || "all";
  const el = document.getElementById("tabBody");
  if (el) viewWeeks(el, window._lastWeeksUser);
}

export function viewWeeks(el, currentUser = null) {
  window._lastWeeksUser = currentUser;
  const isAdmin = currentUser && currentUser.role === "admin";
  const myBgId = (currentUser && currentUser.role === "player") ? (getMeta(currentUser.id).battleGroupId || null) : null;
  if (!state.matchups.length) {
    el.innerHTML = `<div class="card"><div class="card-sub">No weekly matchups created yet. Admin can create Weeks 1–7 from the Admin Console.</div></div>`;
    return;
  }

  // Default player view strictly to their own pool/group unless they choose another filter
  let activeGroup = _matchesGroupFilter;
  if (activeGroup === "mine") activeGroup = myBgId ? String(myBgId) : "all";

  const createdSet = new Set(state.matchups.map(m => m.week));
  const weeksList = Array.from(createdSet).sort((a, b) => a - b);
  const shownWeeks = _matchesWeekFilter === "all" ? weeksList : weeksList.filter(w => String(w) === String(_matchesWeekFilter));

  const filterBar = `
    <div class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <div>
          <h2>All Matches (Weeks 1–7 • Best of 3)</h2>
          <div class="card-sub">${myBgId ? "Defaulting to your Battle Group. Use the filters below to inspect any group or week." : "Filter matches by Battle Group or Week."}</div>
        </div>
        <span class="badge b-blue">${state.matchups.filter(m => m.winner).length} / ${state.matchups.length} Completed</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
        ${myBgId ? `<button class="btn btn-sm ${activeGroup === String(myBgId) ? "btn-success" : "btn-secondary"}" onclick="setMatchesGroupFilter('${myBgId}')">⭐ My Pool (${state.battleGroups.find(x => x.id === myBgId)?.name || "Group"})</button>` : ""}
        <button class="btn btn-sm ${activeGroup === "all" ? "btn-purple" : "btn-secondary"}" onclick="setMatchesGroupFilter('all')">All 4 Groups</button>
        ${state.battleGroups.map(bg => `<button class="btn btn-sm ${activeGroup === String(bg.id) ? "btn-primary" : "btn-secondary"}" onclick="setMatchesGroupFilter('${bg.id}')">${bg.name}</button>`).join("")}
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button class="btn btn-sm ${_matchesWeekFilter === "all" ? "btn-success" : "btn-secondary"}" onclick="setMatchesWeekFilter('all')">All Weeks</button>
        ${weeksList.map(w => `<button class="btn btn-sm ${String(_matchesWeekFilter) === String(w) ? "btn-success" : "btn-secondary"}" onclick="setMatchesWeekFilter('${w}')">Week ${w}</button>`).join("")}
      </div>
    </div>`;

  el.innerHTML = filterBar + shownWeeks.map(w => {
    const isStarted = (Array.isArray(state.startedWeeks) && state.startedWeeks.includes(w)) || (state.seasonStarted && w <= state.currentWeek);
    const isLive = isStarted && w === state.currentWeek;
    const wMatches = state.matchups
      .filter(m => m.week === w)
      .filter(m => activeGroup === "all" || String(m.battleGroupId) === String(activeGroup));
    const done = wMatches.filter(m => m.winner).length;
    return `
    <div class="card" style="${isLive ? 'border-color:rgba(16,185,129,0.5);' : ''}">
      <div class="card-header">
        <div>
          <h2>Week ${w} of 7 • Best of 3 (Bo3)</h2>
          <div class="card-sub">${isStarted ? (isLive ? "🟢 LIVE — Players can report Bo3 rounds in My Matchup." : "Open / Completed Week") : "⏳ Scheduled — Waiting for Admin to click Start Week " + w}</div>
        </div>
        <span class="badge ${isLive ? "b-green" : (isStarted ? "b-blue" : "b-amber")}">${done} / ${wMatches.length} Done</span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Group</th><th>Player 1</th><th>Player 2</th><th>Bo3 Rounds</th><th>Result</th><th>Steal / Protect</th></tr></thead>
        <tbody>${wMatches.map(m => {
          const bg = state.battleGroups.find(x => x.id === m.battleGroupId);
          const u1 = getUser(m.p1), u2 = getUser(m.p2);
          const gs = Array.isArray(m.games) ? m.games : [null, null, null];
          const roundsHtml = gs.map((gw, idx) => {
            if (!gw) return `<span class="badge b-blue" style="opacity:0.45;font-size:0.68rem;">R${idx+1}</span>`;
            const lbl = gw === m.p1 ? (u1 ? u1.username.slice(0, 6) : "P1") : (u2 ? u2.username.slice(0, 6) : "P2");
            return `<span class="badge b-green" style="font-size:0.68rem;">R${idx+1}: ${lbl}</span>`;
          }).join(" ");
          let stealHtml = "-";
          if (m.stealCompleted && m.stolenMon) {
            const stTag = m.stealReturned ? "Returned" : (m.stealDelivered ? `Active (Ret W${m.returnWeek})` : `Arrives W${m.deliverWeek}`);
            stealHtml = `<span class="mon-pill">${spriteImg(m.stolenMon, "sprite-sm")}${m.stolenMon}</span> <span class="badge b-purple" style="font-size:0.68rem;">${stTag}</span>`;
          } else if (m.winner) {
            stealHtml = m.needsLoserProtect
              ? `<span class="badge b-amber">🛡️ Waiting Protect</span>`
              : `<span class="badge b-blue">Pending Steal</span>`;
          }
          return `<tr>
            <td><span class="badge b-purple">${bg ? bg.name : "-"}</span></td>
            <td><strong>${u1 ? u1.username : "-"}</strong></td>
            <td><strong>${u2 ? u2.username : "-"}</strong></td>
            <td>${roundsHtml}</td>
            <td>${m.winner
              ? `<span class="badge b-green">${getUser(m.winner)?.username || "Winner"} (${m.score || "2-0"})</span>`
              : (isAdmin
                ? `<button class="btn btn-sm" onclick="setMatchWinner('${m.id}','${m.p1}','2-0')">${u1.username}</button> <button class="btn btn-sm btn-secondary" onclick="setMatchWinner('${m.id}','${m.p2}','2-0')">${u2.username}</button>`
                : `<span class="badge b-amber">Pending</span>`)}</td>
            <td>${stealHtml}</td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>
    </div>`;
  }).join("");
}

function renderMatchBox(m, stage, currentUser) {
  const isAdmin = currentUser && currentUser.role === "admin";
  const stageOpen = !state.playoffs?.stagesOpen || !!state.playoffs.stagesOpen[stage];
  const u1Obj = m.p1 ? getUser(m.p1) : null;
  const u2Obj = m.p2 ? getUser(m.p2) : null;
  const u1 = u1Obj ? u1Obj.username : "TBD";
  const u2 = u2Obj ? u2Obj.username : (stage === "qf" ? "Play-In Winner" : "TBD");
  const ok = isAdmin && stageOpen && m.p1 && m.p2 && !m.winner;
  const stealBadge = stage !== "final" && m.winner
    ? (m.stealCompleted && m.stolenMon
      ? `<div style="margin-top:6px;font-size:0.72rem;color:#c4b5fd;">🗡️ Perm Stole: <strong>${m.stolenMon}</strong></div>`
      : `<div style="margin-top:6px;font-size:0.72rem;color:#fcd34d;">${m.needsLoserProtect ? "🛡️ Waiting Loser Protect" : "⏳ Winner Perm Steal Pending"}</div>`)
    : "";
  return `<div class="match-card ${stage==='final'?'champ':''}" style="${!stageOpen ? 'opacity:0.65;' : ''}">
    <div class="match-label">${m.label} ${m.score ? `• ${m.score}` : (!stageOpen ? "• 🔒 Locked" : "• Bo3")}</div>
    <div class="match-team ${m.winner===m.p1&&m.p1?'win':!m.p1?'tbd':''}"><span>${u1}</span><div style="display:flex;gap:4px;">${ok?`<button class="btn btn-sm btn-success" onclick="setPlayoffWinner('${stage}','${m.id}','${m.p1}','2-0')">Win</button>`:""}${isAdmin&&m.p1?`<button class="btn btn-sm btn-danger" title="Remove" onclick="adminRemoveFromPlayoff('${stage}','${m.id}','${m.p1}')">×</button>`:""}</div></div>
    <div class="match-team ${m.winner===m.p2&&m.p2?'win':!m.p2?'tbd':''}"><span>${u2}</span><div style="display:flex;gap:4px;">${ok?`<button class="btn btn-sm btn-success" onclick="setPlayoffWinner('${stage}','${m.id}','${m.p2}','2-0')">Win</button>`:""}${isAdmin&&m.p2?`<button class="btn btn-sm btn-danger" title="Remove" onclick="adminRemoveFromPlayoff('${stage}','${m.id}','${m.p2}')">×</button>`:""}</div></div>
    ${stealBadge}
  </div>`;
}

export function viewPlayoffs(el, currentUser) {
  if (!state.playoffs) {
    el.innerHTML = `<div class="card">
      <h2>Top-12 Playoff Mind Map (After Round 7)</h2>
      <p class="card-sub">After 7 rounds: #1 seeds steal 1 permanent Pokémon from ranks #4–#8, while #2 vs #3 play Bo3 for a permanent steal. Play-In winners face #1 seeds in Quarterfinals (permanent steal), then Semifinals (permanent steal) → Grand Final → Champion.</p>
    </div>`;
    return;
  }
  const po = state.playoffs;
  const isAdmin = currentUser && currentUser.role === "admin";
  const stagesOpen = po.stagesOpen || { playIn: true, qf: true, sf: true, final: true };
  const seed1Steals = Array.isArray(po.seed1Steals) ? po.seed1Steals : [];

  const seed1Cards = seed1Steals.map(s => {
    const s1User = s.seed1Id ? getUser(s.seed1Id) : null;
    const canAct = !s.completed && s.seed1Id && (isAdmin || (currentUser && currentUser.id === s.seed1Id));
    const options = [];
    if (canAct) {
      (s.rank4to8Ids || []).forEach(pid => {
        const pu = getUser(pid);
        const pm = getMeta(pid);
        (pm.roster || []).forEach(r => {
          if (r && r.name) options.push({ pid, uname: pu ? pu.username : "Player", mon: r });
        });
      });
    }
    return `<div class="mindmap-node ${s.completed ? "done" : "active"}">
      <div style="font-size:0.72rem;color:var(--cyan);font-weight:700;text-transform:uppercase;">${s.groupName} • #1 Seed</div>
      <div style="display:flex;align-items:center;gap:10px;margin:6px 0;">${s1User ? trainerAvatarImg(s1User, "trainer-md") : ""}<div style="font-size:1rem;font-weight:800;">👑 ${s1User ? s1User.username : "TBD"}</div></div>
      ${s.completed
        ? `<div class="badge b-green" style="margin-top:4px;">🗡️ Perm Stole ${s.stolenMon} (from ${s.stolenFromName})</div>`
        : canAct
          ? `<div style="margin-top:8px;display:flex;flex-direction:column;gap:6px;">
              <select id="seed1StealSel_${s.groupId}" style="width:100%;padding:6px 8px;border-radius:8px;background:rgba(15,23,42,0.9);border:1px solid rgba(148,163,184,0.3);color:#f8fafc;font-size:0.8rem;">
                <option value="">— Steal 1 mon from Ranks #4–#8 —</option>
                ${options.map(o => `<option value="${o.pid}::${o.mon.name}">${o.mon.name} (${o.mon.points}p) — from ${o.uname}</option>`).join("")}
              </select>
              ${!isAdmin ? `<input id="seed1StealPass_${s.groupId}" type="password" placeholder="Your password" style="padding:6px 8px;font-size:0.8rem;" />` : ""}
              <button class="btn btn-success btn-sm" onclick="doPlayoffSeed1Steal(${s.groupId})">🗡️ Claim Permanent Steal</button>
            </div>`
          : `<div class="card-sub" style="font-size:0.76rem;">Waiting for #1 seed to steal 1 mon from ranks #4–#8</div>`}
    </div>`;
  }).join("");

  el.innerHTML = `
    ${po.champion ? `<div class="card" style="text-align:center;border-color:rgba(245,158,11,0.65);background:linear-gradient(135deg,rgba(245,158,11,0.2),rgba(10,15,28,0.95));"><span class="badge b-amber">Season 1 League Champion</span><div style="display:flex;justify-content:center;align-items:center;gap:14px;margin-top:10px;">${trainerAvatarImg(getUser(po.champion), "trainer-lg")}<h2 style="font-size:2rem;margin:0;">🏆 ${getUser(po.champion)?.username || "Champion"}</h2></div></div>` : ""}

    <div class="card">
      <div class="card-header">
        <div>
          <h2>🧠 Post-Round-7 Playoff Mind Map</h2>
          <div class="card-sub">Flow: 4 Battle Groups → #1 Seed Steal (from #4–#8) &amp; #2 vs #3 Play-In (Perm Steal) → Quarterfinals (Perm Steal) → Semifinals (Perm Steal) → Grand Final → Champion.</div>
        </div>
        <span class="badge b-purple">Permanent Steals Active</span>
      </div>

      ${seed1Steals.length ? `<div style="margin-bottom:18px;">
        <div class="bracket-col-title" style="margin-bottom:10px;">👑 #1 Seed Bonus Steal (Pick Any 1 Pokémon from Ranks #4 – #8 • Permanent)</div>
        <div class="grid-4">${seed1Cards}</div>
      </div>` : ""}

      <div class="mindmap-wrap">
        <div class="bracket-grid">
          <div class="bracket-col">
            <div class="bracket-col-title">1. Play-In (#2 vs #3 • Perm Steal)</div>
            ${po.playIn.map(m => renderMatchBox(m, "playIn", currentUser)).join("")}
          </div>
          <div class="bracket-col">
            <div class="bracket-col-title">2. Quarterfinals (#1 vs W • ${stagesOpen.qf ? "LIVE" : "LOCKED"})</div>
            ${po.qf.map(m => renderMatchBox(m, "qf", currentUser)).join("")}
          </div>
          <div class="bracket-col">
            <div class="bracket-col-title">3. Semifinals (Perm Steal • ${stagesOpen.sf ? "LIVE" : "LOCKED"})</div>
            ${po.sf.map(m => renderMatchBox(m, "sf", currentUser)).join("")}
          </div>
          <div class="bracket-col">
            <div class="bracket-col-title">4. Grand Final (${stagesOpen.final ? "LIVE" : "LOCKED"})</div>
            ${renderMatchBox(po.final, "final", currentUser)}
          </div>
        </div>
      </div>
    </div>`;
}

function renderPlayerHeroBanner(currentUser) {
  const u = getUser(currentUser.id) || currentUser;
  const m = getMeta(currentUser.id);
  const g = m.draftGroupId ? state.draftGroups.find(x => x.id === m.draftGroupId) : null;
  const bg = m.battleGroupId ? state.battleGroups.find(x => x.id === m.battleGroupId) : null;
  const roster = Array.isArray(m.roster) ? m.roster : [];
  const topShowcase = [...roster].sort((a, b) => (Number(b.points) || 0) - (Number(a.points) || 0)).slice(0, 4);
  const budPct = Math.min(100, Math.round(((Number(m.pointsSpent) || 0) / BUDGET) * 100));

  return `
    <div class="player-hero">
      <div class="player-hero-left">
        <div class="hero-avatar-wrap" onclick="openAvatarPickerModal()" title="Click to change your sprite">
          ${trainerAvatarImg(u, "trainer-xl")}
          <span class="hero-avatar-edit">🎭</span>
        </div>
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
            <span class="badge b-blue">${g ? g.name : "Unassigned"}</span>
            ${bg ? `<span class="badge b-purple">${bg.name}</span>` : ""}
            <span class="badge b-green">${m.wins || 0}W – ${m.losses || 0}L</span>
          </div>
          <h1 class="display-font hero-name">${u.username}</h1>
          <div class="hero-stats-row">
            <div class="hero-stat-pill"><span>Roster</span><strong>${roster.length} / ${ROSTER_SLOTS}</strong></div>
            <div class="hero-stat-pill"><span>Budget</span><strong>${BUDGET - (m.pointsSpent || 0)} pts left</strong></div>
            <div class="hero-stat-pill"><span>Snake</span><strong>${m.orderNo ? `#${m.orderNo}` : "—"}</strong></div>
          </div>
          <div class="hero-budget-bar"><span style="width:${budPct}%;"></span></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
            <button class="btn btn-purple btn-sm" onclick="openAvatarPickerModal()">🎭 Any Sprite / Pokémon</button>
            <button class="btn btn-primary btn-sm" onclick="switchTab('my_matchup')">⚔️ My Matchup (Bo3)</button>
            <button class="btn btn-secondary btn-sm" onclick="switchTab('my_roster')">📦 My 15 Slots</button>
          </div>
        </div>
      </div>
      ${topShowcase.length ? `
        <div class="player-hero-showcase">
          <div class="showcase-label">ACE SQUAD PREVIEW</div>
          <div class="showcase-mons">
            ${topShowcase.map(r => `
              <div class="showcase-mon-chip" title="${r.name} (${r.points} pts)">
                ${spriteImg(r.name, "sprite-lg")}
                <span>${r.name}</span>
              </div>
            `).join("")}
          </div>
        </div>` : ""}
    </div>`;
}

export function viewPlayerDraft(el, currentUser) {
  const m = getMeta(currentUser.id);
  if (!m.draftGroupId) {
    el.innerHTML = `<div class="card"><h2>Waiting for Draft Pool Draw</h2><p class="card-sub">Registered: ${getPlayers().length} / 32 players.</p></div>`;
    return;
  }
  const g = state.draftGroups.find(x => x.id === m.draftGroupId);
  const _pdSkipCnt = getPendingSkippedPlayers(g).length;
  const _isCatchUpPool = g.draftStarted && !g.draftComplete && g.snakeDone && _pdSkipCnt > 0;
  const turn = g.draftStarted && !g.draftComplete && !g.snakeDone && g.pickIndex >= 0 ? getSnakeTurn(g.draftOrder, g.pickIndex) : null;
  const isMine = turn && turn.playerId === currentUser.id;
  el.innerHTML = `
    ${renderPlayerHeroBanner(currentUser)}
    <div class="grid-4">
      <div class="kpi"><div class="kpi-label">Draft Pool</div><div class="kpi-val">${g.name}</div></div>
      <div class="kpi"><div class="kpi-label">Snake Order</div><div class="kpi-val">#${m.orderNo}</div></div>
      <div class="kpi"><div class="kpi-label">Drafted</div><div class="kpi-val">${m.roster.length} <span style="font-size:1rem;color:var(--text-dim);">/ 10</span></div><div class="kpi-bar"><span style="width:${m.roster.length*10}%;"></span></div></div>
      <div class="kpi"><div class="kpi-label">Budget Left</div><div class="kpi-val">${BUDGET-m.pointsSpent} <span style="font-size:1rem;color:var(--text-dim);">pts</span></div><div class="kpi-bar"><span style="width:${BUDGET-m.pointsSpent}%;"></span></div></div>
    </div>
    ${turn?`<div class="timer-banner"><div><div class="card-sub">Round ${turn.round} • ${m.roster.length===0?'1st pick: 6 hrs':'Later picks: 2 hrs'}</div><div style="font-size:1.25rem;font-weight:800;">${isMine?'⚡ IT IS YOUR TURN TO DRAFT':(getUser(turn.playerId)?.username || 'Player')+' is picking...'}</div></div><div class="timer-clock" ${g.draftPaused?'':`data-deadline="${g.deadline}"`}>${g.draftPaused?'PAUSED ' + fmtTime(g.pausedRemainingMs||0):fmtTime(g.deadline-Date.now())}</div></div>`:`<div class="card" style="${_isCatchUpPool?'border-color:rgba(245,158,11,0.45);':''}"><div class="card-sub">${g.draftComplete ? (_pdSkipCnt > 0 ? `🔒 Draft rounds ended — ${_pdSkipCnt} skipped player(s) can still claim their owed Pokémon below!` : '🔒 This draft pool is closed — all eligible players have finished drafting! Check your roster.') : (_isCatchUpPool ? `⏳ Regular rounds ended! Pool stays open until ${_pdSkipCnt} skipped player(s) claim their owed Pokémon.` : 'Waiting for Admin to start the draft.')}</div></div>`}

    ${isMine?`<div class="card"><div class="card-header"><h2>Make Your Draft Pick</h2><span class="badge b-green"><span class="live-dot" style="background:#34d399;box-shadow:0 0 8px #34d399;"></span> YOUR TURN</span></div><div class="grid-2"><div class="form-group" style="margin:0;"><label>Pokémon Name</label><input id="pickName" list="monList" placeholder="Type Pokémon name..." oninput="previewPick()" /><datalist id="monList">${(() => { const _taken = getDraftedInPool(g.id); return POKEMON_POOL.filter(p => !_taken.has(p.name.toLowerCase())).map(p=>`<option value="${p.name}">${p.points} pts • ${p.types}</option>`).join(""); })()}</datalist></div><div class="form-group" style="margin:0;"><label>Confirm Password</label><input id="pickPass" type="password" placeholder="Enter your password" /></div></div><div id="pickPreview"></div><button class="btn btn-success" style="margin-top:14px;" onclick="submitPick()">Confirm Selection</button></div>`:""}

    ${(() => {
      const _mm = getMeta(currentUser.id);
      const _owed = _mm.missedPicks || 0;
      const _canClaim = g.draftStarted && !g.draftPaused && _owed > 0 && canPlayerDraftMore(g.id, currentUser.id);
      if (!_canClaim) return "";
      const _taken = getDraftedInPool(g.id);
      const _opts = POKEMON_POOL.filter(p => !_taken.has(p.name.toLowerCase())).map(p => `<option value="${p.name}">${p.points} pts • ${p.types}</option>`).join("");
      const _qBest = (Array.isArray(_mm.queue) ? _mm.queue : [])
        .map(n => String(n || "").replace(/[’`]/g, "'").replace(/\s+/g, " ").trim())
        .map(n => POKEMON_POOL.find(p => p.name.toLowerCase() === n.toLowerCase()))
        .find(p => p && !_taken.has(p.name.toLowerCase()) && (Number(_mm.pointsSpent) || 0) + p.points <= BUDGET);
      return `<div class="card" style="border:1px solid rgba(139,92,246,0.45);"><div class="card-header"><h2>Catch-Up Missed Turn Pick</h2><span class="badge b-purple">${_owed} missed pick${_owed>1?"s":""} available (pick anytime)</span></div><div class="card-sub" style="margin-bottom:12px;">You missed ${_owed} turn${_owed>1?"s":""}. Pick your Pokémon right now${g.snakeDone || g.draftComplete ? " so the pool can finish closing." : " without waiting for your next turn."}</div><div class="grid-2"><div class="form-group" style="margin:0;"><label>Pokémon Name</label><input id="missedPickName" list="missedMonList" placeholder="Type Pokémon name..." oninput="previewMissedPick()" /><datalist id="missedMonList">${_opts}</datalist></div><div class="form-group" style="margin:0;"><label>Confirm Password</label><input id="missedPickPass" type="password" placeholder="Enter your password" /></div></div><div id="missedPickPreview"></div><div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;"><button class="btn btn-purple" onclick="submitMissedPick()">Claim Missed Pick</button>${_qBest ? `<button class="btn btn-success" onclick="claimMissedPickFromQueue()">⚡ Claim #1 Queue (${_qBest.name} • ${_qBest.points}p)</button>` : ""}</div></div>`;
    })()}
    ${renderSkippedPlayersBanner(g.id, false)}
    <div class="card queue-card">
      <div class="card-header">
        <div>
          <h2>My Draft Queue (Max 15 Slots)</h2>
          <div class="card-sub">When your turn timer starts, your #1 queued Pokémon is auto-drafted immediately with no password needed. Remaining queued Pokémon stay in place and taken ones vanish automatically.</div>
        </div>
        <span class="badge b-purple mono">${((m.queue || []).filter(n => { const s = String(n || "").replace(/[’`]/g, "'").replace(/\s+/g, " ").trim().toLowerCase(); return s && !getDraftedInPool(g.id).has(s); })).length} / 15</span>
      </div>
      <div class="queue-add-row">
        <input id="queueInput" list="queueMonList" placeholder="Search & add Pokémon to queue..." onkeydown="if(event.key==='Enter'){event.preventDefault();addToQueue();}" />
        <datalist id="queueMonList">${(() => {
          const _taken = getDraftedInPool(g.id);
          const _inQ = new Set((m.queue || []).map(x => String(x || "").trim().toLowerCase()).filter(Boolean));
          return POKEMON_POOL.filter(p => !_taken.has(p.name.toLowerCase()) && !_inQ.has(p.name.toLowerCase()))
            .map(p => `<option value="${p.name}">${p.points} pts • ${p.types}</option>`).join("");
        })()}</datalist>
        <button class="btn btn-success btn-sm" onclick="addToQueue()">+ Add to Queue</button>
      </div>
      <div class="queue-list">
        ${(() => {
          const _taken = getDraftedInPool(g.id);
          const q = (m.queue || []).map(n => String(n || "").replace(/[’`]/g, "'").replace(/\s+/g, " ").trim()).filter(n => n && !_taken.has(n.toLowerCase()));
          if (!q.length) return `<div style="padding:14px;text-align:center;color:var(--text-dim);font-size:0.86rem;">Your queue is empty. Add up to 15 backup Pokémon in priority order.</div>`;
          return q.map((name, i) => {
            const pObj = POKEMON_POOL.find(x => x.name.toLowerCase() === name.toLowerCase());
            const pts = pObj ? pObj.points : "?";
            return `
              <div class="queue-row ${i === 0 ? "queue-top" : ""}">
                <span class="queue-rank">#${i + 1}</span>
                <div class="queue-mon-info">
                  ${spriteImg(name, "sprite-sm")}
                  <span class="queue-mon-name">${name}</span>
                  <span class="badge ${i === 0 ? "b-green" : "b-blue"} mono">${pts}p</span>
                  ${i === 0 ? `<span class="badge b-green" style="font-size:0.65rem;">NEXT UP</span>` : ""}
                </div>
                <div class="queue-actions">
                  <button class="btn btn-secondary btn-sm" ${i === 0 ? "disabled" : ""} onclick="moveQueueItem(${i}, -1)" title="Move up">▲</button>
                  <button class="btn btn-secondary btn-sm" ${i === q.length - 1 ? "disabled" : ""} onclick="moveQueueItem(${i}, 1)" title="Move down">▼</button>
                  <button class="btn btn-danger btn-sm" onclick="removeFromQueue(${i})" title="Remove">✕</button>
                </div>
              </div>
            `;
          }).join("");
        })()}
      </div>
    </div>
    <div class="card" style="margin-top:18px;">
      <div class="card-header">
        <div>
          <h2>Account Password Reset</h2>
          <div class="card-sub">No old password needed. Enter a new password (min 6 chars) to use for signing in, picks, drops, claims, and trades.</div>
        </div>
      </div>
      <div class="grid-2" style="margin-bottom:12px;">
        <div class="form-group" style="margin:0;"><label>New Password (min 6)</label><input id="myNewPass" type="password" placeholder="Enter new password" /></div>
        <div class="form-group" style="margin:0;"><label>Confirm New Password</label><input id="myNewPassConfirm" type="password" placeholder="Re-enter new password" /></div>
      </div>
      <button class="btn btn-primary btn-sm" onclick="resetMyPassword()">Reset My Password</button>
    </div>`;
}

export function viewPlayerRoster(el, currentUser) {
  const m = getMeta(currentUser.id);
  el.innerHTML = `<div class="card"><div class="card-header"><div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">${trainerAvatarImg(getUser(currentUser.id) || currentUser, "trainer-xl")}<div><h2>${currentUser.username}'s 15-Slot Roster</h2><div class="card-sub">Draft 8–10 Pokémon (max 100 pts). Extra slots hold stolen Pokémon.</div></div></div><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;"><button class="btn btn-purple btn-sm" onclick="openAvatarPickerModal()">🎭 Change Trainer Sprite</button><span class="badge b-blue mono">${m.pointsSpent} / 100 PTS</span></div></div><div class="roster-grid">${Array.from({length:ROSTER_SLOTS},(_,i)=>m.roster[i]?`<div class="roster-slot ${monTierClass(m.roster[i].points)}"><div class="slot-idx">Slot ${i+1}</div><div class="holo-pedestal">${spriteImg(m.roster[i].name,"sprite-lg")}<span class="pedestal-ring"></span></div><div class="slot-name">${m.roster[i].name}</div><span class="badge b-blue">${m.roster[i].points} pts</span>${m.roster[i].borrowedFrom ? `<span class="badge b-purple" style="margin-top:4px;font-size:0.65rem;">Borrowed • Ret W${m.roster[i].returnWeek}</span>` : (m.roster[i].permanentStealFrom ? `<span class="badge b-amber" style="margin-top:4px;font-size:0.65rem;">Perm Steal</span>` : "")}<div style="margin-top:8px;">${renderTypes(m.roster[i].types)}</div></div>`:`<div class="roster-slot empty">Slot ${i+1}<br>Empty</div>`).join("")}</div></div>
  <div class="card" style="margin-top:18px;">
    <div class="card-header">
      <div>
        <h2>Account Password Reset</h2>
        <div class="card-sub">Change your password anytime. Your new password works immediately for signing in, picks, drops, claims, and trades.</div>
      </div>
    </div>
    <div class="grid-2" style="margin-bottom:12px;">
      <div class="form-group" style="margin:0;"><label>New Password (min 6)</label><input id="myNewPass" type="password" placeholder="Enter new password" /></div>
      <div class="form-group" style="margin:0;"><label>Confirm New Password</label><input id="myNewPassConfirm" type="password" placeholder="Re-enter new password" /></div>
    </div>
    <button class="btn btn-primary btn-sm" onclick="resetMyPassword()">Update My Password</button>
  </div>`;
}

function _renderBo3AndStealCard(m, currentUser, isPlayoff = false, stage = null) {
  const oppId = m.p1 === currentUser.id ? m.p2 : m.p1;
  const opp = oppId ? getUser(oppId) : null;
  const oppM = oppId ? getMeta(oppId) : { roster: [] };
  const myM = getMeta(currentUser.id);
  const won = m.winner === currentUser.id;
  const lost = m.winner && m.winner !== currentUser.id;
  const gs = Array.isArray(m.games) ? m.games : [null, null, null];
  const myWins = gs.filter(x => x === currentUser.id).length;
  const oppWins = gs.filter(x => x === oppId).length;
  const stageOpen = isPlayoff
    ? (!state.playoffs?.stagesOpen || !!state.playoffs.stagesOpen[stage])
    : ((Array.isArray(state.startedWeeks) && state.startedWeeks.includes(m.week)) || (state.seasonStarted && m.week <= state.currentWeek));
  const canReport = !m.winner && stageOpen && !!oppId;

  const loserId = m.winner ? (m.p1 === m.winner ? m.p2 : m.p1) : null;
  const loserStealInfo = loserId ? getStealableRosterInfo(loserId, m.protectedMon) : null;
  const oppPreviewInfo = oppId ? getStealableRosterInfo(oppId, m.protectedMon) : null;

  const canSteal = won && (!isPlayoff || stage !== "final") && !m.stealCompleted && loserStealInfo && !loserStealInfo.needsProtect && loserStealInfo.stealableMons.length > 0;
  const canProtect = lost && (!isPlayoff || stage !== "final") && !m.stealCompleted && loserStealInfo && loserStealInfo.needsProtect;

  const bg = !isPlayoff ? state.battleGroups.find(x => x.id === m.battleGroupId) : null;
  const titleTxt = isPlayoff ? `${m.label} vs ${opp ? opp.username : "TBD"}` : `Week ${m.week} vs ${opp ? opp.username : "TBD"}`;
  const subTxt = isPlayoff
    ? `Playoffs • Best of 3 (Bo3) • ${stage === "final" ? "Grand Final" : "Winner steals 1 Pokémon PERMANENTLY"}`
    : `${bg ? bg.name : ""} • Best of 3 (Bo3) • Series: ${myWins}–${oppWins}`;

  const myAce = Array.isArray(myM.roster) && myM.roster.length
    ? [...myM.roster].sort((a, b) => (Number(b.points) || 0) - (Number(a.points) || 0))[0]
    : null;
  const oppAce = Array.isArray(oppM.roster) && oppM.roster.length
    ? [...oppM.roster].sort((a, b) => (Number(b.points) || 0) - (Number(a.points) || 0))[0]
    : null;
  const orbsHtml = [0, 1, 2].map(idx => {
    const gw = gs[idx];
    const cls = !gw ? "orb-idle" : (gw === currentUser.id ? "orb-win" : "orb-loss");
    return `<span class="bo3-orb ${cls}" title="Round ${idx + 1}">R${idx + 1}</span>`;
  }).join("");

  return `<div class="card matchup-card-3d" style="${canReport ? 'border-color:rgba(16,185,129,0.55);' : ''}">
    <div class="vs-arena">
      <div class="vs-floor-3d" aria-hidden="true"></div>
      <div class="vs-side">
        <div class="vs-avatar-stack">
          ${trainerAvatarImg(getUser(currentUser.id) || currentUser, "trainer-xl")}
          ${myAce ? `<div class="vs-ace-badge" title="Ace: ${myAce.name}">${spriteImg(myAce.name, "sprite-sm")}</div>` : ""}
        </div>
        <div>
          <div class="vs-tag">YOU</div>
          <div class="vs-name">${currentUser.username}</div>
          <div class="vs-score mono">${myWins}</div>
        </div>
      </div>
      <div class="vs-center">
        <div class="vs-emblem display-font">VS</div>
        <div class="bo3-orbs">${orbsHtml}</div>
        <span class="badge ${!m.winner ? (canReport ? 'b-green' : 'b-blue') : (won ? 'b-green' : 'b-red')}">${!m.winner ? (canReport ? `LIVE • Bo3` : 'UPCOMING') : (won ? `VICTORY (${m.score || '2-0'})` : `DEFEAT (${m.score || '2-0'})`)}</span>
        <div class="card-sub" style="font-size:0.74rem;margin-top:2px;">${titleTxt}</div>
      </div>
      <div class="vs-side vs-side-right">
        <div style="text-align:right;">
          <div class="vs-tag">OPPONENT</div>
          <div class="vs-name">${opp ? opp.username : "TBD"}</div>
          <div class="vs-score mono">${oppWins}</div>
        </div>
        <div class="vs-avatar-stack">
          ${opp ? trainerAvatarImg(opp, "trainer-xl") : `<span class="trainer-avatar trainer-xl">?</span>`}
          ${oppAce ? `<div class="vs-ace-badge vs-ace-right" title="Ace: ${oppAce.name}">${spriteImg(oppAce.name, "sprite-sm")}</div>` : ""}
        </div>
      </div>
    </div>
    <div class="card-sub" style="margin-bottom:10px;">${subTxt}</div>

    ${opp ? `<div style="margin-bottom:12px;">
      <div style="font-size:0.74rem;color:var(--text-dim);text-transform:uppercase;font-weight:700;margin-bottom:6px;">${opp.username}'s Roster ${oppPreviewInfo && oppPreviewInfo.activeProtected ? `• 🛡️ Protected: ${oppPreviewInfo.activeProtected} (${oppPreviewInfo.maxPts}p)` : (oppPreviewInfo && oppPreviewInfo.topMons.length >= 2 ? `• 🛡️ ${oppPreviewInfo.topMons.length} Tied Highest (${oppPreviewInfo.maxPts}p — Loser Protects 1)` : "")}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${(oppM.roster || []).map(r => {
          const isProt = oppPreviewInfo && oppPreviewInfo.activeProtected && r.name.toLowerCase() === oppPreviewInfo.activeProtected.toLowerCase();
          return `<span class="mon-pill" style="${isProt ? 'border-color:rgba(245,158,11,0.7);background:rgba(245,158,11,0.14);' : ''}">${spriteImg(r.name, "sprite-sm")}${r.name} <span style="color:var(--cyan);">${r.points}p</span>${isProt ? ' 🛡️' : ''}${r.borrowedFrom ? ' <span style="font-size:0.65rem;color:#c4b5fd;">(Loan)</span>' : ''}</span>`;
        }).join("") || '<span class="card-sub">Empty roster</span>'}
      </div>
    </div>` : ""}

    ${canReport ? `
      <div class="report-box" style="flex-direction:column;align-items:stretch;gap:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <div style="font-size:0.78rem;font-weight:700;color:var(--cyan);text-transform:uppercase;">Best of 3 — Click Win or Lose per Round (First to 2 Wins!)</div>
          <input id="repPass_${m.id}" type="password" placeholder="Enter your password first" style="max-width:240px;padding:7px 10px;" />
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;">
          ${[0, 1, 2].map(idx => {
            const gw = gs[idx];
            const disabledR3 = idx === 2 && (myWins >= 2 || oppWins >= 2);
            const rStatus = !gw ? "Not Played" : (gw === currentUser.id ? "✅ You Won" : "❌ You Lost");
            const fnCall = isPlayoff ? `reportPlayoffBo3Game('${stage}','${m.id}',${idx}` : `reportBo3Game('${m.id}',${idx}`;
            return `<div style="padding:10px 12px;border-radius:10px;background:rgba(15,23,42,0.85);border:1px solid ${gw === currentUser.id ? 'rgba(16,185,129,0.5)' : (gw ? 'rgba(244,63,94,0.45)' : 'rgba(148,163,184,0.22)')};">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                <strong style="font-size:0.84rem;">Round ${idx + 1}</strong>
                <span style="font-size:0.72rem;color:var(--text-dim);">${rStatus}</span>
              </div>
              <div style="display:flex;gap:6px;">
                <button class="btn btn-success btn-sm" style="flex:1;" ${disabledR3 ? "disabled" : ""} onclick="${fnCall},'win')">Win</button>
                <button class="btn btn-danger btn-sm" style="flex:1;" ${disabledR3 ? "disabled" : ""} onclick="${fnCall},'loss')">Lose</button>
              </div>
            </div>`;
          }).join("")}
        </div>
      </div>` : (!m.winner ? `<div class="card-sub" style="padding:8px 0;">⏳ Waiting for Admin to start ${isPlayoff ? stage.toUpperCase() : `Week ${m.week}`}.</div>` : "")}

    ${canProtect ? `
      <div style="margin-top:12px;padding:16px;border-radius:12px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.55);">
        <h3 class="display-font" style="font-size:1rem;color:#fde68a;margin-bottom:8px;">🛡️ Protect 1 Highest-Value Pokémon (${loserStealInfo.maxPts} pts)</h3>
        <div class="card-sub" style="margin-bottom:10px;">You have ${loserStealInfo.topMons.length} Pokémon tied for your highest value (${loserStealInfo.maxPts} pts). Choose <strong>1</strong> to protect — the other(s) will be stealable.</div>
        <div class="grid-2">
          <div class="form-group" style="margin:0;"><label>Choose 1 to Protect</label><select id="protSel_${m.id}">${loserStealInfo.topMons.map(r => `<option value="${r.name}">${r.name} (${r.points} pts)</option>`).join("")}</select></div>
          <div class="form-group" style="margin:0;"><label>Confirm Password</label><input id="protPass_${m.id}" type="password" placeholder="Enter your password" /></div>
        </div>
        <button class="btn btn-warning" style="margin-top:10px;" onclick="protectHighestMon('${m.id}',${isPlayoff ? "true" : "false"},${stage ? `'${stage}'` : "null"})">🛡️ Confirm Protect</button>
      </div>` : ""}

    ${won && !m.stealCompleted && loserStealInfo && loserStealInfo.needsProtect ? `
      <div style="margin-top:12px;padding:12px 14px;border-radius:10px;background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.4);color:#fde68a;font-size:0.84rem;">
        ⏳ Waiting for <strong>${opp ? opp.username : "opponent"}</strong> to protect 1 of their ${loserStealInfo.topMons.length} tied highest-value (${loserStealInfo.maxPts}p) Pokémon before you select your steal.
      </div>` : ""}

    ${canSteal ? `
      <div style="margin-top:12px;padding:16px;border-radius:12px;background:rgba(6,10,20,0.85);border:1px solid rgba(167,139,250,0.5);">
        <h3 class="display-font" style="font-size:1rem;color:#ddd6fe;margin-bottom:6px;">🗡️ Winner Steal — Choose 1 Opponent Pokémon ${isPlayoff ? "(PERMANENT)" : `(Arrives Week ${m.week + 1} • Returns Week ${m.week + 2})`}</h3>
        <div class="card-sub" style="margin-bottom:10px;">🛡️ Protected (cannot steal): <strong>${loserStealInfo.activeProtected || "None"}</strong> (${loserStealInfo.maxPts} pts).</div>
        <div class="grid-2">
          <div class="form-group" style="margin:0;"><label>Choose Pokémon to Steal</label><select id="stSel_${m.id}">${loserStealInfo.stealableMons.map(r => `<option value="${r.name}">${r.name} (${r.points} pts)</option>`).join("")}</select></div>
          <div class="form-group" style="margin:0;"><label>Confirm Password</label><input id="stPass_${m.id}" type="password" placeholder="Enter your password" /></div>
        </div>
        <button class="btn btn-purple" style="margin-top:10px;" onclick="${isPlayoff ? `doPlayoffMatchSteal('${stage}','${m.id}')` : `doSteal('${m.id}','${oppId}')`}">🗡️ Confirm ${isPlayoff ? "Permanent " : ""}Steal</button>
      </div>` : ""}

    ${m.stealCompleted && m.stolenMon ? `
      <div style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <span class="badge b-purple">🗡️ Stolen: ${m.stolenMon}</span>
        ${!isPlayoff ? `<span class="badge b-blue">${m.stealReturned ? "Returned to owner" : (m.stealDelivered ? `Active on winner's roster • Returns Week ${m.returnWeek}` : `Will arrive when Week ${m.deliverWeek} starts • Returns Week ${m.returnWeek}`)}</span>` : `<span class="badge b-amber">Permanent Playoff Steal</span>`}
      </div>` : ""}
  </div>`;
}

export function viewPlayerMatchup(el, currentUser) {
  const myM = getMeta(currentUser.id);
  const ms = state.matchups.filter(x => x.p1 === currentUser.id || x.p2 === currentUser.id).sort((a, b) => a.week - b.week);

  // Collect active Playoff matches for this player too
  const playoffBlocks = [];
  if (state.playoffs) {
    const po = state.playoffs;
    ["playIn", "qf", "sf"].forEach(st => {
      (po[st] || []).forEach(pm => {
        if (pm.p1 === currentUser.id || pm.p2 === currentUser.id) {
          playoffBlocks.push(_renderBo3AndStealCard(pm, currentUser, true, st));
        }
      });
    });
    if (po.final && (po.final.p1 === currentUser.id || po.final.p2 === currentUser.id)) {
      playoffBlocks.push(_renderBo3AndStealCard(po.final, currentUser, true, "final"));
    }
  }

  // Show active borrowed mons & pending incoming steals banner
  const borrowedNow = (myM.roster || []).filter(r => r && r.borrowedFrom);
  const pendingIn = state.matchups.filter(m => m.stealPending && !m.stealDelivered && m.stealTo === currentUser.id);
  const loanBanner = (borrowedNow.length || pendingIn.length) ? `
    <div class="card" style="border-color:rgba(168,85,247,0.45);">
      <div class="card-header"><h2>🗡️ My Stolen / Borrowed Pokémon Status</h2></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${borrowedNow.map(r => `<span class="badge b-purple">Active Loan: ${r.name} (from ${r.borrowedFromName} • Returns Week ${r.returnWeek})</span>`).join("")}
        ${pendingIn.map(m => `<span class="badge b-blue">Incoming: ${m.stolenMon} (Arrives Week ${m.deliverWeek} • Returns Week ${m.returnWeek})</span>`).join("")}
      </div>
    </div>` : "";

  if (!ms.length && !playoffBlocks.length) {
    el.innerHTML = `<div class="card"><div class="card-sub">No matchups created yet. Once Admin creates and starts Week 1, your Best-of-3 match screen will appear here.</div></div>`;
    return;
  }

  el.innerHTML = loanBanner + playoffBlocks.join("") + ms.map(m => _renderBo3AndStealCard(m, currentUser, false, null)).join("");
}

let _activePoolUser = null;

export function viewPool(el, currentUser) {
  if (currentUser !== undefined) _activePoolUser = currentUser;
  const m = _activePoolUser && _activePoolUser.role !== "admin" ? getMeta(_activePoolUser.id) : null;
  const poolId = m && m.draftGroupId ? m.draftGroupId : null;
  const taken = poolId ? getDraftedInPool(poolId) : new Set();
  const availCount = POKEMON_POOL.filter(p => !taken.has(p.name.toLowerCase())).length;
  const subtitle = poolId
    ? `<div class="card-sub">Showing ${availCount} available Pokémon for ${poolId === 1 ? "Pool A" : "Pool B"} (already picked Pokémon are hidden).</div>`
    : `<div class="card-sub">All ${POKEMON_POOL.length} Pokémon in the draft pool.</div>`;
  el.innerHTML = `<div class="card"><div class="card-header"><div><h2>Pokémon Pool (${availCount} Available)</h2>${subtitle}</div></div><div class="grid-2" style="margin-bottom:14px;"><input id="pSearch" placeholder="Search name or type..." oninput="renderPoolRows()" /><select id="pTier" onchange="renderPoolRows()"><option value="">All Point Tiers (1–20)</option>${Array.from({length:20},(_,i)=>20-i).map(p=>`<option value="${p}">${p} pts</option>`).join("")}</select></div><div class="table-wrap" style="max-height:580px;overflow-y:auto;"><table><thead><tr><th>Pokémon</th><th>Points</th><th>Types</th></tr></thead><tbody id="poolRows"></tbody></table></div></div>`;
  renderPoolRows();
}

export function renderPoolRows() {
  const q = (document.getElementById("pSearch")?.value || "").toLowerCase();
  const t = document.getElementById("pTier")?.value || "";
  const m = _activePoolUser && _activePoolUser.role !== "admin" ? getMeta(_activePoolUser.id) : null;
  const poolId = m && m.draftGroupId ? m.draftGroupId : null;
  const taken = poolId ? getDraftedInPool(poolId) : new Set();
  document.getElementById("poolRows").innerHTML = POKEMON_POOL
    .filter(p => !taken.has(p.name.toLowerCase()))
    .filter(p => (!t || String(p.points) === t) && (!q || p.name.toLowerCase().includes(q) || p.types.toLowerCase().includes(q)))
    .map(p => `<tr><td><div class="mon-cell">${_activePoolUser && _activePoolUser.role === "admin" ? "" : spriteImg(p.name)}<strong>${p.name}</strong></div></td><td><span class="badge b-blue mono">${p.points} pts</span></td><td>${renderTypes(p.types)}</td></tr>`)
    .join("");
}
export function viewAllPlayerNames(el) {
  const ps = getPlayers();
  const specs = getSpectators();
  const unassigned = ps.filter(p => !getMeta(p.id).draftGroupId);
  el.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2>Draft Players (${ps.length})</h2>
          <div class="card-sub">Players inside Pool A or Pool B are protected. Unassigned accounts can be converted to Spectators without touching any draft data.</div>
        </div>
        ${unassigned.length ? `<button class="btn btn-purple btn-sm" onclick="adminConvertUnassignedToSpectators()">👁️ Convert All Unassigned (${unassigned.length})</button>` : `<span class="badge b-green">All in Draft</span>`}
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px;">
        ${ps.map(p => {
          const gid = getMeta(p.id).draftGroupId;
          const tag = gid ? (gid === 1 ? "Pool A" : "Pool B") : "Unassigned";
          return `<div style="padding:10px 12px;border-radius:10px;background:rgba(15,23,42,0.75);border:1px solid rgba(148,163,184,0.2);text-align:center;">
            <div style="display:flex;justify-content:center;margin-bottom:6px;">${trainerAvatarImg(p, "trainer-md")}</div><div style="font-weight:700;font-size:0.95rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${p.username}</div>
            <div style="margin-top:6px;display:flex;justify-content:center;gap:6px;align-items:center;flex-wrap:wrap;">
              <span class="badge ${gid ? "b-blue" : "b-amber"}" style="font-size:0.7rem;">${tag}</span>
              ${!gid ? `<button class="btn btn-purple btn-sm" style="padding:2px 8px;font-size:0.7rem;" onclick="adminSetUserRole('${p.id}', 'spectator')">Make Spectator</button>` : ""}
            </div>
          </div>`;
        }).join("") || `<div style="grid-column:1/-1;text-align:center;color:var(--text-dim);padding:20px;">No players registered yet.</div>`}
      </div>
    </div>
    <div class="card" style="margin-top:18px;">
      <div class="card-header">
        <div>
          <h2>Spectators (${specs.length})</h2>
          <div class="card-sub">Read-only accounts who can view Draft Boards, Players Picks, Leaderboards, Schedule, Playoffs, Trades, and Pokémon Pool.</div>
        </div>
        <span class="badge b-purple">View Only</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px;">
        ${specs.map(s => `<div style="padding:10px 12px;border-radius:10px;background:rgba(88,28,135,0.22);border:1px solid rgba(168,85,247,0.35);text-align:center;">
          <div style="display:flex;justify-content:center;margin-bottom:6px;">${trainerAvatarImg(s, "trainer-md")}</div><div style="font-weight:700;font-size:0.95rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${s.username}</div>
          <div style="margin-top:6px;display:flex;justify-content:center;gap:6px;align-items:center;">
            <span class="badge b-purple" style="font-size:0.7rem;">Spectator</span>
            <button class="btn btn-secondary btn-sm" style="padding:2px 8px;font-size:0.7rem;" onclick="adminSetUserRole('${s.id}', 'player')">Make Player</button>
          </div>
        </div>`).join("") || `<div style="grid-column:1/-1;text-align:center;color:var(--text-dim);padding:16px;">No spectators yet.</div>`}
      </div>
    </div>`;
}

function renderDiscordProfileCard(currentUser) {
  const u = getUser(currentUser.id) || currentUser;
  const du = u.discordUsername || "";
  const id = u.discordUid || "";
  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2>Discord Ping Settings (Optional)</h2>
          <div class="card-sub">Add your Discord username &amp; User ID so you get pinged in your pool channel when your draft timer starts.</div>
        </div>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:end;">
        <div class="form-group" style="margin:0;flex:1;min-width:180px;">
          <label>Discord Username</label>
          <input id="profDiscordUser" placeholder="e.g. trainer_red" value="${du.replace(/"/g, '&quot;')}" />
        </div>
        <div class="form-group" style="margin:0;flex:1;min-width:180px;">
          <label>Discord User ID (UID)</label>
          <input id="profDiscordUid" placeholder="18-digit ID (Developer Mode)" value="${id.replace(/"/g, '&quot;')}" />
        </div>
        <button class="btn btn-success" onclick="saveMyDiscordProfile()">Save Discord Info</button>
      </div>
    </div>`;
}

export function viewDiscordPings(el, currentUser) {
  el.innerHTML = renderDiscordProfileCard(currentUser);
}

let _picksPoolFilter = "all";
let _picksSearchQuery = "";

export function setPlayersPicksFilter(pool) {
  _picksPoolFilter = pool;
  renderPlayersPicksCards();
}

export function onPlayersPicksSearch(val) {
  _picksSearchQuery = (val || "").trim().toLowerCase();
  renderPlayersPicksCards();
}

export function viewPlayersPicks(el) {
  el.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2>Players Picks (All 32 Rosters)</h2>
          <div class="card-sub">4 vertical × 8 horizontal grid (scroll right for all 32 players). Search by player name or filter by Pool A / Pool B.</div>
        </div>
        <div class="badge b-blue" id="picksCountBadge">0 players</div>
      </div>
      <div class="picks-toolbar">
        <input type="text" id="picksSearchInput" placeholder="Search player name..." value="${_picksSearchQuery.replace(/"/g, '&quot;')}" oninput="onPlayersPicksSearch(this.value)" />
        <div class="picks-filter-group">
          <button class="btn btn-sm ${_picksPoolFilter === 'all' ? '' : 'btn-secondary'}" data-pool-btn="all" onclick="setPlayersPicksFilter('all')">All (32)</button>
          <button class="btn btn-sm ${_picksPoolFilter === '1' ? '' : 'btn-secondary'}" data-pool-btn="1" onclick="setPlayersPicksFilter('1')">Pool A</button>
          <button class="btn btn-sm ${_picksPoolFilter === '2' ? '' : 'btn-secondary'}" data-pool-btn="2" onclick="setPlayersPicksFilter('2')">Pool B</button>
        </div>
      </div>
      <div class="picks-hscroll" id="picksHorizontalBoard"></div>
    </div>
  `;
  renderPlayersPicksCards();
}

export function renderPlayersPicksCards() {
  const board = document.getElementById("picksHorizontalBoard");
  if (!board) return;

  // Update active button state
  document.querySelectorAll("[data-pool-btn]").forEach(btn => {
    const isAct = btn.getAttribute("data-pool-btn") === _picksPoolFilter;
    btn.classList.toggle("btn-secondary", !isAct);
  });

  const players = getPlayers().slice();
  // Sort by pool (1, 2, null) then draft orderNo, then username
  players.sort((a, b) => {
    const ma = getMeta(a.id);
    const mb = getMeta(b.id);
    const pa = ma.draftGroupId || 99;
    const pb = mb.draftGroupId || 99;
    if (pa !== pb) return pa - pb;
    const oa = ma.orderNo || 999;
    const ob = mb.orderNo || 999;
    if (oa !== ob) return oa - ob;
    return (a.username || "").localeCompare(b.username || "");
  });

  const filtered = players.filter(p => {
    const m = getMeta(p.id);
    if (_picksPoolFilter !== "all" && String(m.draftGroupId || "") !== _picksPoolFilter) {
      return false;
    }
    if (_picksSearchQuery && !(p.username || "").toLowerCase().includes(_picksSearchQuery)) {
      return false;
    }
    return true;
  });

  const badge = document.getElementById("picksCountBadge");
  if (badge) badge.textContent = `${filtered.length} player${filtered.length === 1 ? "" : "s"}`;

  if (filtered.length === 0) {
    board.innerHTML = `<div style="padding:20px;color:var(--text-dim,#94a3b8);">No players match your search / pool filter.</div>`;
    return;
  }

  board.innerHTML = filtered.map(p => {
    const m = getMeta(p.id);
    const poolLabel = m.draftGroupId === 1 ? "Pool A" : (m.draftGroupId === 2 ? "Pool B" : "Unassigned");
    const poolClass = m.draftGroupId === 1 ? "b-blue" : (m.draftGroupId === 2 ? "b-amber" : "b-gray");
    const roster = Array.isArray(m.roster) ? m.roster : [];
    const monRows = roster.length > 0
      ? roster.map(r => `
          <div class="picks-mon-row" title="${r.name}">
            ${spriteImg(r.name, "sprite-sm")}
            <span class="mon-name">${r.name}</span>
            <span class="mon-pts mono">${r.points}p</span>
          </div>
        `).join("")
      : `<div style="padding:12px 6px;font-size:0.82rem;color:var(--text-dim,#94a3b8);text-align:center;">No picks yet</div>`;
    return `
      <div class="picks-col">
        <div class="picks-col-head">
          <span class="picks-col-name" title="${p.username}">${m.orderNo ? `#${m.orderNo} ` : ""}${p.username}</span>
          <span class="badge ${poolClass}">${poolLabel}</span>
        </div>
        <div class="picks-col-meta mono">
          <span>${roster.length}/${ROSTER_SLOTS} mons</span>
          <span>${m.pointsSpent || 0}/100 pts</span>
        </div>
        <div class="picks-mon-list">
          ${monRows}
        </div>
      </div>
    `;
  }).join("");
}


function _fmtTradeTime(ts) {
  if (!ts) return "-";
  try {
    return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch { return "-"; }
}

function _renderTradeHistoryTable(list) {
  if (!list.length) return `<div class="card-sub" style="padding:12px 0;">No completed trades yet.</div>`;
  return `<div class="table-wrap"><table>
    <thead><tr><th>Time</th><th>Type</th><th>Details</th><th>Budget Impact</th></tr></thead>
    <tbody>${list.map(h => {
      if (h.type === "finish") {
        return `<tr>
          <td style="font-size:0.78rem;color:var(--text-dim);">${_fmtTradeTime(h.ts)}</td>
          <td><span class="badge b-red">🔒 Finished</span> <span style="font-size:0.75rem;color:var(--text-dim);">${h.poolName || ""}</span></td>
          <td><strong>${h.playerName}</strong> permanently locked their Trade page</td>
          <td class="mono" style="font-size:0.8rem;">${h.rosterCount}/${MAX_PICK_MONS} mons • ${h.pointsSpent}/${BUDGET} pts</td>
        </tr>`;
      }
      if (h.type === "drop") {
        return `<tr>
          <td style="font-size:0.78rem;color:var(--text-dim);">${_fmtTradeTime(h.ts)}</td>
          <td><span class="badge b-amber">Drop</span> <span style="font-size:0.75rem;color:var(--text-dim);">${h.poolName || ""}</span></td>
          <td><strong>${h.playerName}</strong> released <strong>${h.outMon}</strong> (${h.outPts}p) → Free-Agent Pool</td>
          <td class="mono" style="font-size:0.8rem;">${h.oldSpent}→${h.newSpent}/100 <span class="badge b-green">+${h.outPts}p freed</span></td>
        </tr>`;
      }
      if (h.type === "claim") {
        return `<tr>
          <td style="font-size:0.78rem;color:var(--text-dim);">${_fmtTradeTime(h.ts)}</td>
          <td><span class="badge b-green">Claim ${h.fcfsSeq ? "#" + h.fcfsSeq : "FCFS"}</span> <span style="font-size:0.75rem;color:var(--text-dim);">${h.poolName || ""}</span></td>
          <td><strong>${h.playerName}</strong> claimed <strong>${h.inMon}</strong> (${h.inPts}p) from Free-Agent Pool</td>
          <td class="mono" style="font-size:0.8rem;">${h.oldSpent}→${h.newSpent}/100 <span class="badge b-amber">-${h.inPts}p used</span></td>
        </tr>`;
      }
      if (h.type === "bench") {
        const diff = h.outPts - h.inPts;
        const deltaBadge = diff === 0 ? `<span class="badge b-blue">±0p</span>` : (diff > 0 ? `<span class="badge b-green">+${diff}p freed</span>` : `<span class="badge b-amber">-${Math.abs(diff)}p used</span>`);
        return `<tr>
          <td style="font-size:0.78rem;color:var(--text-dim);">${_fmtTradeTime(h.ts)}</td>
          <td><span class="badge b-blue">Bench</span> <span style="font-size:0.75rem;color:var(--text-dim);">${h.poolName || ""}</span></td>
          <td><strong>${h.playerName}</strong>: ${h.outMon} (${h.outPts}p) → <strong>${h.inMon}</strong> (${h.inPts}p)</td>
          <td class="mono" style="font-size:0.8rem;">${h.oldSpent}→${h.newSpent}/100 ${deltaBadge}</td>
        </tr>`;
      }
      const fDiff = h.givePts - h.wantPts;
      const tDiff = h.wantPts - h.givePts;
      const fmtD = (d) => d === 0 ? "±0p" : (d > 0 ? `+${d}p` : `-${Math.abs(d)}p`);
      return `<tr>
        <td style="font-size:0.78rem;color:var(--text-dim);">${_fmtTradeTime(h.ts)}</td>
        <td><span class="badge b-purple">Player</span></td>
        <td><strong>${h.fromName}</strong> (${h.giveMon} ${h.givePts}p) ⇄ <strong>${h.toName}</strong> (${h.wantMon} ${h.wantPts}p)</td>
        <td class="mono" style="font-size:0.78rem;">${h.fromName}: ${h.fromOldSpent}→${h.fromNewSpent} (${fmtD(fDiff)})<br>${h.toName}: ${h.toOldSpent}→${h.toNewSpent} (${fmtD(tDiff)})</td>
      </tr>`;
    }).join("")}</tbody>
  </table></div>`;
}


let _faFilter = "all";
let _faSearch = "";

export function setFreeAgentFilter(mode, currentUser) {
  _faFilter = mode || "all";
  ["all", "affordable", "dropped"].forEach(k => {
    const b = document.getElementById(`faFilt_${k}`);
    if (b) b.className = "btn btn-sm " + (_faFilter === k ? "btn-success" : "btn-secondary");
  });
  renderFreeAgentRows(currentUser);
}

export function onFreeAgentSearch(val, currentUser) {
  _faSearch = String(val || "");
  renderFreeAgentRows(currentUser);
}

export function renderFreeAgentRows(currentUser) {
  const tbody = document.getElementById("faPoolTbody");
  if (!tbody || !currentUser || currentUser.role === "admin") return;
  const elig = getPlayerTradeEligibility(currentUser.id);
  const g = elig.g;
  if (!g) { tbody.innerHTML = ""; return; }
  const takenSet = getDraftedInPool(g.id);
  const droppedMap = new Map();
  if (Array.isArray(g.recentlyDropped)) {
    g.recentlyDropped.forEach(d => {
      const k = String(d.name || "").toLowerCase();
      if (k && !droppedMap.has(k) && !takenSet.has(k)) droppedMap.set(k, d);
    });
  }
  const q = _faSearch.trim().toLowerCase();
  const list = POKEMON_POOL
    .filter(p => !takenSet.has(p.name.toLowerCase()))
    .filter(p => !q || p.name.toLowerCase().includes(q) || p.types.toLowerCase().includes(q))
    .filter(p => {
      if (_faFilter === "affordable") return p.points <= elig.budgetLeft;
      if (_faFilter === "dropped") return droppedMap.has(p.name.toLowerCase());
      return true;
    })
    .sort((a, b) => {
      const ad = droppedMap.has(a.name.toLowerCase()) ? 1 : 0;
      const bd = droppedMap.has(b.name.toLowerCase()) ? 1 : 0;
      if (bd !== ad) return bd - ad;
      return b.points - a.points || a.name.localeCompare(b.name);
    });
  const countEl = document.getElementById("faPoolCount");
  if (countEl) countEl.textContent = `${list.length} shown`;
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;color:var(--text-dim);padding:16px;">No free agents match your filter.</td></tr>`;
    return;
  }
  const canPickAny = elig.canTrade && elig.rosterCount < MAX_PICK_MONS;
  tbody.innerHTML = list.slice(0, 120).map(p => {
    const drop = droppedMap.get(p.name.toLowerCase());
    const affordable = p.points <= elig.budgetLeft;
    const safeName = p.name.replace(/'/g, "\\'");
    return `<tr>
      <td><div style="display:flex;align-items:center;gap:8px;">${spriteImg(p.name, "sprite-sm")}<strong>${p.name}</strong>${drop ? `<span class="badge b-amber" style="font-size:0.65rem;">DROPPED by ${drop.byName}</span>` : ""}</div></td>
      <td class="mono"><span class="badge ${affordable ? "b-green" : "b-blue"}">${p.points}p</span></td>
      <td>${renderTypes(p.types)}</td>
      <td>${canPickAny && affordable ? `<button class="btn btn-success btn-sm" onclick="selectFreeAgentForClaim('${safeName}')">Claim</button>` : `<span style="font-size:0.75rem;color:var(--text-dim);">${!elig.canTrade ? "Locked" : (elig.rosterCount >= MAX_PICK_MONS ? "Drop 1st" : "Need pts")}</span>`}</td>
    </tr>`;
  }).join("");
}


let _admTradeStatus = "all"; // all | ready | completed | incomplete | allowed | finished
let _admTradePool = "all";   // all | 1 | 2
let _admTradeSearch = "";
const _admTradeSelected = new Set();
let _admHistType = "all";    // all | bench | drop | claim | player | finish
let _admHistSearch = "";

function _getAdminTradeRows(players, minCostCache = {}) {
  return players.map(u => ({ user: u, elig: getPlayerTradeEligibility(u.id, minCostCache) }))
    .sort((a, b) => {
      const rank = (e) => {
        if (e.tradesFinished) return 4;
        if (e.allRulesPassed && !e.adminGranted && !e.canTrade) return 0; // Ready to Grant first!
        if (e.allRulesPassed && !e.adminGranted) return 1;
        if (e.canTrade) return 2;
        return 3;
      };
      const ra = rank(a.elig), rb = rank(b.elig);
      if (ra !== rb) return ra - rb;
      if (b.elig.rulesPassedCount !== a.elig.rulesPassedCount) return b.elig.rulesPassedCount - a.elig.rulesPassedCount;
      return (a.elig.poolId || 99) - (b.elig.poolId || 99) || a.user.username.localeCompare(b.user.username);
    });
}

function _matchAdminStatus(elig, status) {
  if (status === "ready") return elig.allRulesPassed && !elig.adminGranted && !elig.tradesFinished;
  if (status === "completed") return elig.allRulesPassed;
  if (status === "incomplete") return !elig.allRulesPassed && !elig.tradesFinished;
  if (status === "allowed") return !elig.tradesFinished && elig.canTrade;
  if (status === "finished") return elig.tradesFinished;
  return true;
}

function _matchAdminPool(elig, pool) {
  if (pool === "1" || pool === 1) return elig.poolId === 1;
  if (pool === "2" || pool === 2) return elig.poolId === 2;
  return true;
}

export function getAdminTradeShownCompletedIds() {
  const players = getPlayers();
  const minCostCache = {};
  const q = _admTradeSearch.trim().toLowerCase();
  return _getAdminTradeRows(players, minCostCache)
    .filter(({ user, elig }) => _matchAdminPool(elig, _admTradePool))
    .filter(({ user, elig }) => _matchAdminStatus(elig, _admTradeStatus))
    .filter(({ user }) => !q || user.username.toLowerCase().includes(q))
    .filter(({ elig }) => elig.allRulesPassed && !elig.adminGranted && !elig.tradesFinished)
    .map(({ user }) => user.id);
}

export function getAdminTradeSelectedIds() {
  return Array.from(_admTradeSelected);
}

export function clearAdminTradeSelection() {
  _admTradeSelected.clear();
  renderAdminTradeRows();
}

export function setAdminTradeStatusFilter(status) {
  _admTradeStatus = status || "all";
  renderAdminTradeRows();
}

export function setAdminTradePoolFilter(pool) {
  _admTradePool = pool || "all";
  renderAdminTradeRows();
}

export function onAdminTradeSearch(val) {
  _admTradeSearch = String(val || "");
  renderAdminTradeRows();
}

export function toggleAdminTradeSelect(uid, checked) {
  if (checked) _admTradeSelected.add(uid);
  else _admTradeSelected.delete(uid);
  renderAdminTradeRows();
}

export function toggleAdminTradeSelectAllShown(checked) {
  const players = getPlayers();
  const minCostCache = {};
  const q = _admTradeSearch.trim().toLowerCase();
  const shownGrantable = _getAdminTradeRows(players, minCostCache)
    .filter(({ elig }) => _matchAdminPool(elig, _admTradePool))
    .filter(({ elig }) => _matchAdminStatus(elig, _admTradeStatus))
    .filter(({ user }) => !q || user.username.toLowerCase().includes(q))
    .filter(({ elig }) => !elig.tradesFinished && !elig.adminGranted)
    .map(({ user }) => user.id);
  shownGrantable.forEach(id => {
    if (checked) _admTradeSelected.add(id);
    else _admTradeSelected.delete(id);
  });
  renderAdminTradeRows();
}

export function setAdminTradeHistFilter(type) {
  _admHistType = type || "all";
  renderAdminTradeHistoryRows();
}

export function onAdminTradeHistSearch(val) {
  _admHistSearch = String(val || "");
  renderAdminTradeHistoryRows();
}

export function renderAdminTradeHistoryRows() {
  const wrap = document.getElementById("admTradeHistWrap");
  if (!wrap) return;
  const tradeHistory = Array.isArray(state.tradeHistory) ? state.tradeHistory : [];
  const q = _admHistSearch.trim().toLowerCase();
  const filtered = tradeHistory.filter(h => {
    if (_admHistType !== "all" && h.type !== _admHistType) return false;
    if (!q) return true;
    const hay = [
      h.playerName, h.fromName, h.toName, h.poolName,
      h.outMon, h.inMon, h.giveMon, h.wantMon
    ].filter(Boolean).join(" ").toLowerCase();
    return hay.includes(q);
  });
  ["all", "bench", "drop", "claim", "player", "finish"].forEach(k => {
    const b = document.getElementById(`admHistFilt_${k}`);
    if (b) b.className = "btn btn-sm " + (_admHistType === k ? "btn-success" : "btn-secondary");
  });
  const countEl = document.getElementById("admHistCount");
  if (countEl) countEl.textContent = `${filtered.length} / ${tradeHistory.length}`;
  wrap.innerHTML = _renderTradeHistoryTable(filtered);
}

export function renderAdminTradeRows() {
  const tbody = document.getElementById("admTradeTbody");
  if (!tbody) return;
  const players = getPlayers();
  const minCostCache = {};
  const allRows = _getAdminTradeRows(players, minCostCache);

  // Drop stale selected IDs that are now finished, granted, or removed
  const validGrantableIds = new Set(
    allRows.filter(({ elig }) => !elig.tradesFinished && !elig.adminGranted).map(({ user }) => user.id)
  );
  Array.from(_admTradeSelected).forEach(id => {
    if (!validGrantableIds.has(id)) _admTradeSelected.delete(id);
  });

  // Pool-scoped counts for status pills
  const poolRows = allRows.filter(({ elig }) => _matchAdminPool(elig, _admTradePool));
  const poolCounts = {
    all: poolRows.length,
    ready: poolRows.filter(({ elig }) => _matchAdminStatus(elig, "ready")).length,
    completed: poolRows.filter(({ elig }) => _matchAdminStatus(elig, "completed")).length,
    incomplete: poolRows.filter(({ elig }) => _matchAdminStatus(elig, "incomplete")).length,
    allowed: poolRows.filter(({ elig }) => _matchAdminStatus(elig, "allowed")).length,
    finished: poolRows.filter(({ elig }) => _matchAdminStatus(elig, "finished")).length
  };
  const globalReady = allRows.filter(({ elig }) => _matchAdminStatus(elig, "ready")).length;
  const allPoolsCount = allRows.length;
  const poolACount = allRows.filter(({ elig }) => elig.poolId === 1).length;
  const poolBCount = allRows.filter(({ elig }) => elig.poolId === 2).length;

  // Update pool filter button styles & labels
  const poolBtnMap = {
    all: `All Pools (${allPoolsCount})`,
    "1": `Pool A (${poolACount})`,
    "2": `Pool B (${poolBCount})`
  };
  Object.entries(poolBtnMap).forEach(([k, label]) => {
    const b = document.getElementById(`admPoolFilt_${k}`);
    if (b) {
      b.className = "btn btn-sm " + (String(_admTradePool) === k ? "btn-purple" : "btn-secondary");
      b.textContent = label;
    }
  });

  // Update status filter button styles & labels
  const statusBtnMap = {
    all: { label: `All (${poolCounts.all})`, active: "btn-success" },
    ready: { label: `Ready to Grant (${poolCounts.ready})`, active: "btn-warning" },
    completed: { label: `Completed 3/3 (${poolCounts.completed})`, active: "btn-success" },
    incomplete: { label: `Incomplete (${poolCounts.incomplete})`, active: "btn-danger" },
    allowed: { label: `Allowed (${poolCounts.allowed})`, active: "btn-success" },
    finished: { label: `Finished (${poolCounts.finished})`, active: "btn-danger" }
  };
  Object.entries(statusBtnMap).forEach(([k, cfg]) => {
    const b = document.getElementById(`admStatFilt_${k}`);
    if (b) {
      b.className = "btn btn-sm " + (_admTradeStatus === k ? cfg.active : "btn-secondary");
      b.textContent = cfg.label;
    }
  });

  const q = _admTradeSearch.trim().toLowerCase();
  const filtered = poolRows
    .filter(({ elig }) => _matchAdminStatus(elig, _admTradeStatus))
    .filter(({ user }) => !q || user.username.toLowerCase().includes(q));

  const shownCompletedUngranted = filtered.filter(({ elig }) => elig.allRulesPassed && !elig.adminGranted && !elig.tradesFinished);
  const shownGrantable = filtered.filter(({ elig }) => !elig.tradesFinished && !elig.adminGranted);
  const selectedCount = _admTradeSelected.size;

  const shownCountEl = document.getElementById("admTradeShownCount");
  if (shownCountEl) shownCountEl.textContent = `${filtered.length} shown`;

  const grantAllTopBtn = document.getElementById("admGrantAllTopBtn");
  if (grantAllTopBtn) {
    grantAllTopBtn.textContent = `✅ Grant All Completed 3/3 (${globalReady})`;
    grantAllTopBtn.disabled = globalReady === 0;
  }

  const grantShownBtn = document.getElementById("admGrantShownBtn");
  if (grantShownBtn) {
    grantShownBtn.textContent = `✅ Grant Shown Completed (${shownCompletedUngranted.length})`;
    grantShownBtn.disabled = shownCompletedUngranted.length === 0;
  }

  const grantSelBtn = document.getElementById("admGrantSelectedBtn");
  if (grantSelBtn) {
    grantSelBtn.textContent = `✅ Grant Selected (${selectedCount})`;
    grantSelBtn.disabled = selectedCount === 0;
  }

  const clearSelBtn = document.getElementById("admClearSelBtn");
  if (clearSelBtn) {
    clearSelBtn.style.display = selectedCount > 0 ? "inline-flex" : "none";
  }

  const selectAllChk = document.getElementById("admTradeSelectAllChk");
  if (selectAllChk) {
    const checkedShown = shownGrantable.filter(({ user }) => _admTradeSelected.has(user.id)).length;
    selectAllChk.disabled = shownGrantable.length === 0;
    selectAllChk.checked = shownGrantable.length > 0 && checkedShown === shownGrantable.length;
    selectAllChk.indeterminate = checkedShown > 0 && checkedShown < shownGrantable.length;
  }

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;color:var(--text-dim);padding:20px;">No players match this filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(({ user, elig }) => {
    const bNote = elig.pointsSpent >= BUDGET ? "Full" : (elig.budgetComplete ? "Maxed" : `${elig.budgetLeft}p left`);
    const canCheck = !elig.tradesFinished && !elig.adminGranted;
    const isChecked = canCheck && _admTradeSelected.has(user.id);
    const isReady = elig.allRulesPassed && !elig.adminGranted && !elig.tradesFinished;
    const rowStyle = isReady ? ` style="background:rgba(245,158,11,0.08);"` : "";
    const accessBadge = elig.tradesFinished
      ? `<span class="badge b-red" title="Finished ${_fmtTradeTime(elig.tradesFinishedAt)}">🔒 Finished</span>`
      : elig.canTrade
        ? (elig.adminGranted ? '<span class="badge b-green">✅ Allowed</span>' : '<span class="badge b-purple">✅ Auto</span>')
        : (isReady ? '<span class="badge b-amber">⏳ Ready</span>' : '<span class="badge b-red">🔒 Locked</span>');

    return `<tr${rowStyle}>
      <td style="text-align:center;">${canCheck
        ? `<input type="checkbox" ${isChecked ? "checked" : ""} onchange="toggleAdminTradeSelect('${user.id}', this.checked)" aria-label="Select ${user.username}" style="cursor:pointer;width:15px;height:15px;" />`
        : `<span style="color:var(--text-dim);font-size:0.75rem;">—</span>`}</td>
      <td><strong>${user.username}</strong></td>
      <td>${elig.poolName} ${elig.poolClosed ? '<span class="badge b-green">✅ Closed</span>' : '<span class="badge b-amber">⏳ Open</span>'}</td>
      <td class="mono">${elig.pointsSpent}/${BUDGET} ${elig.budgetComplete ? '<span class="badge b-green">✅</span>' : `<span class="badge b-red">❌ ${bNote}</span>`}</td>
      <td class="mono">${elig.rosterCount}/${MAX_PICK_MONS} ${elig.rosterOk ? '<span class="badge b-green">✅</span>' : '<span class="badge b-red">❌</span>'}${elig.openBenchSlots > 0 ? ` <span class="badge b-amber">+${elig.openBenchSlots} open</span>` : ""}</td>
      <td><span class="badge ${elig.allRulesPassed ? "b-green" : "b-blue"}">${elig.rulesPassedCount}/3</span></td>
      <td class="mono">${elig.playerTradesLeft}/${MAX_PLAYER_TRADES}</td>
      <td class="mono">${elig.benchTradesUsed}</td>
      <td>${accessBadge}</td>
      <td><div style="display:flex;gap:6px;flex-wrap:wrap;">
        ${elig.tradesFinished
          ? `<button class="btn btn-secondary btn-sm" onclick="adminReopenPlayerTrades('${user.id}')">Reopen</button>`
          : (elig.adminGranted
            ? `<button class="btn btn-danger btn-sm" onclick="adminTogglePlayerTradeAccess('${user.id}', false)">Revoke</button>`
            : `<button class="btn btn-success btn-sm" onclick="adminTogglePlayerTradeAccess('${user.id}', true)">Grant Access</button>`)}
        ${elig.playerTradesUsed > 0 ? `<button class="btn btn-secondary btn-sm" onclick="adminResetPlayerTrades('${user.id}')">Reset P2P</button>` : ""}
      </div></td>
    </tr>`;
  }).join("");
}

export function viewTrades(el, currentUser) {
  const players = getPlayers();
  const minCostCache = {};
  const tradeRequests = Array.isArray(state.tradeRequests) ? state.tradeRequests : [];
  const tradeHistory = Array.isArray(state.tradeHistory) ? state.tradeHistory : [];
  const pendingReqs = tradeRequests.filter(r => r.status === "pending");

  // ================= ADMIN TRADES CONSOLE =================
  if (currentUser.role === "admin") {
    const rows = _getAdminTradeRows(players, minCostCache);
    const eligibleCount = rows.filter(r => r.elig.allRulesPassed).length;
    const readyCount = rows.filter(r => _matchAdminStatus(r.elig, "ready")).length;
    const accessCount = rows.filter(r => r.elig.canTrade).length;
    const finishedCount = rows.filter(r => r.elig.tradesFinished).length;

    el.innerHTML = `
      <div class="grid-4">
        <div class="kpi"><div class="kpi-label">Completed (3/3 Rules)</div><div class="kpi-val">${eligibleCount} <span style="font-size:1rem;color:var(--text-dim);">/ ${players.length}</span></div><div class="card-sub" style="color:${readyCount > 0 ? "#fcd34d" : "var(--text-dim)"};">${readyCount} waiting for grant</div></div>
        <div class="kpi"><div class="kpi-label">Access Granted</div><div class="kpi-val">${accessCount}</div><div class="card-sub">${finishedCount} finished &amp; locked</div></div>
        <div class="kpi"><div class="kpi-label">Pending Requests</div><div class="kpi-val">${pendingReqs.length}</div></div>
        <div class="kpi"><div class="kpi-label">Completed Trades</div><div class="kpi-val">${tradeHistory.length}</div></div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2>🔁 Admin — Trade Access Controls</h2>
            <div class="card-sub">3 Rules: (1) Budget Completed, (2) ${MIN_TRADE_MONS}–${MAX_PICK_MONS} Pokémon, (3) Pool Closed. Bench trades are unlimited; Player-to-Player trades are ${MAX_PLAYER_TRADES} each. Same-pool only (no cross-pool trades).</div>
          </div>
          <span class="badge ${state.tradesAutoAllowEligible ? "b-green" : "b-amber"}">${state.tradesAutoAllowEligible ? "AUTO-ALLOW: ON" : "APPROVAL REQUIRED"}</span>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button id="admGrantAllTopBtn" class="btn btn-success btn-sm" ${readyCount === 0 ? "disabled" : ""} onclick="adminGrantAllEligibleTrades()">✅ Grant All Completed 3/3 (${readyCount})</button>
          <button class="btn ${state.tradesAutoAllowEligible ? "btn-warning" : "btn-purple"} btn-sm" onclick="adminToggleTradesAutoAllow()">${state.tradesAutoAllowEligible ? "Switch to Manual Approval" : "Auto-Allow 3/3 Players"}</button>
          <button class="btn btn-danger btn-sm" onclick="adminRevokeAllTradeAccess()">🔒 Lock All Trades</button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2>Player Eligibility &amp; Access</h2>
            <div class="card-sub">Filter by pool or completion status. Grant a single player with the row button, check multiple players, or grant everyone who completed at once.</div>
          </div>
          <span id="admTradeShownCount" class="badge b-blue">${rows.length} shown</span>
        </div>

        <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:14px;">
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <input id="admTradeSearchInput" placeholder="Search player name..." oninput="onAdminTradeSearch(this.value)" style="max-width:240px;padding:7px 10px;border-radius:8px;background:rgba(15,23,42,0.9);border:1px solid rgba(148,163,184,0.28);color:#f8fafc;" />
            <button id="admPoolFilt_all" class="btn btn-sm btn-purple" onclick="setAdminTradePoolFilter('all')">All Pools</button>
            <button id="admPoolFilt_1" class="btn btn-sm btn-secondary" onclick="setAdminTradePoolFilter('1')">Pool A</button>
            <button id="admPoolFilt_2" class="btn btn-sm btn-secondary" onclick="setAdminTradePoolFilter('2')">Pool B</button>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button id="admStatFilt_all" class="btn btn-sm btn-success" onclick="setAdminTradeStatusFilter('all')">All</button>
            <button id="admStatFilt_ready" class="btn btn-sm btn-secondary" onclick="setAdminTradeStatusFilter('ready')">Ready to Grant</button>
            <button id="admStatFilt_completed" class="btn btn-sm btn-secondary" onclick="setAdminTradeStatusFilter('completed')">Completed 3/3</button>
            <button id="admStatFilt_incomplete" class="btn btn-sm btn-secondary" onclick="setAdminTradeStatusFilter('incomplete')">Incomplete</button>
            <button id="admStatFilt_allowed" class="btn btn-sm btn-secondary" onclick="setAdminTradeStatusFilter('allowed')">Allowed</button>
            <button id="admStatFilt_finished" class="btn btn-sm btn-secondary" onclick="setAdminTradeStatusFilter('finished')">Finished</button>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:10px 12px;border-radius:10px;background:rgba(15,23,42,0.6);border:1px solid rgba(148,163,184,0.18);">
            <button id="admGrantShownBtn" class="btn btn-success btn-sm" onclick="adminGrantShownCompletedTrades()">✅ Grant Shown Completed (0)</button>
            <button id="admGrantSelectedBtn" class="btn btn-purple btn-sm" disabled onclick="adminGrantSelectedTrades()">✅ Grant Selected (0)</button>
            <button id="admClearSelBtn" class="btn btn-secondary btn-sm" style="display:none;" onclick="clearAdminTradeSelection()">Clear Selection</button>
            <span class="card-sub" style="margin-left:auto;font-size:0.78rem;">Players who completed 3/3 and still need access are highlighted in amber.</span>
          </div>
        </div>

        <div class="table-wrap"><table>
          <thead><tr><th style="width:36px;text-align:center;"><input id="admTradeSelectAllChk" type="checkbox" onchange="toggleAdminTradeSelectAllShown(this.checked)" title="Select all shown ungranted players" style="cursor:pointer;width:15px;height:15px;" /></th><th>Player</th><th>Pool Closed?</th><th>Budget</th><th>Roster (8–10)</th><th>Rules</th><th>P2P Left</th><th>Bench</th><th>Access</th><th>Action</th></tr></thead>
          <tbody id="admTradeTbody"></tbody>
        </table></div>
      </div>

      <div class="card">
        <div class="card-header"><h2>Pending Player Trade Requests (${pendingReqs.length})</h2></div>
        ${pendingReqs.length ? `<div class="table-wrap"><table>
          <thead><tr><th>Sent</th><th>Pool</th><th>From</th><th>Gives</th><th>To</th><th>Wants</th><th>Action</th></tr></thead>
          <tbody>${pendingReqs.map(r => {
            const fp = getMeta(r.fromId).draftGroupId || r.fromPoolId || null;
            const tp = getMeta(r.toId).draftGroupId || r.toPoolId || null;
            const isCross = !fp || !tp || fp !== tp;
            const poolLabel = isCross
              ? `<span class="badge b-red">Cross-Pool (Blocked)</span>`
              : `<span class="badge b-blue">${fp === 1 ? "Pool A" : "Pool B"}</span>`;
            return `<tr>
              <td style="font-size:0.78rem;color:var(--text-dim);">${_fmtTradeTime(r.createdAt)}</td>
              <td>${poolLabel}</td>
              <td><strong>${r.fromName}</strong></td>
              <td>${r.giveMon} (${r.givePts}p)</td>
              <td><strong>${r.toName}</strong></td>
              <td>${r.wantMon} (${r.wantPts}p)</td>
              <td><button class="btn btn-danger btn-sm" onclick="cancelPlayerTrade('${r.id}')">Cancel</button></td>
            </tr>`;
          }).join("")}</tbody>
        </table></div>` : `<div class="card-sub">No pending trade requests.</div>`}
      </div>

      <div class="card">
        <div class="card-header">
          <h2>All Trade History</h2>
          <span id="admHistCount" class="badge b-blue">${tradeHistory.length} / ${tradeHistory.length}</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px;">
          <input id="admHistSearchInput" placeholder="Search player or Pokémon..." oninput="onAdminTradeHistSearch(this.value)" style="max-width:240px;padding:7px 10px;border-radius:8px;background:rgba(15,23,42,0.9);border:1px solid rgba(148,163,184,0.28);color:#f8fafc;" />
          <button id="admHistFilt_all" class="btn btn-sm btn-success" onclick="setAdminTradeHistFilter('all')">All</button>
          <button id="admHistFilt_bench" class="btn btn-sm btn-secondary" onclick="setAdminTradeHistFilter('bench')">Bench</button>
          <button id="admHistFilt_drop" class="btn btn-sm btn-secondary" onclick="setAdminTradeHistFilter('drop')">Drop</button>
          <button id="admHistFilt_claim" class="btn btn-sm btn-secondary" onclick="setAdminTradeHistFilter('claim')">Claim</button>
          <button id="admHistFilt_player" class="btn btn-sm btn-secondary" onclick="setAdminTradeHistFilter('player')">Player</button>
          <button id="admHistFilt_finish" class="btn btn-sm btn-secondary" onclick="setAdminTradeHistFilter('finish')">Finished</button>
        </div>
        <div id="admTradeHistWrap"></div>
      </div>`;
    const searchEl = document.getElementById("admTradeSearchInput");
    if (searchEl && _admTradeSearch) searchEl.value = _admTradeSearch;
    const histSearchEl = document.getElementById("admHistSearchInput");
    if (histSearchEl && _admHistSearch) histSearchEl.value = _admHistSearch;
    renderAdminTradeRows();
    renderAdminTradeHistoryRows();
    return;
  }

  // ================= SPECTATOR READ-ONLY TRADES VIEW =================
  if (currentUser.role === "spectator") {
    el.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2>🔁 Trades (Spectator View)</h2>
            <div class="card-sub">Read-only view of all pending requests and completed trades across Pool A and Pool B.</div>
          </div>
          <span class="badge b-purple">View Only</span>
        </div>
        <div class="grid-4" style="margin-top:12px;">
          <div class="kpi"><div class="kpi-label">Pending Requests</div><div class="kpi-val">${pendingReqs.length}</div></div>
          <div class="kpi"><div class="kpi-label">Completed Trades</div><div class="kpi-val">${tradeHistory.length}</div></div>
        </div>
      </div>
      <div class="card" style="margin-top:18px;">
        <div class="card-header"><h2>Pending Player Trade Requests (${pendingReqs.length})</h2></div>
        ${pendingReqs.length ? `<div class="table-wrap"><table>
          <thead><tr><th>Sent</th><th>Pool</th><th>From</th><th>Gives</th><th>To</th><th>Wants</th></tr></thead>
          <tbody>${pendingReqs.map(r => {
            const fp = getMeta(r.fromId).draftGroupId || r.fromPoolId || null;
            return `<tr>
              <td style="font-size:0.78rem;color:var(--text-dim);">${_fmtTradeTime(r.createdAt)}</td>
              <td><span class="badge b-blue">${fp === 1 ? "Pool A" : fp === 2 ? "Pool B" : "-"}</span></td>
              <td><strong>${r.fromName}</strong></td>
              <td>${r.giveMon} (${r.givePts}p)</td>
              <td><strong>${r.toName}</strong></td>
              <td>${r.wantMon} (${r.wantPts}p)</td>
            </tr>`;
          }).join("")}</tbody>
        </table></div>` : `<div class="card-sub">No pending trade requests.</div>`}
      </div>
      <div class="card" style="margin-top:18px;">
        <div class="card-header"><h2>Completed Trade History (${tradeHistory.length})</h2></div>
        ${_renderTradeHistoryTable(tradeHistory)}
      </div>`;
    return;
  }

  // ================= PLAYER TRADES VIEW =================
  const elig = getPlayerTradeEligibility(currentUser.id, minCostCache);
  if (elig.tradesFinished) {
    el.innerHTML = `<div class="card" style="text-align:center;border-color:rgba(244,63,94,0.45);padding:34px 20px;">
      <div style="font-size:2.2rem;margin-bottom:8px;">🔒</div>
      <h2 style="color:#fda4af;margin-bottom:8px;">You can't enter the Trade page again</h2>
      <p class="card-sub" style="max-width:460px;margin:0 auto;">You finished trading${elig.tradesFinishedAt ? ` on ${_fmtTradeTime(elig.tradesFinishedAt)}` : ""}. Your roster (${elig.rosterCount}/${MAX_PICK_MONS} Pokémon • ${elig.pointsSpent}/${BUDGET} pts spent) is permanently locked for trades.</p>
    </div>`;
    return;
  }
  const myM = getMeta(currentUser.id);
  const myRoster = Array.isArray(myM.roster) ? myM.roster : [];
  const g = elig.g;
  const takenSet = g ? getDraftedInPool(g.id) : new Set();
  const freeAgents = g
    ? POKEMON_POOL.filter(p => !takenSet.has(p.name.toLowerCase())).sort((a, b) => b.points - a.points || a.name.localeCompare(b.name))
    : [];
  const eligibleTargets = elig.poolId
    ? players
        .filter(p => p.id !== currentUser.id)
        .map(p => ({ user: p, e: getPlayerTradeEligibility(p.id, minCostCache) }))
        .filter(x => x.e.poolId === elig.poolId && x.e.canTrade && x.e.playerTradesLeft > 0)
    : [];

  const incoming = pendingReqs.filter(r => r.toId === currentUser.id);
  const outgoing = pendingReqs.filter(r => r.fromId === currentUser.id);
  const myHistory = tradeHistory.filter(h => h.playerId === currentUser.id || h.fromId === currentUser.id || h.toId === currentUser.id);

  el.innerHTML = `
    <div class="grid-4">
      <div class="kpi"><div class="kpi-label">Trade Access</div><div class="kpi-val" style="font-size:1.3rem;">${elig.canTrade ? '<span style="color:#6ee7b7;">✅ UNLOCKED</span>' : '<span style="color:#fda4af;">🔒 LOCKED</span>'}</div></div>
      <div class="kpi"><div class="kpi-label">Budget Left</div><div class="kpi-val">${elig.budgetLeft} <span style="font-size:1rem;color:var(--text-dim);">pts</span></div><div class="kpi-bar"><span style="width:${Math.min(100, elig.budgetLeft)}%;"></span></div></div>
      <div class="kpi"><div class="kpi-label">Roster Size</div><div class="kpi-val">${elig.rosterCount} <span style="font-size:1rem;color:var(--text-dim);">/ ${MAX_PICK_MONS}</span></div>${elig.openBenchSlots > 0 ? `<div class="card-sub" style="color:#fcd34d;">${elig.openBenchSlots} open slot${elig.openBenchSlots > 1 ? "s" : ""} from drop</div>` : ""}</div>
      <div class="kpi"><div class="kpi-label">Player Trades Left</div><div class="kpi-val">${elig.playerTradesLeft} <span style="font-size:1rem;color:var(--text-dim);">/ ${MAX_PLAYER_TRADES}</span></div><div class="card-sub">Bench trades: Unlimited (${elig.benchTradesUsed} used)</div></div>
    </div>

    <div class="card" style="border-color:${elig.canTrade ? "rgba(16,185,129,0.4)" : "rgba(245,158,11,0.4)"};">
      <div class="card-header">
        <div>
          <h2>Trade Eligibility — 3 Rules</h2>
          <div class="card-sub">${elig.canTrade ? "Your trade access is active! You can do unlimited Bench Trades and up to 3 Player-to-Player Trades within ${elig.poolName} only (no cross-pool trades)." : "Complete all 3 rules below and wait for Admin to grant trade access."}</div>
        </div>
        <span class="badge ${elig.canTrade ? "b-green" : "b-amber"}">${elig.rulesPassedCount}/3 Rules • ${elig.canTrade ? "ACCESS GRANTED" : "WAITING"}</span>
      </div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;">
        <div class="badge ${elig.budgetComplete ? "b-green" : "b-red"}" style="padding:8px 12px;font-size:0.82rem;">1. Budget Completed: ${elig.pointsSpent}/${BUDGET} pts ${elig.budgetComplete ? "✅" : "❌"}</div>
        <div class="badge ${elig.rosterOk ? "b-green" : "b-red"}" style="padding:8px 12px;font-size:0.82rem;">2. ${MIN_TRADE_MONS}–${MAX_PICK_MONS} Pokémon: ${elig.rosterCount} mons ${elig.rosterOk ? "✅" : "❌"}</div>
        <div class="badge ${elig.poolClosed ? "b-green" : "b-red"}" style="padding:8px 12px;font-size:0.82rem;">3. Pool Closed (${elig.poolName}): ${elig.poolClosed ? "✅" : "❌"}</div>
        <div class="badge ${elig.canTrade ? "b-green" : "b-amber"}" style="padding:8px 12px;font-size:0.82rem;">Admin Permission: ${elig.canTrade ? "✅ Granted" : "⏳ Pending"}</div>
      </div>
      <div style="margin-top:16px;padding-top:14px;border-top:1px solid rgba(148,163,184,0.18);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div class="card-sub">Done with all your trades? Click <strong>Finish Trade</strong> to lock your roster permanently (you can't enter the Trade page again).</div>
        <button class="btn btn-danger btn-sm" onclick="openFinishTradeModal()">🔒 Finish Trade</button>
      </div>
    </div>

    ${(incoming.length || outgoing.length) ? `<div class="card" style="border-color:rgba(56,189,248,0.4);">
      <div class="card-header"><h2>Pending Player Trade Requests</h2><span class="badge b-blue">${incoming.length} Incoming • ${outgoing.length} Outgoing</span></div>
      ${incoming.map(r => {
        const myNew = (elig.pointsSpent) - r.wantPts + r.givePts;
        const fM = getMeta(r.fromId);
        const fNew = (fM.pointsSpent || 0) - r.givePts + r.wantPts;
        const myDiff = r.wantPts - r.givePts;
        const fmtD = (d) => d === 0 ? "±0p" : (d > 0 ? `+${d}p freed` : `-${Math.abs(d)}p used`);
        const isCross = !elig.poolId || !fM.draftGroupId || elig.poolId !== fM.draftGroupId;
        return `<div style="padding:12px;margin-bottom:10px;border-radius:10px;background:rgba(15,23,42,0.85);border:1px solid ${isCross ? "rgba(244,63,94,0.45)" : "rgba(56,189,248,0.35)"};">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <div><strong>${r.fromName}</strong> offers <strong>${r.giveMon}</strong> (${r.givePts}p) ⇄ your <strong>${r.wantMon}</strong> (${r.wantPts}p)</div>
            <span class="badge ${isCross ? "b-red" : "b-blue"}">${isCross ? "Cross-Pool Blocked" : "Incoming"}</span>
          </div>
          ${isCross ? `<div style="font-size:0.8rem;color:#fda4af;margin-bottom:8px;">Cross-pool trades are disabled. Reject this request to clear it.</div>` : ""}
          <div style="font-size:0.8rem;color:var(--text-dim);margin-bottom:10px;">Your budget: ${elig.pointsSpent}→${myNew}/100 (${fmtD(myDiff)}) • ${r.fromName}: ${fM.pointsSpent || 0}→${fNew}/100</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <input id="tradeAcceptPass_${r.id}" type="password" placeholder="Enter your password to accept" style="max-width:240px;padding:7px 10px;border-radius:8px;background:rgba(15,23,42,0.9);border:1px solid rgba(148,163,184,0.3);color:#f8fafc;" />
            <button class="btn btn-success btn-sm" ${!isCross && elig.canTrade && elig.playerTradesLeft > 0 ? "" : "disabled"} onclick="acceptPlayerTrade('${r.id}')">Accept Trade</button>
            <button class="btn btn-danger btn-sm" onclick="rejectPlayerTrade('${r.id}')">Reject</button>
          </div>
        </div>`;
      }).join("")}
      ${outgoing.map(r => {
        const tM = getMeta(r.toId);
        const isCross = !elig.poolId || !tM.draftGroupId || elig.poolId !== tM.draftGroupId;
        return `<div style="padding:10px 12px;margin-bottom:8px;border-radius:10px;background:rgba(15,23,42,0.75);border:1px solid ${isCross ? "rgba(244,63,94,0.45)" : "rgba(148,163,184,0.25)"};display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
        <div><span class="badge ${isCross ? "b-red" : "b-amber"}">${isCross ? "Cross-Pool Blocked" : `Waiting for ${r.toName}`}</span> Your <strong>${r.giveMon}</strong> (${r.givePts}p) ⇄ ${r.toName}'s <strong>${r.wantMon}</strong> (${r.wantPts}p)</div>
        <button class="btn btn-secondary btn-sm" onclick="cancelPlayerTrade('${r.id}')">Cancel Request</button>
      </div>`;
      }).join("")}
    </div>` : ""}

    <div class="card" style="border-color:rgba(16,185,129,0.4);">
      <div class="card-header">
        <div>
          <h2>⚡ Free-Agent Pool — Drop &amp; Claim (First-Come, First-Served)</h2>
          <div class="card-sub">Drop a Pokémon into ${elig.poolName} to immediately free its points in your budget. Any replacement you claim is locked atomically — if two players want the same Pokémon, whoever submits first gets it and the other picks from the remaining pool.</div>
        </div>
        <span class="badge b-green">FCFS Priority</span>
      </div>
      ${elig.canTrade ? `
        <div class="grid-2">
          <div style="padding:14px;border-radius:10px;background:rgba(15,23,42,0.55);border:1px solid rgba(245,158,11,0.3);">
            <h3 style="margin:0 0 8px 0;font-size:1rem;">1. Drop Pokémon to Pool</h3>
            <div class="card-sub" style="margin-bottom:10px;">Releases your Pokémon back to the free-agent pool and frees up its exact points in your budget right away.</div>
            <div class="form-group"><label>Pokémon to Release</label>
              <select id="faDropSel" onchange="previewDropFreeAgent()" style="width:100%;padding:9px 10px;border-radius:8px;background:rgba(15,23,42,0.9);border:1px solid rgba(148,163,184,0.25);color:#f8fafc;">
                <option value="">— Choose Pokémon to drop —</option>
                ${myRoster.map(r => `<option value="${r.name}">${r.name} (${r.points} pts)</option>`).join("")}
              </select>
            </div>
            <div id="faDropPreview"></div>
            <div class="form-group" style="margin-top:10px;"><label>Confirm Your Password</label><input id="faDropPass" type="password" placeholder="Enter your password" /></div>
            <button id="faDropBtn" class="btn btn-warning btn-block" disabled onclick="submitDropFreeAgent()">Drop to Free-Agent Pool</button>
          </div>
          <div style="padding:14px;border-radius:10px;background:rgba(15,23,42,0.55);border:1px solid rgba(16,185,129,0.3);">
            <h3 style="margin:0 0 8px 0;font-size:1rem;">2. Claim Replacement Pokémon</h3>
            <div class="card-sub" style="margin-bottom:10px;">Budget left: <strong>${elig.budgetLeft} pts</strong> • Open slots: <strong>${MAX_PICK_MONS - elig.rosterCount}</strong> (max ${MAX_PICK_MONS}). First submission wins!</div>
            <div class="form-group"><label>Choose Available Free Agent (${freeAgents.length} left)</label>
              <select id="faClaimSel" onchange="previewClaimFreeAgent()" style="width:100%;padding:9px 10px;border-radius:8px;background:rgba(15,23,42,0.9);border:1px solid rgba(148,163,184,0.25);color:#f8fafc;">
                <option value="">— Choose replacement Pokémon —</option>
                ${freeAgents.map(p => `<option value="${p.name}">${p.name} (${p.points} pts • ${p.types})</option>`).join("")}
              </select>
            </div>
            <div id="faClaimPreview"></div>
            <div class="form-group" style="margin-top:10px;"><label>Confirm Your Password</label><input id="faClaimPass" type="password" placeholder="Enter your password" /></div>
            <button id="faClaimBtn" class="btn btn-success btn-block" disabled onclick="submitClaimFreeAgent()">Claim Replacement (First-Come)</button>
          </div>
        </div>
      ` : `<div class="card-sub" style="padding:14px;text-align:center;">🔒 Locked until all 3 rules pass and Admin grants trade access.</div>`}
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <div><h2>Instant 1-for-1 Bench Swap</h2><div class="card-sub">Swap 1 of your Pokémon for an undrafted Pokémon in ${elig.poolName}. Same points = unchanged; lower points = frees pts for later.</div></div>
          <span class="badge b-blue">Unlimited</span>
        </div>
        ${elig.canTrade ? `
          <div class="form-group"><label>Release (Your Pokémon)</label>
            <select id="benchOutSel" onchange="previewBenchTrade()" style="width:100%;padding:9px 10px;border-radius:8px;background:rgba(15,23,42,0.85);border:1px solid rgba(148,163,184,0.25);color:#f8fafc;">
              <option value="">— Choose Pokémon to release —</option>
              ${myRoster.map(r => `<option value="${r.name}">${r.name} (${r.points} pts)</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label>Pick Up (Free-Agent Pool — ${freeAgents.length} available)</label>
            <select id="benchInSel" onchange="previewBenchTrade()" style="width:100%;padding:9px 10px;border-radius:8px;background:rgba(15,23,42,0.85);border:1px solid rgba(148,163,184,0.25);color:#f8fafc;">
              <option value="">— Choose free agent —</option>
              ${freeAgents.map(p => `<option value="${p.name}">${p.name} (${p.points} pts • ${p.types})</option>`).join("")}
            </select>
          </div>
          <div id="benchTradePreview"></div>
          <div class="form-group" style="margin-top:12px;"><label>Confirm Your Password</label><input id="benchTradePass" type="password" placeholder="Enter your password" /></div>
          <button id="benchTradeBtn" class="btn btn-success btn-block" disabled onclick="submitBenchTrade()">Confirm Bench Trade</button>
        ` : `<div class="card-sub" style="padding:18px;text-align:center;">🔒 Locked until all 3 rules pass and Admin grants trade access.</div>`}
      </div>

      <div class="card">
        <div class="card-header">
          <div><h2>Player-to-Player Trade</h2><div class="card-sub">Request a 1-for-1 swap with another eligible player in ${elig.poolName} only (no cross-pool trades). Both enter their own password to finalize.</div></div>
          <span class="badge b-purple">${elig.playerTradesLeft}/${MAX_PLAYER_TRADES} Left</span>
        </div>
        ${elig.canTrade && elig.playerTradesLeft > 0 ? `
          <div class="form-group"><label>Select Player</label>
            <select id="p2pTargetSel" onchange="onTradeTargetChange()" style="width:100%;padding:9px 10px;border-radius:8px;background:rgba(15,23,42,0.85);border:1px solid rgba(148,163,184,0.25);color:#f8fafc;">
              <option value="">— Select eligible player in ${elig.poolName} —</option>
              ${eligibleTargets.map(({ user, e }) => `<option value="${user.id}">${user.username} (${e.poolName} • ${e.playerTradesLeft}/${MAX_PLAYER_TRADES} left • ${e.budgetLeft}p free)</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label>You Give (Your Pokémon)</label>
            <select id="p2pGiveSel" onchange="previewPlayerTrade()" style="width:100%;padding:9px 10px;border-radius:8px;background:rgba(15,23,42,0.85);border:1px solid rgba(148,163,184,0.25);color:#f8fafc;">
              <option value="">— Choose Pokémon to offer —</option>
              ${myRoster.map(r => `<option value="${r.name}">${r.name} (${r.points} pts)</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label>You Want (Their Pokémon)</label>
            <select id="p2pWantSel" onchange="previewPlayerTrade()" style="width:100%;padding:9px 10px;border-radius:8px;background:rgba(15,23,42,0.85);border:1px solid rgba(148,163,184,0.25);color:#f8fafc;">
              <option value="">— Select player first —</option>
            </select>
          </div>
          <div id="p2pTradePreview"></div>
          <div class="form-group" style="margin-top:12px;"><label>Confirm Your Password</label><input id="p2pTradePass" type="password" placeholder="Enter your password" /></div>
          <button id="p2pTradeBtn" class="btn btn-purple btn-block" disabled onclick="submitPlayerTradeRequest()">Send Trade Request</button>
          ${!eligibleTargets.length ? `<div class="card-sub" style="margin-top:8px;text-align:center;">No other eligible players in ${elig.poolName} have trade access yet.</div>` : ""}
        ` : `<div class="card-sub" style="padding:18px;text-align:center;">${elig.playerTradesLeft <= 0 ? `You have used all ${MAX_PLAYER_TRADES} player-to-player trades.` : "🔒 Locked until all 3 rules pass and Admin grants trade access."}</div>`}
      </div>
    </div>

    ${g ? `<div class="card">
      <div class="card-header">
        <div>
          <h2>Remaining Free-Agent Pool — ${elig.poolName}</h2>
          <div class="card-sub">All unselected Pokémon plus any Pokémon dropped by players. Recently dropped mons appear at the top.</div>
        </div>
        <span id="faPoolCount" class="badge b-blue">${freeAgents.length} available</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px;">
        <input id="faSearchInput" placeholder="Search free agent or type..." oninput="onFreeAgentSearch(this.value)" style="max-width:260px;padding:7px 10px;border-radius:8px;background:rgba(15,23,42,0.85);border:1px solid rgba(148,163,184,0.25);color:#f8fafc;" />
        <button id="faFilt_all" class="btn btn-sm ${_faFilter === "all" ? "btn-success" : "btn-secondary"}" onclick="setFreeAgentFilter('all')">All (${freeAgents.length})</button>
        <button id="faFilt_affordable" class="btn btn-sm ${_faFilter === "affordable" ? "btn-success" : "btn-secondary"}" onclick="setFreeAgentFilter('affordable')">Affordable (≤ ${elig.budgetLeft}p)</button>
        <button id="faFilt_dropped" class="btn btn-sm ${_faFilter === "dropped" ? "btn-success" : "btn-secondary"}" onclick="setFreeAgentFilter('dropped')">Recently Dropped</button>
      </div>
      <div class="table-wrap" style="max-height:360px;overflow:auto;"><table>
        <thead><tr><th>Pokémon</th><th>Points</th><th>Types</th><th>Action</th></tr></thead>
        <tbody id="faPoolTbody"></tbody>
      </table></div>
    </div>` : ""}

    <div class="card">
      <div class="card-header"><h2>My Trade History (${myHistory.length})</h2></div>
      ${_renderTradeHistoryTable(myHistory)}
    </div>`;
  const searchEl = document.getElementById("faSearchInput");
  if (searchEl && _faSearch) searchEl.value = _faSearch;
  renderFreeAgentRows(currentUser);
}
