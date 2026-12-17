const crypto = require('node:crypto')
const fsSync = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')
const { AUDIO_EXTENSIONS, convertToWav, playSound } = require('./audio')
const {
  createId,
  loadConfig,
  saveConfig,
  resolveSoundForTime
} = require('./scheduler')
const providers = require('./providers')

async function installAntigravityHook(homeDir, triggerScript) {
  const configDir = path.join(homeDir, '.gemini', 'config')
  const hooksPath = path.join(configDir, 'hooks.json')
  await fs.mkdir(configDir, { recursive: true })

  let existing = {}
  if (fsSync.existsSync(hooksPath)) {
    const raw = await fs.readFile(hooksPath, 'utf8')
    try {
      existing = JSON.parse(raw)
      if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
        throw new Error('Existing hooks.json must be a JSON object.')
      }
    } catch (err) {
      throw new Error(`Could not parse ${hooksPath}: ${err.message}`)
    }
  }

  existing['approval-chime'] = {
    PreToolUse: [
      {
        matcher: '*',
        hooks: [
          {
            type: 'command',
            command: `node "${triggerScript}" --source antigravity`,
            timeout: 5
          }
        ]
      }
    ]
  }

  const tmp = path.join(configDir, `hooks.${process.pid}.${Date.now()}.tmp`)
  await fs.writeFile(tmp, JSON.stringify(existing, null, 2) + '\n', 'utf8')
  await fs.rename(tmp, hooksPath)
  return hooksPath
}

function ensureTomlFeaturesHooks(rawToml) {
  const text = typeof rawToml === 'string' ? rawToml : ''
  const lines = text ? text.split(/\r?\n/) : []
  const headerIdx = lines.findIndex(line => /^\s*\[features\]\s*(?:#.*)?$/.test(line))

  if (headerIdx === -1) {
    const trimmed = text.replace(/\s+$/, '')
    return trimmed ? `${trimmed}\n\n[features]\nhooks = true\n` : '[features]\nhooks = true\n'
  }

  let sectionEnd = lines.length
  for (let i = headerIdx + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) {
      sectionEnd = i
      break
    }
  }

  let hooksLineIdx = -1
  for (let i = headerIdx + 1; i < sectionEnd; i++) {
    if (/^\s*hooks\s*=/.test(lines[i])) {
      hooksLineIdx = i
      break
    }
  }

  if (hooksLineIdx !== -1) {
    lines[hooksLineIdx] = 'hooks = true'
  } else {
    lines.splice(headerIdx + 1, 0, 'hooks = true')
  }

  const joined = lines.join('\n')
  return joined.endsWith('\n') ? joined : `${joined}\n`
}

async function installCodexHook(homeDir, triggerScript) {
  const codexDir = path.join(homeDir, '.codex')
  const hooksPath = path.join(codexDir, 'hooks.json')
  const configPath = path.join(codexDir, 'config.toml')
  await fs.mkdir(codexDir, { recursive: true })

  let existing = {}
  if (fsSync.existsSync(hooksPath)) {
    const raw = await fs.readFile(hooksPath, 'utf8')
    try {
      existing = JSON.parse(raw)
      if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
        throw new Error('Existing hooks.json must be a JSON object.')
      }
    } catch (err) {
      throw new Error(`Could not parse ${hooksPath}: ${err.message}`)
    }
  }

  if (!existing.hooks || typeof existing.hooks !== 'object' || Array.isArray(existing.hooks)) {
    existing.hooks = {}
  }

  const currentRules = Array.isArray(existing.hooks.PermissionRequest)
    ? existing.hooks.PermissionRequest.filter(rule => {
        const cmds = Array.isArray(rule?.hooks) ? rule.hooks.map(h => String(h?.command || '')) : []
        return !cmds.some(c => c.includes('trigger.js'))
      })
    : []

  currentRules.push({
    matcher: '.*',
    hooks: [
      {
        type: 'command',
        command: `node "${triggerScript}" --source codex --global`,
        timeout: 5
      }
    ]
  })
  existing.hooks.PermissionRequest = currentRules

  const hooksTmp = path.join(codexDir, `hooks.${process.pid}.${Date.now()}.tmp`)
  await fs.writeFile(hooksTmp, JSON.stringify(existing, null, 2) + '\n', 'utf8')
  await fs.rename(hooksTmp, hooksPath)

  const rawToml = fsSync.existsSync(configPath) ? await fs.readFile(configPath, 'utf8') : ''
  const nextToml = ensureTomlFeaturesHooks(rawToml)
  if (nextToml !== rawToml) {
    const cfgTmp = path.join(codexDir, `config.${process.pid}.${Date.now()}.tmp`)
    await fs.writeFile(cfgTmp, nextToml, 'utf8')
    await fs.rename(cfgTmp, configPath)
  }

  return { hooksPath, configPath }
}

