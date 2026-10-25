const state = {
  dashboard: null,
  paletteOpen: false,
  paletteIndex: 0,
  filteredActions: [],
  theme: localStorage.getItem("daily-driver-theme") || "default",
};

const actions = [
  { id: "refresh", label: "Refresh dashboard", shortcut: "R" },
  { id: "github", label: "Focus GitHub card", shortcut: "G" },
  { id: "leetcode", label: "Focus LeetCode card", shortcut: "L" },
  { id: "palette", label: "Close command palette", shortcut: "Esc" },
  { id: "theme", label: "Toggle theme", shortcut: "T" },
];

const clock = document.getElementById("clock");
const dateLine = document.getElementById("date-line");
const githubCard = document.getElementById("github-card");
const leetcodeCard = document.getElementById("leetcode-card");
const githubGraph = document.getElementById("github-graph");
const leetcodeGraph = document.getElementById("leetcode-graph");
const githubStats = document.getElementById("github-stats");
const leetcodeStats = document.getElementById("leetcode-stats");
const githubHeadline = document.getElementById("github-headline");
const leetcodeHeadline = document.getElementById("leetcode-headline");
const githubName = document.getElementById("github-name");
const leetcodeName = document.getElementById("leetcode-name");
const githubLink = document.getElementById("github-link");
const leetcodeLink = document.getElementById("leetcode-link");
const githubPill = document.getElementById("github-pill");
const leetcodePill = document.getElementById("leetcode-pill");
const shortcutList = document.getElementById("shortcut-list");
const sourceBadge = document.getElementById("source-badge");
const paletteOverlay = document.getElementById("palette-overlay");
const paletteInput = document.getElementById("palette-input");
const paletteList = document.getElementById("palette-list");

const formatMetric = (value) => (value == null ? "—" : value.toLocaleString());

