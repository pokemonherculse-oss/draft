import { MAX_PLAYERS, TOTAL_WEEKS, BUDGET, MAX_PICK_MONS, ROSTER_SLOTS } from "./config.js?v=39";
import { POKEMON_POOL, renderTypes, spriteImg } from "./pokemon.js?v=39";
import { state, getPlayers, getUser, getMeta, getSnakeTurn, fmtTime, getGroupStandings, getGlobalLeaderboard, getDraftedInPool, canPlayerDraftMore, getMinAvailableCost } from "./state.js?v=39";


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
  const ps = getPlayers(), full = ps.length === MAX_PLAYERS;
  const unassignedCount = ps.filter(p => !getMeta(p.id).draftGroupId).length;
  const pct = Math.round((ps.length / MAX_PLAYERS) * 100);
  const wkPct = Math.round((state.currentWeek / TOTAL_WEEKS) * 100);

  el.innerHTML = `
    <div class="grid-4">
      <div class="kpi"><div class="kpi-label">Registered Players</div><div class="kpi-val">${ps.length} <span style="font-size:1rem;color:var(--text-dim);">/ 32</span></div><div class="kpi-bar"><span style="width:${pct}%;"></span></div></div>
      <div class="kpi"><div class="kpi-label">Draft Pools</div><div class="kpi-val">2 <span style="font-size:1rem;color:var(--text-dim);">× 16</span></div><div class="kpi-bar"><span style="width:${state.draftRolled?100:0}%;"></span></div></div>
      <div class="kpi"><div class="kpi-label">Battle Groups</div><div class="kpi-val">4 <span style="font-size:1rem;color:var(--text-dim);">× 8</span></div><div class="kpi-bar"><span style="width:${state.battleRolled?100:0}%;"></span></div></div>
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
      </div>
    </div>

    <div class="grid-2">
      ${state.draftGroups.map(g => `
        <div class="card">
          <div class="card-header"><h2>${g.name}</h2><span class="badge ${g.draftComplete?'b-green':g.draftStarted?'b-amber':'b-blue'}">${g.draftStarted&&!g.draftComplete?'<span class="live-dot"></span> ':''}${g.draftComplete?'🔒 POOL CLOSED':g.draftPaused?'PAUSED':g.draftStarted?'LIVE DRAFT':'WAITING'}</span></div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button class="btn btn-success" ${g.playerIds.length>=2&&!g.draftStarted?'':'disabled'} onclick="startDraft(${g.id})">Start Draft</button>
            <button class="btn btn-secondary" ${g.draftStarted&&!g.draftComplete?'':'disabled'} onclick="skipTurn(${g.id})">Skip Turn</button>
            <button class="btn ${g.draftPaused?'btn-success':'btn-warning'}" ${g.draftStarted&&!g.draftComplete?'':'disabled'} onclick="togglePauseDraft(${g.id})">${g.draftPaused?'Resume Timer':'Stop Timer'}</button>
            <button class="btn btn-primary" ${g.draftStarted&&!g.draftComplete&&!g.draftPaused?'':'disabled'} onclick="adminPingCurrentTurn(${g.id})">Ping Turn</button>
          </div>
        </div>
      `).join("")}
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
            return `<tr><td><strong>${user.username}</strong></td><td>${g ? g.name : '-'}</td><td><span class="badge b-purple">${meta.missedPicks} skipped turn${meta.missedPicks > 1 ? 's' : ''}</span></td><td class="mono">${meta.roster.length}/10</td><td class="mono">${BUDGET - meta.pointsSpent} pts</td><td><button class="btn btn-success btn-sm" onclick="adminSelectForManualPick('${user.id}')">Give Mon</button></td></tr>`;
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
      <div class="card-header"><div><h2>Phase 2 — Battle Groups (8 × 4) &amp; 7-Week Season</h2><div class="card-sub">Roll 4 battle groups of 8, generate the 7-week round-robin, and launch Top-12 playoffs after Week 7.</div></div></div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <button class="btn btn-warning" ${full?'':'disabled'} onclick="rollBattleGroups()">1. Roll 4 Battle Groups (8/8/8/8)</button>
        <button class="btn btn-success" ${state.battleRolled&&state.currentWeek===0?'':'disabled'} onclick="generateSeason()">2. Generate 7-Week Schedule</button>
        <button class="btn btn-purple" ${state.battleRolled&&!state.playoffs?'':'disabled'} onclick="generatePlayoffs()">3. Launch Playoffs (Top 3 / Group)</button>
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
          return `<tr><td style="color:var(--text-dim);">${i+1}</td><td><strong>${p.username}</strong>${p.discordUid?`<div style="font-size:0.72rem;color:var(--text-dim);">UID: ${p.discordUid}</div>`:(p.discordUsername?`<div style="font-size:0.72rem;color:var(--text-dim);">@${p.discordUsername}</div>`:``)}</td><td>${m.draftGroupId?state.draftGroups.find(x=>x.id===m.draftGroupId).name:'-'}</td><td>${m.orderNo?'#'+m.orderNo:'-'}</td><td><span class="badge b-blue">${m.battleGroupId?state.battleGroups.find(x=>x.id===m.battleGroupId).name:'-'}</span></td><td>${m.roster.length}/12</td><td class="mono">${m.pointsSpent}/100</td><td class="mono">${m.wins}W–${m.losses}L</td><td><div style="display:flex;gap:6px;flex-wrap:wrap;"><button class="btn btn-secondary btn-sm" onclick="openRosterModal('${p.id}')">View Mons</button>${!m.draftGroupId?`<button class="btn btn-success btn-sm" onclick="adminAddSingleToDraft('${p.id}')">+ Draft</button>`:`<button class="btn btn-danger btn-sm" onclick="adminRemoveFromDraft('${p.id}')">- Draft</button>`}<button class="btn btn-sm" onclick="adminPingUser('${p.id}')">Ping</button><button class="btn btn-secondary btn-sm" onclick="adminSetDiscord('${p.id}')">Discord ID</button><button class="btn btn-warning btn-sm" onclick="adminRenameUser('${p.id}')">Rename</button><button class="btn btn-purple btn-sm" onclick="adminChangePassword('${p.id}')">Password</button><button class="btn btn-danger btn-sm" onclick="adminRemoveUser('${p.id}')">Remove</button></div></td></tr>`;
        }).join("") || `<tr><td colspan="9" style="text-align:center;color:var(--text-dim);padding:24px;">No players registered yet.</td></tr>`}</tbody>
      </table></div>
    </div>`;
}

