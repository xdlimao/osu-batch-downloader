const loginStatusEl = document.getElementById("loginStatus");
const linksEl = document.getElementById("links");
const noVideoEl = document.getElementById("noVideo");
const delaySecEl = document.getElementById("delaySec");
const startBtn = document.getElementById("startBtn");
const cancelBtn = document.getElementById("cancelBtn");
const progressFill = document.getElementById("progressFill");
const progressText = document.getElementById("progressText");
const logEl = document.getElementById("log");

function extractBeatmapsetIds(rawText) {
  const ids = new Set();

  // Captura /beatmapsets/12345 ou /s/12345
  const urlRegex = /osu\.ppy\.sh\/(?:beatmapsets|s)\/(\d+)/gi;
  let match;
  while ((match = urlRegex.exec(rawText)) !== null) {
    ids.add(match[1]);
  }

  // Também aceita IDs numéricos puros (um por linha)
  const lines = rawText.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\d{4,}$/.test(trimmed)) {
      ids.add(trimmed);
    }
  }

  return Array.from(ids);
}

function renderState(state) {
  if (!state) return;

  const { running, total, current, logs, statusMessage } = state;
  startBtn.disabled = running;
  cancelBtn.disabled = !running;

  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  progressFill.style.width = `${pct}%`;
  progressText.textContent = statusMessage || `${current} / ${total}`;

  if (Array.isArray(logs)) {
    logEl.innerHTML = logs
      .slice(-40)
      .map((item) => `<div class="${item.type || ""}">${item.text}</div>`)
      .join("");
    logEl.scrollTop = logEl.scrollHeight;
  }
}

async function checkLoginUI() {
  loginStatusEl.className = "badge checking";
  loginStatusEl.textContent = "Verificando...";

  const res = await chrome.runtime.sendMessage({ action: "checkLogin" });
  if (res?.loggedIn) {
    loginStatusEl.className = "badge online";
    loginStatusEl.textContent = res.username ? `Logado: ${res.username}` : "Logado";
  } else {
    loginStatusEl.className = "badge offline";
    loginStatusEl.textContent = "Não logado";
  }
  return Boolean(res?.loggedIn);
}

startBtn.addEventListener("click", async () => {
  const ids = extractBeatmapsetIds(linksEl.value);
  if (ids.length === 0) {
    progressText.textContent = "Nenhum link ou ID válido encontrado.";
    return;
  }

  const loggedIn = await checkLoginUI();
  if (!loggedIn) {
    progressText.textContent = "Faça login em osu.ppy.sh antes de baixar.";
    return;
  }

  const noVideo = noVideoEl.checked;
  const delaySec = Math.max(1, Number(delaySecEl.value) || 3);

  await chrome.storage.local.set({
    lastLinks: linksEl.value,
    noVideo,
    delaySec
  });

  chrome.runtime.sendMessage({
    action: "startBatch",
    ids,
    noVideo,
    delayMs: delaySec * 1000
  });
});

cancelBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "cancelBatch" });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.batchState) {
    renderState(changes.batchState.newValue);
  }
});

(async function init() {
  const saved = await chrome.storage.local.get([
    "lastLinks",
    "noVideo",
    "delaySec",
    "batchState"
  ]);

  if (saved.lastLinks) linksEl.value = saved.lastLinks;
  if (typeof saved.noVideo === "boolean") noVideoEl.checked = saved.noVideo;
  if (saved.delaySec) delaySecEl.value = saved.delaySec;
  if (saved.batchState) renderState(saved.batchState);

  checkLoginUI();
})();