const updateClock = () => {
  const now = new Date();
  clock.textContent = now.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  dateLine.textContent = now.toLocaleDateString([], {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
};

const setTheme = (theme) => {
  state.theme = theme;
  localStorage.setItem("daily-driver-theme", theme);
  document.documentElement.dataset.theme = theme;
};

const renderShortcutList = (items) => {
  shortcutList.innerHTML = items
    .map(
      (item) => `
        <div class="shortcut">
          <strong>${item.key}</strong>
          <span>${item.label}</span>
        </div>
      `,
    )
    .join("");
};

const levelForCount = (count, max) => {
  if (!count) return 0;
  if (max <= 1) return 4;
  const ratio = count / max;
  if (ratio < 0.25) return 1;
  if (ratio < 0.5) return 2;
  if (ratio < 0.75) return 3;
  return 4;
};

const renderGraph = (container, series) => {
  const max = Math.max(1, ...series.map((item) => item.count || 0));
  container.innerHTML = series
    .map((item) => {
      const level = levelForCount(item.count || 0, max);
      const title = `${item.date}: ${item.count || 0}`;
      return `<div class="cell" data-level="${level}" title="${title}" aria-label="${title}"></div>`;
    })
    .join("");
};

const renderStats = (container, stats) => {
  container.innerHTML = Object.entries(stats)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(
      ([label, value]) => `
        <div class="metric">
          <strong>${formatMetric(value)}</strong>
          <span>${label.replace(/_/g, " ")}</span>
        </div>
      `,
    )
    .join("");
};

const renderDashboard = (dashboard) => {
  state.dashboard = dashboard;
  sourceBadge.textContent = dashboard.mode;
  renderShortcutList(dashboard.shortcuts);

  const github = dashboard.github;
  githubName.textContent = github.name;
  githubHeadline.textContent = github.headline;
  githubLink.href = github.profile_url || "#";
  githubLink.textContent = github.username || "Profile";
  githubPill.textContent = github.today.active
    ? `${github.today.label}: ${github.today.count}`
    : `${github.today.label}: no`;
  renderStats(githubStats, github.stats);
  renderGraph(githubGraph, github.graph);

  const leetcode = dashboard.leetcode;
  leetcodeName.textContent = leetcode.name;
  leetcodeHeadline.textContent = leetcode.headline;
  leetcodeLink.href = leetcode.profile_url || "#";
  leetcodeLink.textContent = leetcode.username || "Profile";
  leetcodePill.textContent = leetcode.today.active
    ? `${leetcode.today.label}: ${leetcode.today.count}`
    : `${leetcode.today.label}: no`;
  renderStats(leetcodeStats, leetcode.stats);
  renderGraph(leetcodeGraph, leetcode.graph);

  populatePalette();
};

const populatePalette = () => {
  const query = paletteInput.value.trim().toLowerCase();
  state.filteredActions = actions.filter((action) => action.label.toLowerCase().includes(query));
  state.paletteIndex = Math.min(state.paletteIndex, Math.max(state.filteredActions.length - 1, 0));

  paletteList.innerHTML = state.filteredActions
    .map(
      (action, index) => `
        <button class="palette-item ${index === state.paletteIndex ? "is-active" : ""}" data-action-id="${action.id}">
          <strong>${action.label}</strong>
          <span>${action.shortcut}</span>
        </button>
      `,
    )
    .join("");
};

const openPalette = () => {
  state.paletteOpen = true;
  paletteOverlay.classList.remove("hidden");
  paletteOverlay.setAttribute("aria-hidden", "false");
  paletteInput.value = "";
  state.paletteIndex = 0;
  populatePalette();
  window.setTimeout(() => paletteInput.focus(), 0);
};

const closePalette = () => {
  state.paletteOpen = false;
  paletteOverlay.classList.add("hidden");
  paletteOverlay.setAttribute("aria-hidden", "true");
};

const focusCard = (card) => {
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.focus({ preventScroll: true });
};

const refreshDashboard = async () => {
  const response = await fetch("/api/dashboard", { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Dashboard request failed: ${response.status}`);
  }
  const dashboard = await response.json();
  renderDashboard(dashboard);
};

const runAction = (actionId) => {
  if (actionId === "refresh") {
    refreshDashboard().catch(showError);
  } else if (actionId === "github") {
    focusCard(githubCard);
  } else if (actionId === "leetcode") {
    focusCard(leetcodeCard);
  } else if (actionId === "theme") {
    setTheme(state.theme === "default" ? "alt" : "default");
  } else if (actionId === "palette") {
    closePalette();
  }
};

const showError = (error) => {
  dateLine.textContent = error.message;
  githubPill.textContent = "Unable to load GitHub data";
  leetcodePill.textContent = "Unable to load LeetCode data";
};

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (button) {
    runAction(button.dataset.action);
    return;
  }

  const paletteItem = event.target.closest("[data-action-id]");
  if (paletteItem) {
    runAction(paletteItem.dataset.actionId);
    closePalette();
  }
});

document.addEventListener("keydown", (event) => {
  if (state.paletteOpen) {
    if (event.key === "Escape") {
      event.preventDefault();
      closePalette();
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      state.paletteIndex = Math.min(state.paletteIndex + 1, Math.max(state.filteredActions.length - 1, 0));
      populatePalette();
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      state.paletteIndex = Math.max(state.paletteIndex - 1, 0);
      populatePalette();
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      const action = state.filteredActions[state.paletteIndex];
      if (action) {
        runAction(action.id);
        closePalette();
      }
    }
    return;
  }

  if (event.key === "?" || (event.key === "/" && !event.metaKey && !event.ctrlKey)) {
    event.preventDefault();
    openPalette();
    return;
  }

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openPalette();
    return;
  }

  if (event.key.toLowerCase() === "r" && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    refreshDashboard().catch(showError);
  }

  if (event.key.toLowerCase() === "g" && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    focusCard(githubCard);
  }

  if (event.key.toLowerCase() === "l" && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    focusCard(leetcodeCard);
  }

  if (event.key.toLowerCase() === "t" && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    runAction("theme");
  }
});

paletteInput.addEventListener("input", populatePalette);
paletteOverlay.addEventListener("click", (event) => {
  if (event.target === paletteOverlay) {
    closePalette();
  }
});

setTheme(state.theme);
updateClock();
window.setInterval(updateClock, 1000);
refreshDashboard().catch(showError);