export function viewDraftBoards(el, currentUser) {
  const isAdmin = currentUser && currentUser.role === "admin";
  el.innerHTML = `<div class="grid-2">${state.draftGroups.map(g => {
    const validOrder = (g.draftOrder || []).filter(pid => !!getUser(pid));
    const turn = g.draftStarted && !g.draftComplete ? getSnakeTurn(validOrder, g.pickIndex) : null;
    const turnUser = turn ? getUser(turn.playerId) : null;
    const poolMinCost = getMinAvailableCost(g.id);
    return `<div class="card">
      <div class="card-header"><h2>${g.name} (${validOrder.length})</h2><span class="badge ${g.draftComplete?'b-green':'b-blue'}">${g.draftComplete?'🔒 POOL CLOSED':'Snake Order'}</span></div>
      ${renderSkippedPlayersBanner(g.id, false)}
      ${turn && turnUser?`<div class="timer-banner"><div><div class="card-sub">Round ${turn.round} • On the clock</div><div style="font-size:1.2rem;font-weight:800;">${turnUser.username}</div></div><div class="timer-clock" ${g.draftPaused?'':`data-deadline="${g.deadline}"`}>${g.draftPaused?'PAUSED ' + fmtTime(g.pausedRemainingMs||0):fmtTime(g.deadline-Date.now())}</div></div>`:""}
      <div class="table-wrap"><table><thead><tr><th>#</th><th>Player</th><th>Pts</th><th>Drafted</th>${isAdmin?'<th>Remove</th>':''}</tr></thead><tbody>${validOrder.map((pid,i)=>{
        const u = getUser(pid), m = getMeta(pid), act = turn && turn.playerId === pid;
        return `<tr class="${act?'row-active':''}"><td><strong>${i+1}</strong></td><td><button class="btn btn-secondary btn-sm" onclick="openRosterModal('${pid}')">${u.username}</button> ${act?'<span class="badge b-amber"><span class="live-dot"></span> TURN</span>':''}${(m.missedPicks||0)>0 && canPlayerDraftMore(g.id, pid, poolMinCost)?` <span class="badge b-purple">${m.missedPicks} skipped</span>`:''}</td><td class="mono">${m.pointsSpent}/100</td><td><div style="display:flex;gap:4px;flex-wrap:wrap;">${m.roster.map(r=>`<span class="mon-pill" title="${r.name}">${isAdmin ? `${r.name} ` : spriteImg(r.name,"sprite-sm")}${r.points}p</span>`).join("")||'-'}</div></td>${isAdmin?`<td style="display:flex;gap:6px;"><button class="btn btn-sm" onclick="adminPingUser('${pid}')">Ping</button><button class="btn btn-danger btn-sm" onclick="adminRemoveFromDraft('${pid}')">Remove</button></td>`:''}</tr>`;
      }).join("") || `<tr><td colspan="${isAdmin?5:4}" style="text-align:center;color:var(--text-dim);padding:20px;">No players in this draft pool yet.</td></tr>`}</tbody></table></div>
    </div>`;
  }).join("")}</div>`;
}

