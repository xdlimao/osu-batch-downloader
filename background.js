let cancelRequested = false;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function setState(patch) {
  const { batchState = {} } = await chrome.storage.local.get("batchState");
  const next = { ...batchState, ...patch };
  await chrome.storage.local.set({ batchState: next });
  return next;
}

async function appendLog(text, type = "") {
  const { batchState = {} } = await chrome.storage.local.get("batchState");
  const logs = Array.isArray(batchState.logs) ? batchState.logs : [];
  const time = new Date().toLocaleTimeString("pt-BR");
  logs.push({ text: `[${time}] ${text}`, type });
  await chrome.storage.local.set({
    batchState: { ...batchState, logs: logs.slice(-80) }
  });
}

async function checkOsuLogin() {
  try {
    const res = await fetch("https://osu.ppy.sh/beatmapsets", {
      method: "GET",
      credentials: "include",
      cache: "no-store"
    });

    if (!res.ok) return { loggedIn: false };

    const html = await res.text();
    const isLoggedIn =
      html.includes('data-is-current-user="1"') ||
      html.includes("js-logout-link") ||
      html.includes("u-current-user-avatar");

    if (!isLoggedIn) {
      return { loggedIn: false };
    }

    const userMatch = html.match(
      /simple-menu__header-icon[^>]*>\s*<div class="u-relative">([^<]+)<\/div>/
    );
    return {
      loggedIn: true,
      username: userMatch ? userMatch[1].trim() : null
    };
  } catch (err) {
    return { loggedIn: false, error: err.message };
  }
}

function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("Tempo limite ao carregar a página"));
    }, timeoutMs);

    function listener(updatedId, changeInfo) {
      if (updatedId === tabId && changeInfo.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }

    chrome.tabs.onUpdated.addListener(listener);
  });
}

function waitForDownloadStart(timeoutMs = 10000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.downloads.onCreated.removeListener(listener);
      resolve(false);
    }, timeoutMs);

    function listener() {
      clearTimeout(timer);
      chrome.downloads.onCreated.removeListener(listener);
      resolve(true);
    }

    chrome.downloads.onCreated.addListener(listener);
  });
}

// Função injetada na página do beatmapset para clicar no botão real
function clickDownloadButtonInPage(preferNoVideo) {
  return new Promise((resolve) => {
    const maxAttempts = 20; // até ~10 segundos
    let attempts = 0;

    const interval = setInterval(() => {
      attempts++;

      const noVideoBtn = document.querySelector(
        'a.btn-osu-big--beatmapset-header[href*="/download?noVideo=1"]'
      );
      const videoBtn = document.querySelector(
        'a.btn-osu-big--beatmapset-header[href*="/download"]:not([href*="noVideo=1"])'
      );

      let target = null;
      let mode = "";

      if (preferNoVideo) {
        if (noVideoBtn) {
          target = noVideoBtn;
          mode = "sem vídeo";
        } else if (videoBtn && attempts >= 4) {
          // Se o mapa não tiver vídeo, só existe o botão padrão /download
          target = videoBtn;
          mode = "padrão (sem vídeo disponível)";
        }
      } else {
        if (videoBtn) {
          target = videoBtn;
          mode = "com vídeo";
        } else if (noVideoBtn && attempts >= 4) {
          target = noVideoBtn;
          mode = "sem vídeo (fallback)";
        }
      }

      if (target) {
        clearInterval(interval);
        target.click();
        resolve({ clicked: true, mode, href: target.href });
        return;
      }

      if (attempts >= maxAttempts) {
        clearInterval(interval);
        resolve({
          clicked: false,
          reason: "Botão de download não encontrado na página"
        });
      }
    }, 500);
  });
}

async function processBeatmap(id, noVideo) {
  const pageUrl = `https://osu.ppy.sh/beatmapsets/${id}`;
  let tabId = null;

  try {
    const tab = await chrome.tabs.create({ url: pageUrl, active: false });
    tabId = tab.id;

    await waitForTabComplete(tabId);

    const downloadPromise = waitForDownloadStart(8000);

    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: clickDownloadButtonInPage,
      args: [noVideo]
    });

    if (!result?.clicked) {
      throw new Error(result?.reason || "Falha ao clicar no botão");
    }

    const started = await downloadPromise;
    if (started) {
      await appendLog(`#${id} baixando (${result.mode})`, "ok");
    } else {
      await appendLog(
        `#${id} clicado (${result.mode}), mas o download não confirmou em 8s`,
        "err"
      );
    }
  } finally {
    if (tabId !== null) {
      // Pequena folga para não interromper o início da requisição
      await sleep(1000);
      try {
        await chrome.tabs.remove(tabId);
      } catch (_) {}
    }
  }
}

async function startBatch(ids, noVideo, delayMs) {
  cancelRequested = false;

  await chrome.storage.local.set({
    batchState: {
      running: true,
      total: ids.length,
      current: 0,
      statusMessage: `Iniciando (${ids.length} beatmaps)...`,
      logs: []
    }
  });

  await appendLog(
    `Fila iniciada: ${ids.length} mapa(s) | ${noVideo ? "sem vídeo" : "com vídeo"} | timeout: ${delayMs / 1000}s`
  );

  for (let i = 0; i < ids.length; i++) {
    if (cancelRequested) {
      await appendLog("Downloads cancelados pelo usuário.", "err");
      await setState({
        running: false,
        statusMessage: `Cancelado em ${i} / ${ids.length}`
      });
      return;
    }

    const id = ids[i];
    try {
      await setState({
        statusMessage: `Abrindo e baixando #${id} (${i + 1}/${ids.length})...`
      });
      await processBeatmap(id, noVideo);
    } catch (err) {
      await appendLog(`Erro em #${id}: ${err.message}`, "err");
    }

    const done = i + 1;
    await setState({
      current: done,
      statusMessage:
        done < ids.length
          ? `Concluído ${done}/${ids.length} — aguardando ${delayMs / 1000}s...`
          : `Finalizado! (${done}/${ids.length})`
    });

    if (done < ids.length) {
      await sleep(delayMs);
    }
  }

  await appendLog("Fila finalizada!", "ok");
  await setState({ running: false });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "checkLogin") {
    checkOsuLogin().then(sendResponse);
    return true;
  }

  if (message.action === "startBatch") {
    startBatch(message.ids, message.noVideo, message.delayMs);
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === "cancelBatch") {
    cancelRequested = true;
    sendResponse({ ok: true });
    return false;
  }
});