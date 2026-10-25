(() => {
  const STORAGE_KEY = "daily-driver.ui.v1";
  const ACCENTS = ["var(--accent)", "var(--accent-2)", "var(--accent-3)", "var(--accent-4)"];
  const THEMES = ["paper", "night", "calm"];

  const state = {
    data: null,
    theme: "paper",
    density: "balanced",
    selectedWidgetId: null,
    widgetOrder: ["summary", "github", "leetcode", "integrations"],
    hiddenWidgets: [],
    widgetAccents: {
      summary: 0,
      github: 1,
      leetcode: 2,
      integrations: 3,
    },
    paletteOpen: false,
    helpOpen: false,
    commands: [],
    commandIndex: 0,
  };

  const widgetRegistry = {
    summary: {
      id: "summary",
      title: "Signal board",
      subtitle: "A compact read of your current dashboard state.",
      span: 8,
      render: renderSummaryWidget,
    },
    github: {
      id: "github",
      title: "GitHub",
      subtitle: "Commit rhythm, streaks, and repository breadth.",
      span: 4,
      render: renderGitHubWidget,
    },
    leetcode: {
      id: "leetcode",
      title: "LeetCode",
      subtitle: "Problem solving throughput and contest profile.",
      span: 4,
      render: renderLeetCodeWidget,
    },
    integrations: {
      id: "integrations",
      title: "Integrations",
      subtitle: "A registry of the data sources feeding the view.",
      span: 8,
      render: renderIntegrationsWidget,
    },
  };

  const controls = {};

  document.addEventListener("DOMContentLoaded", bootstrap);

  function bootstrap() {
    controls.app = document.getElementById("app");
    controls.hero = document.getElementById("hero");
    controls.widgetGrid = document.getElementById("widget-grid");
    controls.modeValue = document.getElementById("mode-value");
    controls.timeValue = document.getElementById("time-value");
    controls.githubQuick = document.getElementById("github-quick");
    controls.leetcodeQuick = document.getElementById("leetcode-quick");
    controls.layoutValue = document.getElementById("layout-value");
    controls.refreshButton = document.getElementById("refresh-button");
    controls.themeButton = document.getElementById("theme-button");
    controls.densityButton = document.getElementById("density-button");
    controls.paletteButton = document.getElementById("palette-button");
    controls.resetButton = document.getElementById("reset-button");
    controls.helpButton = document.getElementById("help-button");
    controls.connectionPill = document.getElementById("connection-pill");
    controls.shortcutLine = document.getElementById("shortcut-line");
    controls.paletteOverlay = document.getElementById("palette-overlay");
    controls.paletteInput = document.getElementById("palette-input");
    controls.paletteList = document.getElementById("palette-list");
    controls.paletteClose = document.getElementById("palette-close");
    controls.helpOverlay = document.getElementById("help-overlay");
    controls.helpClose = document.getElementById("help-close");
    controls.helpGrid = document.getElementById("help-grid");

    loadState();
    applyState();
    bindEvents();
    installShortcuts();
    buildCommandList();
    renderHelp();
    refreshDashboard();

    window.DailyDriver = {
      refresh: refreshDashboard,
      setTheme: setTheme,
      toggleDensity: toggleDensity,
      resetLayout: resetLayout,
      state,
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return;
      }

      const saved = JSON.parse(raw);
      if (saved.theme) {
        state.theme = saved.theme;
      }
      if (saved.density) {
        state.density = saved.density;
      }
      if (Array.isArray(saved.widgetOrder) && saved.widgetOrder.length) {
        state.widgetOrder = saved.widgetOrder.filter((id) => widgetRegistry[id]);
      }
      if (Array.isArray(saved.hiddenWidgets)) {
        state.hiddenWidgets = saved.hiddenWidgets.filter((id) => widgetRegistry[id]);
      }
      if (saved.widgetAccents && typeof saved.widgetAccents === "object") {
        state.widgetAccents = { ...state.widgetAccents, ...saved.widgetAccents };
      }
    } catch (error) {
      console.warn("Failed to load dashboard state", error);
    }
  }

  function saveState() {
    const snapshot = {
      theme: state.theme,
      density: state.density,
      widgetOrder: state.widgetOrder,
      hiddenWidgets: state.hiddenWidgets,
      widgetAccents: state.widgetAccents,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  }

  function applyState() {
    document.body.dataset.theme = state.theme;
    document.body.classList.toggle("compact", state.density === "compact");
    controls.layoutValue.textContent = state.density === "compact" ? "Compact" : "Balanced";
    controls.shortcutLine.textContent = "Ctrl/⌘+K opens commands. Press ? for help. Focus with G, L, and S.";
    controls.themeButton.textContent = `Theme: ${state.theme}`;
    controls.densityButton.textContent = state.density === "compact" ? "Density: Compact" : "Density: Balanced";
  }

  function bindEvents() {
    controls.refreshButton.addEventListener("click", refreshDashboard);
    controls.themeButton.addEventListener("click", cycleTheme);
    controls.densityButton.addEventListener("click", toggleDensity);
    controls.paletteButton.addEventListener("click", openPalette);
    controls.resetButton.addEventListener("click", resetLayout);
    controls.helpButton.addEventListener("click", openHelp);
    controls.paletteClose.addEventListener("click", closePalette);
    controls.helpClose.addEventListener("click", closeHelp);
    controls.paletteOverlay.addEventListener("click", (event) => {
      if (event.target === controls.paletteOverlay) {
        closePalette();
      }
    });
    controls.helpOverlay.addEventListener("click", (event) => {
      if (event.target === controls.helpOverlay) {
        closeHelp();
      }
    });
    controls.paletteInput.addEventListener("input", renderPalette);
    controls.paletteInput.addEventListener("keydown", handlePaletteKeyboard);
    document.addEventListener("keydown", handleGlobalKeyboard);
    window.addEventListener("resize", syncHeroTime);
  }

  function installShortcuts() {
    syncHeroTime();
    window.setInterval(syncHeroTime, 30000);
  }

  async function refreshDashboard() {
    setStatus("Refreshing data");
    try {
      const response = await fetch("/api/dashboard", { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`Request failed with ${response.status}`);
      }

      state.data = await response.json();
      controls.modeValue.textContent = state.data.mode === "live" ? "Live" : "Demo";
      controls.githubQuick.textContent = `${state.data.github.today.count} commits`;
      controls.leetcodeQuick.textContent = `${state.data.leetcode.today.count} solves`;
      controls.connectionPill.textContent = state.data.mode === "live" ? "Live data" : "Demo data";
      controls.connectionPill.style.color = state.data.mode === "live" ? "var(--accent)" : "var(--accent-3)";
      controls.shortcutLine.textContent = `${state.data.shortcuts.map((item) => `${item.key} ${item.label}`).join(" · ")}`;
      buildCommandList();
      renderWidgets();
      setStatus(`Updated ${formatClock(new Date())}`);
    } catch (error) {
      console.error(error);
      setStatus("Using cached demo-friendly fallback");
      controls.connectionPill.textContent = "Offline";
      controls.connectionPill.style.color = "var(--accent-3)";
      state.data = buildFallbackData();
      controls.modeValue.textContent = "Demo";
      controls.githubQuick.textContent = `${state.data.github.today.count} commits`;
      controls.leetcodeQuick.textContent = `${state.data.leetcode.today.count} solves`;
      renderWidgets();
    }
  }

  function buildFallbackData() {
    const stamp = new Date();
    return {
      mode: "demo",
      generated_at: stamp.toISOString(),
      server_time: stamp.toISOString(),
      github: {
        source: "demo",
        name: "GitHub",
        username: "demo-user",
        headline: "No commits yet today",
        today: { label: "Committed today", active: false, count: 0 },
        stats: { followers: 128, public_repos: 42, streak: 7, best_streak: 11 },
        graph: sampleSeries(28, 0.65),
      },
      leetcode: {
        source: "demo",
        name: "LeetCode",
        username: "demo-user",
        headline: "1 solve today",
        today: { label: "Solved today", active: true, count: 1 },
        stats: { solved: 368, easy: 171, medium: 173, hard: 24, streak: 9, best_streak: 19, rating: 1820 },
        graph: sampleSeries(28, 0.52),
      },
      shortcuts: [],
    };
  }

  function renderWidgets() {
    if (!state.data) {
      return;
    }

    const order = state.widgetOrder.filter((widgetId) => widgetRegistry[widgetId]);
    controls.widgetGrid.innerHTML = "";

    for (const widgetId of order) {
      const widget = widgetRegistry[widgetId];
      const isHidden = state.hiddenWidgets.includes(widgetId);
      const accent = ACCENTS[state.widgetAccents[widgetId] % ACCENTS.length];
      const element = widget.render({
        widget,
        accent,
        hidden: isHidden,
        selected: state.selectedWidgetId === widgetId,
        data: state.data,
        api: {
          focus: () => focusWidget(widgetId),
          hide: () => hideWidget(widgetId),
          show: () => showWidget(widgetId),
          moveLeft: () => moveWidget(widgetId, -1),
          moveRight: () => moveWidget(widgetId, 1),
          cycleAccent: () => cycleAccent(widgetId),
        },
      });
      controls.widgetGrid.appendChild(element);
    }
    saveState();
  }

  function renderSummaryWidget({ widget, accent, hidden, selected, data, api }) {
    const element = createWidgetShell(widget, accent, hidden, selected);
    const body = document.createElement("div");
    body.className = "widget-body";

    const summary = document.createElement("p");
    summary.className = "widget-note";
    summary.textContent =
      data.mode === "live"
        ? "Live integrations are connected. Use the command palette to rebalance the layout without leaving the keyboard."
        : "Demo data keeps the dashboard useful without credentials. Connect live services later without changing the layout.";

    const metrics = document.createElement("div");
    metrics.className = "widget-metrics";

    const summaryItems = [
      ["Generated", formatDateTime(data.generated_at)],
      ["Server", formatDateTime(data.server_time)],
      ["Theme", state.theme],
      ["Density", state.density],
    ];

    for (const [label, value] of summaryItems) {
      metrics.appendChild(metricBlock(label, value));
    }

    const shortcutStrip = document.createElement("div");
    shortcutStrip.className = "widget-pills";
    for (const command of ["Ctrl/⌘+K", "G", "L", "?", "Alt+←/→"]) {
      const pill = document.createElement("span");
      pill.className = "widget-pill";
      pill.textContent = command;
      shortcutStrip.appendChild(pill);
    }

    body.append(summary, metrics, shortcutStrip);
    element.append(body);
    return element;
  }

  function renderGitHubWidget({ widget, accent, hidden, selected, data, api }) {
    const github = data.github;
    const element = createWidgetShell(widget, accent, hidden, selected);
    const body = document.createElement("div");
    body.className = "widget-body";

    body.append(
      sparkline(github.graph, accent),
      metricsFromEntries([
        [github.today.label, `${github.today.count}`],
        ["Followers", `${github.stats.followers}`],
        ["Repos", `${github.stats.public_repos}`],
        ["Streak", `${github.stats.streak} days`],
      ]),
      noteBlock(github.headline)
    );

    element.append(body);
    return element;
  }

  function renderLeetCodeWidget({ widget, accent, hidden, selected, data, api }) {
    const leetcode = data.leetcode;
    const element = createWidgetShell(widget, accent, hidden, selected);
    const body = document.createElement("div");
    body.className = "widget-body";

    body.append(
      sparkline(leetcode.graph, accent),
      metricsFromEntries([
        [leetcode.today.label, `${leetcode.today.count}`],
        ["Solved", `${leetcode.stats.solved}`],
        ["Contest rating", `${leetcode.stats.rating}`],
        ["Best streak", `${leetcode.stats.best_streak}`],
      ]),
      noteBlock(leetcode.headline)
    );

    const breakdown = document.createElement("div");
    breakdown.className = "widget-pills";
    for (const [label, value] of [
      ["Easy", leetcode.stats.easy],
      ["Medium", leetcode.stats.medium],
      ["Hard", leetcode.stats.hard],
    ]) {
      const pill = document.createElement("span");
      pill.className = "widget-pill";
      pill.textContent = `${label} ${value}`;
      breakdown.appendChild(pill);
    }
    body.insertBefore(breakdown, body.lastElementChild);

    element.append(body);
    return element;
  }

  function renderIntegrationsWidget({ widget, accent, hidden, selected, data, api }) {
    const element = createWidgetShell(widget, accent, hidden, selected);
    const body = document.createElement("div");
    body.className = "widget-body";

    const list = document.createElement("div");
    list.className = "integration-list";
    const rows = [
      ["GitHub", data.github.source, data.github.headline],
      ["LeetCode", data.leetcode.source, data.leetcode.headline],
      ["Open slots", "ready", "Add future integrations without changing the shell."],
    ];

    for (const [name, status, detail] of rows) {
      const row = document.createElement("div");
      row.className = "integration-row";

      const meta = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = name;
      const subtitle = document.createElement("small");
      subtitle.textContent = detail;
      meta.append(title, subtitle);

      const pill = document.createElement("span");
      pill.className = "widget-pill";
      pill.textContent = status;

      row.append(meta, pill);
      list.append(row);
    }

    const note = document.createElement("p");
    note.className = "widget-note";
    note.textContent =
      "Widgets are data-driven, can be reordered from the keyboard, and expose a small action surface for future integrations.";

    body.append(list, note);
    element.append(body);
    return element;
  }

  function createWidgetShell(widget, accent, hidden, selected) {
    const element = document.createElement("article");
    element.className = "panel widget";
    element.id = `widget-${widget.id}`;
    element.dataset.span = widget.span;
    element.style.setProperty("--widget-accent", accent);
    element.tabIndex = 0;
    element.setAttribute("aria-label", widget.title);
    element.setAttribute("aria-hidden", hidden ? "true" : "false");
    element.classList.toggle("is-hidden", hidden);
    element.classList.toggle("is-focused", selected);

    const head = document.createElement("div");
    head.className = "widget-head";

    const titleGroup = document.createElement("div");
    const title = document.createElement("h3");
    title.className = "widget-title";
    title.textContent = widget.title;
    const subtitle = document.createElement("p");
    subtitle.className = "widget-subtitle";
    subtitle.textContent = widget.subtitle;
    titleGroup.append(title, subtitle);

    const actions = document.createElement("div");
    actions.className = "widget-actions";
    actions.append(
      actionButton("Focus", () => focusWidget(widget.id), "is-primary"),
      actionButton(hidden ? "Show" : "Hide", () => toggleWidgetVisibility(widget.id), hidden ? "is-primary" : ""),
      actionButton("Left", () => moveWidget(widget.id, -1), ""),
      actionButton("Right", () => moveWidget(widget.id, 1), ""),
      actionButton("Accent", () => cycleAccent(widget.id), "")
    );

    head.append(titleGroup, actions);
    element.append(head);
    return element;
  }

  function actionButton(label, action, className) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `widget-action ${className}`.trim();
    button.textContent = label;
    button.addEventListener("click", action);
    return button;
  }

  function actionRow(api) {
    const row = document.createElement("div");
    row.className = "widget-actions";
    row.append(
      actionButton("Focus", api.focus, "is-primary"),
      actionButton("Move left", api.moveLeft, ""),
      actionButton("Move right", api.moveRight, ""),
      actionButton("Accent", api.cycleAccent, "")
    );
    return row;
  }

  function metricBlock(label, value) {
    const block = document.createElement("div");
    block.className = "widget-metric";
    const metricLabel = document.createElement("span");
    metricLabel.className = "widget-metric-label";
    metricLabel.textContent = label;
    const metricValue = document.createElement("span");
    metricValue.className = "widget-metric-value";
    metricValue.textContent = value;
    block.append(metricLabel, metricValue);
    return block;
  }

  function metricsFromEntries(entries) {
    const group = document.createElement("div");
    group.className = "widget-metrics";
    for (const [label, value] of entries) {
      group.append(metricBlock(label, value));
    }
    return group;
  }

  function noteBlock(text) {
    const paragraph = document.createElement("p");
    paragraph.className = "widget-note";
    paragraph.textContent = text;
    return paragraph;
  }

  function sparkline(series, accent) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("sparkline");
    svg.setAttribute("viewBox", "0 0 320 96");
    svg.setAttribute("preserveAspectRatio", "none");

    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    const fill = document.createElementNS("http://www.w3.org/2000/svg", "path");
    const points = series.map((item) => item.count ?? 0);
    const min = Math.min(...points, 0);
    const max = Math.max(...points, 1);
    const width = 320;
    const height = 96;
    const step = points.length > 1 ? width / (points.length - 1) : width;

    const linePoints = points.map((point, index) => {
      const x = index * step;
      const ratio = (point - min) / Math.max(1, max - min);
      const y = height - 14 - ratio * 58;
      return { x, y };
    });

    const pathData = linePoints.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(" ");
    const fillData = `${pathData} L ${width} ${height} L 0 ${height} Z`;

    path.setAttribute("d", pathData);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", accent);
    path.setAttribute("stroke-width", "3");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    fill.setAttribute("d", fillData);
    fill.setAttribute("fill", accent);
    fill.setAttribute("opacity", "0.14");

    const baseline = document.createElementNS("http://www.w3.org/2000/svg", "path");
    baseline.setAttribute("d", `M 0 ${height - 12} L ${width} ${height - 12}`);
    baseline.setAttribute("stroke", "currentColor");
    baseline.setAttribute("stroke-opacity", "0.12");
    baseline.setAttribute("stroke-width", "1");

    svg.append(fill, baseline, path);
    return svg;
  }

  function handleGlobalKeyboard(event) {
    if (event.defaultPrevented) {
      return;
    }

    const target = event.target;
    const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable;

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      state.paletteOpen ? closePalette() : openPalette();
      return;
    }

    if (event.key === "?") {
      event.preventDefault();
      state.helpOpen ? closeHelp() : openHelp();
      return;
    }

    if (event.key === "Escape") {
      if (state.paletteOpen) {
        closePalette();
      }
      if (state.helpOpen) {
        closeHelp();
      }
      return;
    }

    if (typing) {
      return;
    }

    const key = event.key.toLowerCase();
    if (key === "g") {
      event.preventDefault();
      focusWidget("github");
    } else if (key === "l") {
      event.preventDefault();
      focusWidget("leetcode");
    } else if (key === "s") {
      event.preventDefault();
      focusWidget("summary");
    } else if (key === "i") {
      event.preventDefault();
      focusWidget("integrations");
    } else if (key === "r") {
      event.preventDefault();
      refreshDashboard();
    } else if (key === "t") {
      event.preventDefault();
      cycleTheme();
    } else if (key === "c") {
      event.preventDefault();
      toggleDensity();
    } else if ((event.altKey || event.metaKey) && key === "arrowleft") {
      event.preventDefault();
      moveSelectedWidget(-1);
    } else if ((event.altKey || event.metaKey) && key === "arrowright") {
      event.preventDefault();
      moveSelectedWidget(1);
    }
  }

  function handlePaletteKeyboard(event) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      state.commandIndex = Math.min(state.commands.length - 1, state.commandIndex + 1);
      renderPalette();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      state.commandIndex = Math.max(0, state.commandIndex - 1);
      renderPalette();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const command = state.commands[state.commandIndex];
      if (command) {
        command.run();
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      closePalette();
    }
  }

  function buildCommandList() {
    const commands = [
      { label: "Refresh data", keywords: ["refresh", "sync"], run: refreshDashboard },
      { label: "Cycle theme", keywords: ["theme", "look"], run: cycleTheme },
      { label: "Toggle density", keywords: ["layout", "compact"], run: toggleDensity },
      { label: "Reset layout", keywords: ["reset", "layout"], run: resetLayout },
      { label: "Show all widgets", keywords: ["show", "widgets"], run: showAllWidgets },
      { label: "Open help", keywords: ["help", "keyboard"], run: openHelp },
    ];

    for (const widgetId of state.widgetOrder) {
      const widget = widgetRegistry[widgetId];
      if (!widget) {
        continue;
      }

      commands.push(
        {
          label: `Focus ${widget.title}`,
          keywords: [widget.title.toLowerCase(), "focus"],
          run: () => focusWidget(widgetId),
        },
        {
          label: `${widget.title}: hide`,
          keywords: [widget.title.toLowerCase(), "hide"],
          run: () => hideWidget(widgetId),
        },
        {
          label: `${widget.title}: accent`,
          keywords: [widget.title.toLowerCase(), "accent", "color"],
          run: () => cycleAccent(widgetId),
        }
      );
    }

    state.commands = commands;
    if (state.commandIndex >= commands.length) {
      state.commandIndex = 0;
    }
  }

  function renderPalette() {
    const query = controls.paletteInput.value.trim().toLowerCase();
    const commands = state.commands.filter((command) => {
      if (!query) {
        return true;
      }
      return `${command.label} ${command.keywords.join(" ")}`.toLowerCase().includes(query);
    });

    controls.paletteList.innerHTML = "";
    const activeIndex = Math.min(state.commandIndex, Math.max(0, commands.length - 1));
    commands.forEach((command, index) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "palette-item";
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", index === activeIndex ? "true" : "false");
      row.innerHTML = `<strong>${command.label}</strong><span class="palette-description">${command.keywords.join(" · ")}</span>`;
      row.addEventListener("click", () => command.run());
      controls.paletteList.append(row);
    });

    state.commandIndex = activeIndex;
  }

  function openPalette() {
    state.paletteOpen = true;
    controls.paletteOverlay.hidden = false;
    controls.paletteInput.value = "";
    state.commandIndex = 0;
    renderPalette();
    window.requestAnimationFrame(() => controls.paletteInput.focus());
  }

  function closePalette() {
    state.paletteOpen = false;
    controls.paletteOverlay.hidden = true;
    controls.paletteInput.blur();
  }

  function openHelp() {
    state.helpOpen = true;
    controls.helpOverlay.hidden = false;
  }

  function closeHelp() {
    state.helpOpen = false;
    controls.helpOverlay.hidden = true;
  }

  function renderHelp() {
    const shortcuts = [
      ["Ctrl/⌘+K", "Open command palette"],
      ["?", "Toggle help"],
      ["G / L / S / I", "Focus widgets"],
      ["R", "Refresh data"],
      ["T", "Cycle theme"],
      ["C", "Toggle density"],
      ["Alt+← / Alt+→", "Move the selected widget"],
      ["Esc", "Close overlays"],
    ];

    controls.helpGrid.innerHTML = "";
    for (const [shortcut, description] of shortcuts) {
      const row = document.createElement("div");
      row.className = "help-row";
      row.innerHTML = `
        <div class="help-row-content">
          <span class="help-shortcut">${shortcut}</span>
          <div>
            <strong>${description}</strong>
            <span>Keyboard-first control keeps the dashboard fast and predictable.</span>
          </div>
        </div>
      `;
      controls.helpGrid.append(row);
    }
  }

  function focusWidget(widgetId) {
    state.selectedWidgetId = widgetId;
    renderWidgets();
    const element = document.getElementById(`widget-${widgetId}`);
    if (element) {
      element.focus();
    }
    setStatus(`Focused ${widgetRegistry[widgetId].title}`);
  }

  function moveSelectedWidget(direction) {
    if (!state.selectedWidgetId) {
      return;
    }
    moveWidget(state.selectedWidgetId, direction);
  }

  function moveWidget(widgetId, direction) {
    const index = state.widgetOrder.indexOf(widgetId);
    if (index < 0) {
      return;
    }
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= state.widgetOrder.length) {
      return;
    }
    const nextOrder = [...state.widgetOrder];
    const [item] = nextOrder.splice(index, 1);
    nextOrder.splice(nextIndex, 0, item);
    state.widgetOrder = nextOrder;
    state.selectedWidgetId = widgetId;
    renderWidgets();
    setStatus(`${widgetRegistry[widgetId].title} moved ${direction < 0 ? "left" : "right"}`);
  }

  function toggleWidgetVisibility(widgetId) {
    if (state.hiddenWidgets.includes(widgetId)) {
      showWidget(widgetId);
    } else {
      hideWidget(widgetId);
    }
  }

  function hideWidget(widgetId) {
    if (!state.hiddenWidgets.includes(widgetId)) {
      state.hiddenWidgets = [...state.hiddenWidgets, widgetId];
      renderWidgets();
      setStatus(`${widgetRegistry[widgetId].title} hidden`);
    }
  }

  function showWidget(widgetId) {
    state.hiddenWidgets = state.hiddenWidgets.filter((id) => id !== widgetId);
    renderWidgets();
    setStatus(`${widgetRegistry[widgetId].title} shown`);
  }

  function showAllWidgets() {
    state.hiddenWidgets = [];
    renderWidgets();
    setStatus("All widgets shown");
  }

  function cycleAccent(widgetId) {
    state.widgetAccents[widgetId] = ((state.widgetAccents[widgetId] ?? 0) + 1) % ACCENTS.length;
    renderWidgets();
    setStatus(`${widgetRegistry[widgetId].title} accent updated`);
  }

  function cycleTheme() {
    const index = THEMES.indexOf(state.theme);
    state.theme = THEMES[(index + 1) % THEMES.length];
    applyState();
    renderWidgets();
    setStatus(`Theme switched to ${state.theme}`);
  }

  function setTheme(theme) {
    if (THEMES.includes(theme)) {
      state.theme = theme;
      applyState();
      renderWidgets();
      setStatus(`Theme switched to ${theme}`);
    }
  }

  function toggleDensity() {
    state.density = state.density === "compact" ? "balanced" : "compact";
    applyState();
    renderWidgets();
    setStatus(state.density === "compact" ? "Compact density enabled" : "Balanced density enabled");
  }

  function resetLayout() {
    state.widgetOrder = ["summary", "github", "leetcode", "integrations"];
    state.hiddenWidgets = [];
    state.widgetAccents = {
      summary: 0,
      github: 1,
      leetcode: 2,
      integrations: 3,
    };
    state.selectedWidgetId = null;
    renderWidgets();
    setStatus("Layout reset");
  }

  function setStatus(message) {
    controls.connectionPill.textContent = message;
    window.clearTimeout(setStatus.timer);
    setStatus.timer = window.setTimeout(() => {
      if (state.data) {
        controls.connectionPill.textContent = state.data.mode === "live" ? "Live data" : "Demo data";
      }
    }, 1400);
  }

  function syncHeroTime() {
    controls.timeValue.textContent = formatClock(new Date());
  }

  function formatClock(date) {
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
  }

  function formatDateTime(value) {
    if (!value) {
      return "-";
    }
    const date = new Date(value);
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  }

  function sampleSeries(length, bias) {
    return Array.from({ length }, (_, index) => ({
      date: new Date(Date.now() - (length - index - 1) * 86400000).toISOString(),
      count: index % 6 === 0 ? 3 : index % 4 === 0 ? 2 : index % 3 === 0 ? 1 : Math.random() > bias ? 0 : 2,
    }));
  }
})();