export function viewLeaderboards(el, currentUser) {
  const global = getGlobalLeaderboard();
  el.innerHTML = `
    <div class="card">
      <div class="card-header"><div><h2>Global Leaderboard (All 32 Players)</h2><div class="card-sub">Click any player name to inspect their 12-slot roster.</div></div><span class="badge b-blue">${global.length} Players</span></div>
      <div class="table-wrap"><table>
        <thead><tr><th>Rank</th><th>Player</th><th>Group</th><th>W</th><th>L</th><th>Roster</th><th>Budget</th></tr></thead>
        <tbody>${global.map((p,i)=>{
          const m = getMeta(p.id), bg = m.battleGroupId ? state.battleGroups.find(x=>x.id===m.battleGroupId).name : "-";
          return `<tr class="${p.id===currentUser.id?'row-active':''}"><td><strong>#${i+1}</strong></td><td><button class="btn btn-secondary btn-sm" onclick="openRosterModal('${p.id}')">${p.username}</button></td><td><span class="badge b-purple">${bg}</span></td><td class="mono">${m.wins}</td><td class="mono">${m.losses}</td><td>${m.roster.length}/12</td><td class="mono">${m.pointsSpent}/100</td></tr>`;
        }).join("") || `<tr><td colspan="7" style="text-align:center;color:var(--text-dim);padding:20px;">No players registered yet.</td></tr>`}</tbody>
      </table></div>
    </div>
    ${state.battleRolled ? `<div class="grid-2">${state.battleGroups.map(bg=>`<div class="card"><div class="card-header"><h2>${bg.name} Standings</h2><span class="badge b-green">Top 3 → Playoffs</span></div><div class="table-wrap"><table><thead><tr><th>Rank</th><th>Player</th><th>W</th><th>L</th><th>Seed</th></tr></thead><tbody>${getGroupStandings(bg.id).map((pid,i)=>{
      const m = getMeta(pid);
      return `<tr class="${i===0?'row-top1':i<3?'row-top3':''}"><td><strong>#${i+1}</strong></td><td><button class="btn btn-secondary btn-sm" onclick="openRosterModal('${pid}')">${getUser(pid).username}</button></td><td class="mono">${m.wins}</td><td class="mono">${m.losses}</td><td>${i===0?'<span class="badge b-amber">#1 BYE → QF</span>':i<3?`<span class="badge b-green">#${i+1} PLAY-IN</span>`:'-'}</td></tr>`;
    }).join("")}</tbody></table></div></div>`).join("")}</div>` : `<div class="card"><div class="card-sub">Battle Groups (8×4) have not been rolled yet.</div></div>`}`;
}

export function viewWeeks(el) {
  if (!state.matchups.length) {
    el.innerHTML = `<div class="card"><div class="card-sub">Generate the 7-week schedule from Admin Console first.</div></div>`;
    return;
  }
  el.innerHTML = Array.from({ length: TOTAL_WEEKS }, (_, i) => i + 1).map(w => `
    <div class="card">
      <div class="card-header"><h2>Week ${w} of 7</h2><span class="badge b-blue">${state.matchups.filter(m=>m.week===w&&m.winner).length} / 16 Done</span></div>
      <div class="table-wrap"><table><thead><tr><th>Group</th><th>Player 1</th><th>Player 2</th><th>Result</th><th>Steal</th></tr></thead><tbody>${state.matchups.filter(m=>m.week===w).map(m=>{
        const bg = state.battleGroups.find(x=>x.id===m.battleGroupId), u1 = getUser(m.p1), u2 = getUser(m.p2);
        return `<tr><td><span class="badge b-purple">${bg.name}</span></td><td><strong>${u1.username}</strong></td><td><strong>${u2.username}</strong></td><td>${m.winner?`<span class="badge b-green">${getUser(m.winner).username} Won</span>`:`<button class="btn btn-sm" onclick="setMatchWinner('${m.id}','${m.p1}')">${u1.username}</button> <button class="btn btn-sm btn-secondary" onclick="setMatchWinner('${m.id}','${m.p2}')">${u2.username}</button>`}</td><td>${m.stealCompleted?`<span class="mon-pill">${spriteImg(m.stolenMon,"sprite-sm")}${m.stolenMon}</span>`:(m.winner?'<span class="badge b-amber">Pending</span>':'-')}</td></tr>`;
      }).join("")}</tbody></table></div>
    </div>`).join("");
}

function renderMatchBox(m, stage, currentUser) {
  const isAdmin = currentUser.role === "admin";
  const u1Obj = m.p1 ? getUser(m.p1) : null;
  const u2Obj = m.p2 ? getUser(m.p2) : null;
  const u1 = u1Obj ? u1Obj.username : "TBD";
  const u2 = u2Obj ? u2Obj.username : (stage === "qf" ? "Play-In Winner" : "TBD");
  const ok = isAdmin && m.p1 && m.p2 && !m.winner;
  return `<div class="match-card ${stage==='final'?'champ':''}"><div class="match-label">${m.label}</div><div class="match-team ${m.winner===m.p1&&m.p1?'win':!m.p1?'tbd':''}"><span>${u1}</span><div style="display:flex;gap:4px;">${ok?`<button class="btn btn-sm btn-success" onclick="setPlayoffWinner('${stage}','${m.id}','${m.p1}')">Win</button>`:""}${isAdmin&&m.p1?`<button class="btn btn-sm btn-danger" title="Remove from ${stage}" onclick="adminRemoveFromPlayoff('${stage}','${m.id}','${m.p1}')">×</button>`:""}</div></div><div class="match-team ${m.winner===m.p2&&m.p2?'win':!m.p2?'tbd':''}"><span>${u2}</span><div style="display:flex;gap:4px;">${ok?`<button class="btn btn-sm btn-success" onclick="setPlayoffWinner('${stage}','${m.id}','${m.p2}')">Win</button>`:""}${isAdmin&&m.p2?`<button class="btn btn-sm btn-danger" title="Remove from ${stage}" onclick="adminRemoveFromPlayoff('${stage}','${m.id}','${m.p2}')">×</button>`:""}</div></div></div>`;
}

export function viewPlayoffs(el, currentUser) {
  if (!state.playoffs) {
    el.innerHTML = `<div class="card"><h2>Top-12 Playoff Bracket</h2><p class="card-sub">After Week 7, #1 seeds wait in Quarterfinals while #2 vs #3 battle in each group. Then 4 → 2 → 1 Champion.</p></div>`;
    return;
  }
  const po = state.playoffs;
  el.innerHTML = `${po.champion?`<div class="card" style="text-align:center;border-color:rgba(245,158,11,0.6);background:linear-gradient(135deg,rgba(245,158,11,0.18),rgba(10,15,28,0.95));"><span class="badge b-amber">League Champion</span><h2 style="font-size:2rem;margin-top:8px;">🏆 ${getUser(po.champion).username}</h2></div>`:""}
    <div class="card"><div class="card-header"><h2>Top-12 Playoff Bracket</h2><span class="badge b-blue">#1 Seeds Wait in QF</span></div>
    <div class="bracket-grid">
      <div class="bracket-col"><div class="bracket-col-title">Play-In (#2 vs #3)</div>${po.playIn.map(m=>renderMatchBox(m,"playIn",currentUser)).join("")}</div>
      <div class="bracket-col"><div class="bracket-col-title">Quarterfinals (4)</div>${po.qf.map(m=>renderMatchBox(m,"qf",currentUser)).join("")}</div>
      <div class="bracket-col"><div class="bracket-col-title">Semifinals (2)</div>${po.sf.map(m=>renderMatchBox(m,"sf",currentUser)).join("")}</div>
      <div class="bracket-col"><div class="bracket-col-title">Grand Final (1)</div>${renderMatchBox(po.final,"final",currentUser)}</div>
    </div></div>`;
}