function getWebviewHtml(nonce) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <title>Approval Chime Settings</title>
  <style>
    :root {
      color-scheme: light dark;
      --card-bg: color-mix(in srgb, var(--vscode-editor-background) 92%, var(--vscode-foreground) 8%);
      --border: var(--vscode-panel-border, rgba(128, 128, 128, 0.25));
      --muted: var(--vscode-descriptionForeground, #888);
      --accent: var(--vscode-button-background, #0e639c);
      --accent-fg: var(--vscode-button-foreground, #fff);
      --danger: var(--vscode-errorForeground, #f14c4c);
    }
    * { box-sizing: border-box; }
    body {
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
      font-size: var(--vscode-font-size, 13px);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      margin: 0;
      padding: 20px;
      line-height: 1.45;
    }
    .container { max-width: 900px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
    h1 { margin: 0 0 4px 0; font-size: 20px; font-weight: 600; }
    h2 { margin: 0 0 10px 0; font-size: 15px; font-weight: 600; }
    .subtitle { color: var(--muted); font-size: 12px; }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 16px;
    }
    .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .space-between { justify-content: space-between; }
    button {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: 1px solid transparent;
      border-radius: 4px;
      padding: 5px 11px;
      font: inherit;
      cursor: pointer;
    }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    button.danger {
      background: transparent;
      color: var(--danger);
      border-color: color-mix(in srgb, var(--danger) 40%, transparent);
    }
    button:disabled { opacity: 0.45; cursor: default; }
    input[type="text"], input[type="time"], select {
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, var(--border));
      border-radius: 4px;
      padding: 4px 8px;
      font: inherit;
    }
    input[type="time"] { min-width: 112px; }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid var(--border);
      color: var(--muted);
    }
    .badge.active {
      background: color-mix(in srgb, var(--accent) 22%, transparent);
      color: var(--vscode-foreground);
      border-color: var(--accent);
      font-weight: 600;
    }
    .badge.overnight {
      background: rgba(140, 100, 255, 0.16);
      border-color: rgba(140, 100, 255, 0.5);
      color: var(--vscode-foreground);
    }
    .timeline-wrap { margin: 12px 0 6px; }
    .timeline-bar {
      position: relative;
      height: 22px;
      border-radius: 6px;
      background: color-mix(in srgb, var(--vscode-editor-background) 70%, var(--vscode-foreground) 10%);
      border: 1px solid var(--border);
      overflow: hidden;
    }
    .timeline-seg {
      position: absolute;
      top: 0;
      bottom: 0;
      opacity: 0.85;
      border-right: 1px solid rgba(0, 0, 0, 0.25);
    }
    .timeline-now {
      position: absolute;
      top: -2px;
      bottom: -2px;
      width: 2px;
      background: var(--danger);
      z-index: 3;
    }
    .timeline-labels {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      color: var(--muted);
      margin-top: 4px;
    }
    .schedule-list, .watcher-list { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
    .schedule-item, .watcher-item {
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 12px;
      background: var(--vscode-editor-background);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .schedule-item.is-active { border-color: var(--accent); }
    .field-group { display: flex; flex-direction: column; gap: 3px; }
    .field-label { font-size: 11px; color: var(--muted); }
    .clip-name {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
      max-width: 220px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .code-box {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
      background: var(--vscode-textCodeBlock-background, rgba(0, 0, 0, 0.2));
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 10px;
      white-space: pre-wrap;
      word-break: break-all;
      margin: 6px 0;
    }
    .empty { color: var(--muted); font-style: italic; padding: 8px 0; }
    .status-line {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
      color: var(--muted);
      word-break: break-word;
    }
    .toggle-list { display: flex; flex-direction: column; gap: 10px; margin-top: 8px; }
    .toggle-row {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      cursor: pointer;
    }
    .toggle-row input[type="checkbox"] { margin-top: 3px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div>
        <h1>Approval Chime</h1>
        <div class="subtitle">Multi-IDE approval sound interface &amp; time-of-day audio scheduler</div>
      </div>
      <div class="row">
        <button id="testNowBtn">Play Active Sound</button>
        <button id="refreshBtn" class="secondary">Refresh</button>
      </div>
    </div>

    <div class="card">
      <div class="row space-between">
        <div>
          <h2>Active Status</h2>
          <div id="statusText" class="status-line">Loading...</div>
        </div>
        <span id="activeNowBadge" class="badge active">Active: Default</span>
      </div>
    </div>

    <div class="card">
      <h2>Focus &amp; Desktop Apps</h2>
      <div class="toggle-list">
        <label class="toggle-row">
          <input type="checkbox" id="notifyUnfocusedCheck" />
          <div>
            <div><strong>Only notify when window is not in focus</strong></div>
            <div class="subtitle">Suppresses chimes while this IDE window or the ChatGPT / Codex desktop app is focused.</div>
          </div>
        </label>
        <label class="toggle-row">
          <input type="checkbox" id="watchCodexDesktopCheck" />
          <div>
            <div><strong>Monitor Codex Desktop App notifications (macOS)</strong></div>
            <div class="subtitle">Watches macOS notification stream for Codex Desktop alongside your active IDE provider.</div>
          </div>
        </label>
        <label class="toggle-row">
          <input type="checkbox" id="watchChatGptDesktopCheck" />
          <div>
            <div><strong>Monitor ChatGPT Desktop App notifications (macOS)</strong></div>
            <div class="subtitle">Watches macOS notification stream for ChatGPT Desktop alongside your active IDE provider.</div>
          </div>
        </label>
      </div>
    </div>

    <div class="card">
      <div class="row space-between">
        <h2>Time-of-Day Audio Schedules</h2>
        <button id="addScheduleBtn">+ Add Time Slot</button>
      </div>
      <div class="subtitle">
        Rules are checked from top to bottom. Overnight windows (e.g. 22:00 to 06:00) wrap past midnight automatically.
      </div>
      <div class="timeline-wrap">
        <div id="timelineBar" class="timeline-bar"></div>
        <div class="timeline-labels">
          <span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span>
        </div>
      </div>
      <div id="scheduleList" class="schedule-list"></div>
    </div>

    <div class="card">
      <div class="row space-between">
        <div>
          <h2>Default Fallback Audio</h2>
          <div class="subtitle">Played whenever no time-of-day schedule matches.</div>
        </div>
        <div class="row">
          <span id="defaultSoundLabel" class="clip-name">chime.wav</span>
          <button id="chooseDefaultBtn" class="secondary">Choose Audio...</button>
          <button id="previewDefaultBtn" class="secondary">Preview</button>
          <button id="resetDefaultBtn" class="secondary">Restore Default</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="row space-between">
        <div>
          <h2>IDE Provider &amp; Hooks Interface</h2>
          <div class="subtitle">Works with Kiro, Antigravity, VS Code, Cursor, Claude Code, or any IDE log/hook.</div>
        </div>
        <div class="row">
          <label class="field-label" for="providerSelect">Active Provider:</label>
          <select id="providerSelect"></select>
        </div>
      </div>
      <div id="hookRecipes" style="margin-top: 12px;"></div>
    </div>

    <div class="card">
      <div class="row space-between">
        <div>
          <h2>Custom IDE Log Watchers</h2>
          <div class="subtitle">Monitor any IDE or agent log file with a custom regex pattern.</div>
        </div>
        <button id="addWatcherBtn" class="secondary">+ Add Log Watcher</button>
      </div>
      <div id="watcherList" class="watcher-list"></div>
    </div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const COLORS = ['#3794ff', '#89d185', '#cca700', '#c586c0', '#f48771', '#4ec9b0'];
    let state = null;
    let saveTimer = null;

    function parseMinutes(hhmm) {
      const m = /^([01]\\d|2[0-3]):([0-5]\\d)$/.exec((hhmm || '').trim());
      return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    }

    function matchesNow(startStr, endStr, nowMin) {
      const s = parseMinutes(startStr);
      const e = parseMinutes(endStr);
      if (s === null || e === null) return false;
      if (s === e) return true;
      if (s < e) return nowMin >= s && nowMin < e;
      return nowMin >= s || nowMin < e;
    }

    function findActiveScheduleId(config) {
      const now = new Date();
      const nowMin = now.getHours() * 60 + now.getMinutes();
      for (const s of config.schedules || []) {
        if (s.enabled && s.soundPath && matchesNow(s.startTime, s.endTime, nowMin)) {
          return s.id;
        }
      }
      return null;
    }

    function persistConfigSoon() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        vscode.postMessage({ type: 'saveConfig', config: state.config });
      }, 180);
    }

    function renderTimeline() {
      const bar = document.getElementById('timelineBar');
      bar.replaceChildren();
      const now = new Date();
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const schedules = state?.config?.schedules || [];

      schedules.forEach((sch, idx) => {
        if (!sch.enabled) return;
        const s = parseMinutes(sch.startTime);
        const e = parseMinutes(sch.endTime);
        if (s === null || e === null) return;
        const color = COLORS[idx % COLORS.length];
        const segments = s === e
          ? [[0, 1440]]
          : s < e
            ? [[s, e]]
            : [[s, 1440], [0, e]];

        for (const [segStart, segEnd] of segments) {
          const el = document.createElement('div');
          el.className = 'timeline-seg';
          el.style.left = ((segStart / 1440) * 100) + '%';
          el.style.width = (((segEnd - segStart) / 1440) * 100) + '%';
          el.style.background = color;
          el.title = (sch.label || 'Slot') + ' (' + sch.startTime + ' - ' + sch.endTime + ')';
          bar.appendChild(el);
        }
      });

      const marker = document.createElement('div');
      marker.className = 'timeline-now';
      marker.style.left = ((nowMin / 1440) * 100) + '%';
      marker.title = 'Current time';
      bar.appendChild(marker);

      const activeId = findActiveScheduleId(state.config);
      const activeSch = schedules.find(s => s.id === activeId);
      document.getElementById('activeNowBadge').textContent = activeSch
        ? 'Active Now: ' + activeSch.label + ' (' + activeSch.startTime + '–' + activeSch.endTime + ')'
        : 'Active Now: Default Sound';

      document.querySelectorAll('.schedule-item').forEach(row => {
        const id = row.dataset.id;
        const isActive = id === activeId;
        row.classList.toggle('is-active', isActive);
        const badge = row.querySelector('.active-pill');
        if (badge) badge.style.display = isActive ? 'inline-flex' : 'none';
      });
    }

    function renderSchedules() {
      const list = document.getElementById('scheduleList');
      list.replaceChildren();
      const schedules = state.config.schedules || [];
      if (schedules.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = 'No time-of-day schedules yet. Click "+ Add Time Slot" to assign custom audios to specific hours.';
        list.appendChild(empty);
        renderTimeline();
        return;
      }

      schedules.forEach((sch, idx) => {
        const card = document.createElement('div');
        card.className = 'schedule-item';
        card.dataset.id = sch.id;

        const top = document.createElement('div');
        top.className = 'row space-between';

        const left = document.createElement('div');
        left.className = 'row';

        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.checked = sch.enabled !== false;
        toggle.title = 'Enable time slot';
        toggle.addEventListener('change', () => {
          sch.enabled = toggle.checked;
          renderTimeline();
          persistConfigSoon();
        });

        const labelInput = document.createElement('input');
        labelInput.type = 'text';
        labelInput.value = sch.label || '';
        labelInput.placeholder = 'Slot name (e.g. Morning)';
        labelInput.addEventListener('input', () => {
          sch.label = labelInput.value;
          renderTimeline();
          persistConfigSoon();
        });

        const overnightBadge = document.createElement('span');
        overnightBadge.className = 'badge overnight';
        overnightBadge.textContent = 'Overnight';
        const updateOvernight = () => {
          const s = parseMinutes(sch.startTime);
          const e = parseMinutes(sch.endTime);
          overnightBadge.style.display = (s !== null && e !== null && s > e) ? 'inline-flex' : 'none';
        };
        updateOvernight();

        const activePill = document.createElement('span');
        activePill.className = 'badge active active-pill';
        activePill.textContent = 'Active Now';
        activePill.style.display = 'none';

        left.append(toggle, labelInput, overnightBadge, activePill);

        const controls = document.createElement('div');
        controls.className = 'row';

        const upBtn = document.createElement('button');
        upBtn.className = 'secondary';
        upBtn.textContent = '↑';
        upBtn.disabled = idx === 0;
        upBtn.title = 'Move up (higher priority)';
        upBtn.addEventListener('click', () => {
          [schedules[idx - 1], schedules[idx]] = [schedules[idx], schedules[idx - 1]];
          renderSchedules();
          persistConfigSoon();
        });

        const downBtn = document.createElement('button');
        downBtn.className = 'secondary';
        downBtn.textContent = '↓';
        downBtn.disabled = idx === schedules.length - 1;
        downBtn.title = 'Move down';
        downBtn.addEventListener('click', () => {
          [schedules[idx], schedules[idx + 1]] = [schedules[idx + 1], schedules[idx]];
          renderSchedules();
          persistConfigSoon();
        });

        const delBtn = document.createElement('button');
        delBtn.className = 'danger';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'deleteSchedule', id: sch.id });
        });

        controls.append(upBtn, downBtn, delBtn);
        top.append(left, controls);

        const bottom = document.createElement('div');
        bottom.className = 'row space-between';

        const times = document.createElement('div');
        times.className = 'row';

        const startGroup = document.createElement('div');
        startGroup.className = 'field-group';
        const startLbl = document.createElement('span');
        startLbl.className = 'field-label';
        startLbl.textContent = 'Start Time';
        const startInput = document.createElement('input');
        startInput.type = 'time';
        startInput.value = sch.startTime || '09:00';
        startInput.addEventListener('change', () => {
          if (startInput.value) {
            sch.startTime = startInput.value;
            updateOvernight();
            renderTimeline();
            persistConfigSoon();
          }
        });
        startGroup.append(startLbl, startInput);

        const endGroup = document.createElement('div');
        endGroup.className = 'field-group';
        const endLbl = document.createElement('span');
        endLbl.className = 'field-label';
        endLbl.textContent = 'End Time';
        const endInput = document.createElement('input');
        endInput.type = 'time';
        endInput.value = sch.endTime || '17:00';
        endInput.addEventListener('change', () => {
          if (endInput.value) {
            sch.endTime = endInput.value;
            updateOvernight();
            renderTimeline();
            persistConfigSoon();
          }
        });
        endGroup.append(endLbl, endInput);

        times.append(startGroup, endGroup);

        const audioRow = document.createElement('div');
        audioRow.className = 'row';
        const clipLabel = document.createElement('span');
        clipLabel.className = 'clip-name';
        clipLabel.textContent = sch.originalName || (sch.soundPath ? 'Custom audio' : 'No audio chosen');
        clipLabel.title = sch.soundPath || '';

        const chooseBtn = document.createElement('button');
        chooseBtn.textContent = sch.soundPath ? 'Change Audio...' : 'Choose Audio...';
        chooseBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'chooseScheduleAudio', id: sch.id });
        });

        const previewBtn = document.createElement('button');
        previewBtn.className = 'secondary';
        previewBtn.textContent = 'Preview';
        previewBtn.disabled = !sch.soundPath;
        previewBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'previewSound', soundPath: sch.soundPath });
        });

        audioRow.append(clipLabel, chooseBtn, previewBtn);
        bottom.append(times, audioRow);

        card.append(top, bottom);
        list.appendChild(card);
      });

      renderTimeline();
    }

    function renderProviders() {
      const sel = document.getElementById('providerSelect');
      sel.replaceChildren();
      const autoOpt = document.createElement('option');
      autoOpt.value = 'auto';
      autoOpt.textContent = 'Auto-detect (' + (state.detectedProviderName || 'Custom') + ')';
      sel.appendChild(autoOpt);

      for (const p of state.providers || []) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.displayName;
        sel.appendChild(opt);
      }
      sel.value = state.config.provider || 'auto';

      const recipesWrap = document.getElementById('hookRecipes');
      recipesWrap.replaceChildren();
      for (const r of state.recipes || []) {
        const block = document.createElement('div');
        block.style.marginTop = '10px';

        const hdr = document.createElement('div');
        hdr.className = 'row space-between';
        const title = document.createElement('strong');
        title.textContent = r.title;
        hdr.appendChild(title);

        const actions = document.createElement('div');
        actions.className = 'row';
        if (r.id === 'antigravity-pretool') {
          const installBtn = document.createElement('button');
          installBtn.textContent = 'Install Antigravity Global Hook';
          installBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'installAntigravityHook' });
          });
          actions.appendChild(installBtn);
        } else if (r.id === 'codex-hooks') {
          const installBtn = document.createElement('button');
          installBtn.textContent = 'Install Codex Global Hook';
          installBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'installCodexHook' });
          });
          actions.appendChild(installBtn);
        }
        const copyBtn = document.createElement('button');
        copyBtn.className = 'secondary';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', async () => {
          await navigator.clipboard.writeText(r.snippet);
          copyBtn.textContent = 'Copied!';
          setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1200);
        });
        actions.appendChild(copyBtn);
        hdr.appendChild(actions);

        const notes = document.createElement('div');
        notes.className = 'subtitle';
        notes.textContent = r.notes || '';

        const code = document.createElement('pre');
        code.className = 'code-box';
        code.textContent = r.snippet;

        block.append(hdr, notes, code);
        recipesWrap.appendChild(block);
      }
    }

    function renderWatchers() {
      const list = document.getElementById('watcherList');
      list.replaceChildren();
      const watchers = state.config.customWatchers || [];
      if (watchers.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = 'No custom log watchers configured.';
        list.appendChild(empty);
        return;
      }

      watchers.forEach(w => {
        const item = document.createElement('div');
        item.className = 'watcher-item';

        const top = document.createElement('div');
        top.className = 'row space-between';
        const left = document.createElement('div');
        left.className = 'row';

        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.checked = w.enabled !== false;
        toggle.addEventListener('change', () => {
          w.enabled = toggle.checked;
          persistConfigSoon();
        });

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.value = w.name || '';
        nameInput.placeholder = 'IDE / Watcher Name';
        nameInput.addEventListener('input', () => {
          w.name = nameInput.value;
          persistConfigSoon();
        });

        left.append(toggle, nameInput);

        const delBtn = document.createElement('button');
        delBtn.className = 'danger';
        delBtn.textContent = 'Remove';
        delBtn.addEventListener('click', () => {
          state.config.customWatchers = state.config.customWatchers.filter(x => x.id !== w.id);
          renderWatchers();
          vscode.postMessage({ type: 'saveConfig', config: state.config, restartListener: true });
        });
        top.append(left, delBtn);

        const fields = document.createElement('div');
        fields.className = 'row';

        const pathInput = document.createElement('input');
        pathInput.type = 'text';
        pathInput.style.flex = '1';
        pathInput.style.minWidth = '240px';
        pathInput.value = w.logPath || '';
        pathInput.placeholder = '/path/to/ide.log';
        pathInput.addEventListener('input', () => {
          w.logPath = pathInput.value;
          persistConfigSoon();
        });

        const browseBtn = document.createElement('button');
        browseBtn.className = 'secondary';
        browseBtn.textContent = 'Browse...';
        browseBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'browseWatcherLog', id: w.id });
        });

        const patternInput = document.createElement('input');
        patternInput.type = 'text';
        patternInput.style.flex = '1';
        patternInput.style.minWidth = '220px';
        patternInput.value = w.pattern || '';
        patternInput.placeholder = 'Regex pattern (e.g. approval\\\\.request)';
        patternInput.addEventListener('input', () => {
          w.pattern = patternInput.value;
          persistConfigSoon();
        });

        const applyBtn = document.createElement('button');
        applyBtn.textContent = 'Apply';
        applyBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'saveConfig', config: state.config, restartListener: true });
        });

        fields.append(pathInput, browseBtn, patternInput, applyBtn);
        item.append(top, fields);
        list.appendChild(item);
      });
    }

    function renderAll() {
      if (!state) return;
      document.getElementById('statusText').textContent = state.statusText || 'Disabled';
      document.getElementById('defaultSoundLabel').textContent = state.config.defaultOriginalName || 'chime.wav';
      document.getElementById('notifyUnfocusedCheck').checked = Boolean(state.config.notifyOnlyWhenUnfocused);
      document.getElementById('watchCodexDesktopCheck').checked = Boolean(state.config.watchCodexDesktop);
      document.getElementById('watchChatGptDesktopCheck').checked = Boolean(state.config.watchChatGptDesktop);
      renderSchedules();
      renderProviders();
      renderWatchers();
    }

    document.getElementById('testNowBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'previewActive' });
    });
    document.getElementById('refreshBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'ready' });
    });
    document.getElementById('addScheduleBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'addSchedule' });
    });
    document.getElementById('chooseDefaultBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'chooseDefaultAudio' });
    });
    document.getElementById('previewDefaultBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'previewSound', soundPath: state?.config?.defaultSound });
    });
    document.getElementById('resetDefaultBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'resetDefaultAudio' });
    });
    document.getElementById('notifyUnfocusedCheck').addEventListener('change', ev => {
      state.config.notifyOnlyWhenUnfocused = ev.target.checked;
      vscode.postMessage({ type: 'saveConfig', config: state.config });
    });
    document.getElementById('watchCodexDesktopCheck').addEventListener('change', ev => {
      state.config.watchCodexDesktop = ev.target.checked;
      vscode.postMessage({ type: 'saveConfig', config: state.config, restartListener: true });
    });
    document.getElementById('watchChatGptDesktopCheck').addEventListener('change', ev => {
      state.config.watchChatGptDesktop = ev.target.checked;
      vscode.postMessage({ type: 'saveConfig', config: state.config, restartListener: true });
    });
    document.getElementById('providerSelect').addEventListener('change', ev => {
      state.config.provider = ev.target.value;
      vscode.postMessage({ type: 'saveConfig', config: state.config, restartListener: true });
    });
    document.getElementById('addWatcherBtn').addEventListener('click', () => {
      state.config.customWatchers = state.config.customWatchers || [];
      state.config.customWatchers.push({
        id: 'w_' + Math.random().toString(36).slice(2, 8),
        name: 'Custom IDE',
        logPath: '',
        pattern: '',
        enabled: true
      });
      renderWatchers();
    });

    window.addEventListener('message', event => {
      const msg = event.data;
      if (msg.type === 'state') {
        state = msg.payload;
        renderAll();
      }
    });

    setInterval(() => { if (state) renderTimeline(); }, 15000);
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`
}

function createWebviewManager(deps) {
  const { vscode, dataDir, clipsDir, bundledSound, homeDir, triggerScript, getStateSummary, restartListener } = deps
  let panel = null

  async function buildStatePayload() {
    const config = await loadConfig(dataDir)
    const summary = await getStateSummary(config)
    const ctx = summary.ctx
    const detected = await providers.resolveProvider({
      ...ctx,
      settings: { ...ctx.settings, provider: 'auto' }
    })
    return {
      config,
      statusText: summary.statusText,
      detectedProviderName: detected?.displayName || 'Custom',
      providers: providers.listProviders().map(p => ({
        id: p.id,
        displayName: p.displayName,
        description: p.description
      })),
      recipes: providers.getAllHookRecipes({ ...ctx, triggerScript })
    }
  }

  async function pushState() {
    if (!panel) return
    const payload = await buildStatePayload()
    panel.webview.postMessage({ type: 'state', payload })
  }

  async function open() {
    if (panel) {
      panel.reveal(vscode.ViewColumn.One)
      await pushState()
      return
    }

    const nonce = crypto.randomBytes(16).toString('base64')
    panel = vscode.window.createWebviewPanel(
      'approvalChimeConfig',
      'Approval Chime: Sounds & Schedule',
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    )
    panel.onDidDispose(() => { panel = null })
    panel.webview.html = getWebviewHtml(nonce)

    panel.webview.onDidReceiveMessage(async msg => {
      try {
        if (msg.type === 'ready') {
          await pushState()
        } else if (msg.type === 'saveConfig') {
          await saveConfig(dataDir, msg.config)
          deps.onConfigSaved?.()
          if (msg.restartListener) {
            await restartListener()
            await pushState()
          }
        } else if (msg.type === 'addSchedule') {
          const config = await loadConfig(dataDir)
          const id = createId('sch')
          config.schedules.push({
            id,
            label: `Schedule ${config.schedules.length + 1}`,
            startTime: '09:00',
            endTime: '17:00',
            soundPath: '',
            originalName: '',
            enabled: true
          })
          await saveConfig(dataDir, config)
          await pushState()
        } else if (msg.type === 'deleteSchedule') {
          const config = await loadConfig(dataDir)
          const target = config.schedules.find(s => s.id === msg.id)
          config.schedules = config.schedules.filter(s => s.id !== msg.id)
          await saveConfig(dataDir, config)
          if (target?.soundPath && target.soundPath.startsWith(clipsDir)) {
            await fs.rm(target.soundPath, { force: true }).catch(() => {})
          }
          await pushState()
        } else if (msg.type === 'chooseScheduleAudio') {
          const pick = await vscode.window.showOpenDialog({
            canSelectMany: false,
            filters: { Audio: AUDIO_EXTENSIONS }
          })
          if (!pick) return
          const input = pick[0].fsPath
          const config = await loadConfig(dataDir)
          const target = config.schedules.find(s => s.id === msg.id)
          if (!target) return
          const output = path.join(clipsDir, `${target.id}.wav`)
          await convertToWav(input, output, dataDir)
          target.soundPath = output
          target.originalName = path.basename(input)
          await saveConfig(dataDir, config)
          await pushState()
        } else if (msg.type === 'chooseDefaultAudio') {
          const pick = await vscode.window.showOpenDialog({
            canSelectMany: false,
            filters: { Audio: AUDIO_EXTENSIONS }
          })
          if (!pick) return
          const input = pick[0].fsPath
          const config = await loadConfig(dataDir)
          await convertToWav(input, config.defaultSound, dataDir)
          config.defaultOriginalName = path.basename(input)
          await saveConfig(dataDir, config)
          await pushState()
        } else if (msg.type === 'resetDefaultAudio') {
          const config = await loadConfig(dataDir)
          await convertToWav(bundledSound, config.defaultSound, dataDir)
          config.defaultOriginalName = 'chime.wav'
          await saveConfig(dataDir, config)
          await playSound(config.defaultSound)
          await pushState()
        } else if (msg.type === 'previewSound') {
          if (msg.soundPath) await playSound(msg.soundPath)
        } else if (msg.type === 'previewActive') {
          const config = await loadConfig(dataDir)
          const { soundPath } = resolveSoundForTime(config)
          if (soundPath) await playSound(soundPath)
        } else if (msg.type === 'browseWatcherLog') {
          const pick = await vscode.window.showOpenDialog({ canSelectMany: false })
          if (!pick) return
          const config = await loadConfig(dataDir)
          const target = config.customWatchers.find(w => w.id === msg.id)
          if (target) {
            target.logPath = pick[0].fsPath
            await saveConfig(dataDir, config)
            await pushState()
          }
        } else if (msg.type === 'installAntigravityHook') {
          const hooksPath = await installAntigravityHook(homeDir, triggerScript)
          vscode.window.showInformationMessage(`Approval Chime hook installed in ${hooksPath}`)
        } else if (msg.type === 'installCodexHook') {
          const { hooksPath } = await installCodexHook(homeDir, triggerScript)
          vscode.window.showInformationMessage(`Codex hook installed in ${hooksPath}. Run /hooks in Codex to trust it.`)
        }
      } catch (err) {
        vscode.window.showErrorMessage(`Approval Chime — ${err.message}`)
      }
    })
  }

  return { open, pushState, installAntigravityHook, installCodexHook }
}

module.exports = {
  createWebviewManager,
  installAntigravityHook,
  installCodexHook,
  ensureTomlFeaturesHooks,
  getWebviewHtml
}