export function viewPlayerDraft(el, currentUser) {
  const m = getMeta(currentUser.id);
  if (!m.draftGroupId) {
    el.innerHTML = `<div class="card"><h2>Waiting for Draft Pool Draw</h2><p class="card-sub">Registered: ${getPlayers().length} / 32 players.</p></div>`;
    return;
  }
  const g = state.draftGroups.find(x => x.id === m.draftGroupId);
  const turn = g.draftStarted && !g.draftComplete ? getSnakeTurn(g.draftOrder, g.pickIndex) : null;
  const isMine = turn && turn.playerId === currentUser.id;
  el.innerHTML = `
    <div class="grid-4">
      <div class="kpi"><div class="kpi-label">Draft Pool</div><div class="kpi-val">${g.name}</div></div>
      <div class="kpi"><div class="kpi-label">Snake Order</div><div class="kpi-val">#${m.orderNo}</div></div>
      <div class="kpi"><div class="kpi-label">Drafted</div><div class="kpi-val">${m.roster.length} <span style="font-size:1rem;color:var(--text-dim);">/ 10</span></div><div class="kpi-bar"><span style="width:${m.roster.length*10}%;"></span></div></div>
      <div class="kpi"><div class="kpi-label">Budget Left</div><div class="kpi-val">${BUDGET-m.pointsSpent} <span style="font-size:1rem;color:var(--text-dim);">pts</span></div><div class="kpi-bar"><span style="width:${BUDGET-m.pointsSpent}%;"></span></div></div>
    </div>
    ${turn?`<div class="timer-banner"><div><div class="card-sub">Round ${turn.round} • ${m.roster.length===0?'1st pick: 6 hrs':'Later picks: 2 hrs'}</div><div style="font-size:1.25rem;font-weight:800;">${isMine?'⚡ IT IS YOUR TURN TO DRAFT':(getUser(turn.playerId)?.username || 'Player')+' is picking...'}</div></div><div class="timer-clock" ${g.draftPaused?'':`data-deadline="${g.deadline}"`}>${g.draftPaused?'PAUSED ' + fmtTime(g.pausedRemainingMs||0):fmtTime(g.deadline-Date.now())}</div></div>`:`<div class="card"><div class="card-sub">${g.draftComplete?'🔒 This draft pool is closed — all eligible players have finished drafting! Check your roster.':'Waiting for Admin to start the draft.'}</div></div>`}

    ${isMine?`<div class="card"><div class="card-header"><h2>Make Your Draft Pick</h2><span class="badge b-green"><span class="live-dot" style="background:#34d399;box-shadow:0 0 8px #34d399;"></span> YOUR TURN</span></div><div class="grid-2"><div class="form-group" style="margin:0;"><label>Pokémon Name</label><input id="pickName" list="monList" placeholder="Type Pokémon name..." oninput="previewPick()" /><datalist id="monList">${(() => { const _taken = getDraftedInPool(g.id); return POKEMON_POOL.filter(p => !_taken.has(p.name.toLowerCase())).map(p=>`<option value="${p.name}">${p.points} pts • ${p.types}</option>`).join(""); })()}</datalist></div><div class="form-group" style="margin:0;"><label>Confirm Password</label><input id="pickPass" type="password" placeholder="Enter your password" /></div></div><div id="pickPreview"></div><button class="btn btn-success" style="margin-top:14px;" onclick="submitPick()">Confirm Selection</button></div>`:""}

    ${(() => {
      const _mm = getMeta(currentUser.id);
      const _owed = _mm.missedPicks || 0;
      const _canClaim = g.draftStarted && !g.draftComplete && !g.draftPaused && _owed > 0 && canPlayerDraftMore(g.id, currentUser.id);
      if (!_canClaim) return "";
      const _taken = getDraftedInPool(g.id);
      const _opts = POKEMON_POOL.filter(p => !_taken.has(p.name.toLowerCase())).map(p => `<option value="${p.name}">${p.points} pts • ${p.types}</option>`).join("");
      return `<div class="card" style="border:1px solid rgba(139,92,246,0.45);"><div class="card-header"><h2>Catch-Up Missed Turn Pick</h2><span class="badge b-purple">${_owed} missed pick${_owed>1?"s":""} available (pick anytime)</span></div><div class="card-sub" style="margin-bottom:12px;">You missed ${_owed} turn${_owed>1?"s":""}. Pick your Pokémon right now without waiting for your next turn.</div><div class="grid-2"><div class="form-group" style="margin:0;"><label>Pokémon Name</label><input id="missedPickName" list="missedMonList" placeholder="Type Pokémon name..." oninput="previewMissedPick()" /><datalist id="missedMonList">${_opts}</datalist></div><div class="form-group" style="margin:0;"><label>Confirm Password</label><input id="missedPickPass" type="password" placeholder="Enter your password" /></div></div><div id="missedPickPreview"></div><button class="btn btn-purple" style="margin-top:14px;" onclick="submitMissedPick()">Claim Missed Pick</button></div>`;
    })()}
    ${renderSkippedPlayersBanner(g.id, false)}
    <div class="card queue-card">
      <div class="card-header">
        <div>
          <h2>My Draft Queue (Max 15 Slots)</h2>
          <div class="card-sub">When your turn timer starts, your #1 queued Pokémon is auto-drafted immediately with no password needed. Remaining queued Pokémon stay in place and taken ones vanish automatically.</div>
        </div>
        <span class="badge b-purple mono">${((m.queue || []).filter(n => !getDraftedInPool(g.id).has(n.toLowerCase()))).length} / 15</span>
      </div>
      <div class="queue-add-row">
        <input id="queueInput" list="queueMonList" placeholder="Search & add Pokémon to queue..." />
        <datalist id="queueMonList">${(() => {
          const _taken = getDraftedInPool(g.id);
          const _inQ = new Set((m.queue || []).map(x => x.toLowerCase()));
          return POKEMON_POOL.filter(p => !_taken.has(p.name.toLowerCase()) && !_inQ.has(p.name.toLowerCase()))
            .map(p => `<option value="${p.name}">${p.points} pts • ${p.types}</option>`).join("");
        })()}</datalist>
        <button class="btn btn-success btn-sm" onclick="addToQueue()">+ Add to Queue</button>
      </div>
      <div class="queue-list">
        ${(() => {
          const _taken = getDraftedInPool(g.id);
          const q = (m.queue || []).filter(n => !_taken.has(n.toLowerCase()));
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
    </div>`;
}

export function viewPlayerRoster(el, currentUser) {
  const m = getMeta(currentUser.id);
  el.innerHTML = `<div class="card"><div class="card-header"><div><h2>My 12-Slot Roster</h2><div class="card-sub">Draft 8–10 Pokémon (max 100 pts). Extra slots hold stolen Pokémon.</div></div><span class="badge b-blue mono">${m.pointsSpent} / 100 PTS</span></div><div class="roster-grid">${Array.from({length:ROSTER_SLOTS},(_,i)=>m.roster[i]?`<div class="roster-slot"><div class="slot-idx">Slot ${i+1}</div>${spriteImg(m.roster[i].name,"sprite-lg")}<div class="slot-name">${m.roster[i].name}</div><span class="badge b-blue">${m.roster[i].points} pts</span><div style="margin-top:8px;">${renderTypes(m.roster[i].types)}</div></div>`:`<div class="roster-slot empty">Slot ${i+1}<br>Empty</div>`).join("")}</div></div>`;
}

export function viewPlayerMatchup(el, currentUser) {
  const ms = state.matchups.filter(x => x.p1 === currentUser.id || x.p2 === currentUser.id).sort((a,b)=>a.week-b.week);
  if (!ms.length) {
    el.innerHTML = `<div class="card"><div class="card-sub">No 7-week matchups generated yet.</div></div>`;
    return;
  }
  el.innerHTML = ms.map(m => {
    const oppId = m.p1 === currentUser.id ? m.p2 : m.p1, opp = getUser(oppId), oppM = getMeta(oppId), won = m.winner === currentUser.id;
    const canSteal = won && !m.stealCompleted && getMeta(currentUser.id).roster.length < ROSTER_SLOTS && oppM.roster.length > 0;
    return `<div class="card">
      <div class="card-header"><h2>Week ${m.week} vs ${opp.username}</h2><span class="badge ${!m.winner?'b-amber':won?'b-green':'b-red'}">${!m.winner?'PENDING':won?'VICTORY':'DEFEAT'}</span></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">${oppM.roster.map(r=>`<span class="mon-pill">${spriteImg(r.name,"sprite-sm")}${r.name} <span style="color:var(--cyan);">${r.points}p</span></span>`).join("")||'<span class="card-sub">Empty roster</span>'}</div>
      ${!m.winner?`<div class="report-box"><div style="flex:1;min-width:180px;"><label style="font-size:0.7rem;color:var(--text-dim);display:block;margin-bottom:4px;text-transform:uppercase;font-weight:700;">Report Match Result (Password Required)</label><input id="repPass_${m.id}" type="password" placeholder="Enter your password" /></div><button class="btn btn-success" onclick="reportMyMatch('${m.id}','win')">I Won</button><button class="btn btn-danger" onclick="reportMyMatch('${m.id}','loss')">I Lost</button></div>`:""}
      ${m.stealCompleted?`<div class="badge b-purple" style="margin-top:8px;">Stolen: ${m.stolenMon}</div>`:""}
      ${canSteal?`<div style="margin-top:12px;padding:16px;border-radius:12px;background:rgba(6,10,20,0.8);border:1px solid rgba(167,139,250,0.45);"><h3 class="display-font" style="font-size:1rem;color:#ddd6fe;margin-bottom:10px;">Winner Steal — Claim 1 Opponent Pokémon</h3><div class="grid-2"><div class="form-group" style="margin:0;"><label>Choose Pokémon</label><select id="stSel_${m.id}">${oppM.roster.map(r=>`<option value="${r.name}">${r.name} (${r.points} pts)</option>`).join("")}</select></div><div class="form-group" style="margin:0;"><label>Confirm Password</label><input id="stPass_${m.id}" type="password" placeholder="Enter your password" /></div></div><button class="btn btn-purple" style="margin-top:12px;" onclick="doSteal('${m.id}','${oppId}')">Steal Pokémon</button></div>`:""}
    </div>`;
  }).join("");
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
  el.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h2>All Players (${ps.length})</h2>
        <span class="badge b-blue">Names Only</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px;">
        ${ps.map(p => `<div style="padding:10px 12px;border-radius:10px;background:rgba(15,23,42,0.75);border:1px solid rgba(148,163,184,0.2);text-align:center;font-weight:700;font-size:0.95rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${p.username}</div>`).join("") || `<div style="grid-column:1/-1;text-align:center;color:var(--text-dim);padding:20px;">No players registered yet.</div>`}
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
          <span>${roster.length}/12 mons</span>
          <span>${m.pointsSpent || 0}/100 pts</span>
        </div>
        <div class="picks-mon-list">
          ${monRows}
        </div>
      </div>
    `;
  }).join("");
}
