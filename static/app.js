const STORAGE_KEY = "gost-checker-list";

const input = document.getElementById("gostInput");
const addBtn = document.getElementById("addBtn");
const checkBtn = document.getElementById("checkBtn");
const clearListBtn = document.getElementById("clearListBtn");
const clearResultsBtn = document.getElementById("clearResultsBtn");
const exportBtn = document.getElementById("exportBtn");
const listEl = document.getElementById("gostList");
const emptyList = document.getElementById("emptyList");
const resultsBody = document.getElementById("resultsBody");
const progressEl = document.getElementById("progress");
const summaryEl = document.getElementById("summary");

let items = loadItems();
let results = [];
let checking = false;
let liveApi = false;
let catalogRows = [];
let catalogReady = false;

function loadItems() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter(Boolean) : [];
  } catch {
    return [];
  }
}

function saveItems() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
}

function splitInput(value) {
  return value
    .split(/[\n,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function addFromInput() {
  const parts = splitInput(input.value);
  if (!parts.length) {
    input.focus();
    return;
  }
  const existing = new Set(items.map((item) => item.toUpperCase()));
  for (const part of parts) {
    if (!existing.has(part.toUpperCase())) {
      items.push(part);
      existing.add(part.toUpperCase());
    }
  }
  input.value = "";
  saveItems();
  renderList();
  input.focus();
}

function renderList() {
  listEl.innerHTML = "";
  emptyList.hidden = items.length > 0;
  checkBtn.disabled = items.length === 0 || checking || !catalogReady;
  items.forEach((item, index) => {
    const li = document.createElement("li");
    li.className = "chip";
    li.innerHTML = `<span></span><button type="button" aria-label="Удалить">×</button>`;
    li.querySelector("span").textContent = item;
    li.querySelector("button").addEventListener("click", () => {
      items.splice(index, 1);
      saveItems();
      renderList();
    });
    listEl.appendChild(li);
  });
}

function statusClass(status) {
  if (status === "Действует" || status === "Действует только в РФ") return "ok";
  if (status === "Принят") return "info";
  if (status === "Заменен" || status === "Несколько редакций") return "warn";
  if (
    status === "Отменен" ||
    status === "Утратил силу в РФ" ||
    status === "Срок действия истек" ||
    status === "Не найден" ||
    status === "Ошибка проверки"
  ) {
    return "bad";
  }
  return "mute";
}

function actualityClass(actuality) {
  if (actuality === "Актуален") return "ok";
  if (actuality === "Принят, ещё не введён" || actuality === "Уточните год" || actuality === "Есть другая редакция") return "info";
  if (actuality === "Не актуален" || actuality === "Не найден" || actuality === "Ошибка") return "bad";
  return "mute";
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function replacementText(row) {
  const parts = [];
  if (row.replacement) parts.push(`Заменён на ${row.replacement}`);
  if (row.rfUse) parts.push(`В РФ пользоваться: ${row.rfUse}`);
  if (row.note) parts.push(row.note);
  if (row.error) parts.push(row.error);
  if (row.editions && row.editions.length > 1) {
    parts.push(
      row.editions.map((item) => `${item.designation} — ${item.status}`).join("; ")
    );
  }
  return parts.map((part) => part.replace(/\.+$/, "")).join(". ");
}

function renderResults() {
  exportBtn.disabled = results.length === 0;
  if (!results.length) {
    resultsBody.innerHTML =
      '<tr class="placeholder-row"><td colspan="6">Добавьте стандарты и нажмите «Проверить».</td></tr>';
    summaryEl.hidden = true;
    return;
  }

  resultsBody.innerHTML = results
    .map((row, index) => {
      const number = row.url
        ? `<a class="gost-link" href="${escapeHtml(row.url)}" target="_blank" rel="noreferrer">${escapeHtml(row.designation || row.query)}</a>`
        : escapeHtml(row.designation || row.query);
      return `<tr>
        <td>${index + 1}</td>
        <td>${number}<div class="note">запрос: ${escapeHtml(row.query)}</div></td>
        <td><span class="badge ${statusClass(row.status)}">${escapeHtml(row.status)}</span></td>
        <td><span class="badge ${actualityClass(row.actuality)}">${escapeHtml(row.actuality)}</span></td>
        <td>${escapeHtml(row.title || "—")}</td>
        <td>${escapeHtml(replacementText(row) || "—")}</td>
      </tr>`;
    })
    .join("");

  const counts = results.reduce((acc, row) => {
    acc[row.actuality] = (acc[row.actuality] || 0) + 1;
    return acc;
  }, {});
  summaryEl.hidden = false;
  summaryEl.innerHTML = Object.entries(counts)
    .map(([label, count]) => `<span class="pill">${escapeHtml(label)}: ${count}</span>`)
    .join("");
}

const CURRENT_STATUSES = new Set(["Действует", "Действует только в РФ"]);

function normalize(text) {
  return String(text || "")
    .toUpperCase()
    .replaceAll("Ё", "Е")
    .replace(/[–—−]/g, "-")
    .replaceAll("ГОСТР", "ГОСТ Р")
    .replaceAll("ГОСТ-", "ГОСТ ")
    .replace(/\s+/g, " ")
    .trim();
}

function compact(text) {
  return normalize(text).replace(/\s+/g, "");
}

function stripYear(designation) {
  return normalize(designation).replace(/-\d{2,4}$/, "").trim();
}

function hasYear(designation) {
  return /-\d{2,4}$/.test(normalize(designation));
}

function prefixOf(designation) {
  const value = normalize(designation);
  for (const prefix of ["ГОСТ ISO", "ГОСТ IEC", "ГОСТ EN", "ГОСТ Р", "ГОСТ", "ПНСТ"]) {
    if (value.startsWith(prefix)) return prefix;
  }
  return "";
}

function actualityLabel(status) {
  if (CURRENT_STATUSES.has(status)) return "Актуален";
  if (status === "Принят") return "Принят, ещё не введён";
  if (["Заменен", "Отменен", "Утратил силу в РФ", "Срок действия истек"].includes(status)) {
    return "Не актуален";
  }
  return status;
}

function matchesQuery(query, designation) {
  const q = compact(query);
  const d = compact(designation);
  if (!q) return false;
  if (q === d) return true;
  if (!prefixOf(query) && (d.endsWith(q) || stripYear(designation).endsWith(normalize(query)))) {
    if (hasYear(query)) return d.endsWith(q);
    return compact(stripYear(designation)).endsWith(q) || d.endsWith(q);
  }
  if (!hasYear(query)) {
    const qBase = compact(query);
    const dBase = compact(stripYear(designation));
    if (qBase === dBase) return true;
    if (!prefixOf(query) && dBase.endsWith(qBase)) return true;
  }
  return false;
}

function pickMatches(query, rows) {
  const exact = rows.filter((row) => compact(row.designation) === compact(query));
  if (exact.length) return exact;
  const matched = rows.filter((row) => matchesQuery(query, row.designation));
  if (matched.length) return matched;
  if (hasYear(query) && prefixOf(query)) return [];
  return rows.length === 1 ? rows : matched;
}

function searchCatalog(query) {
  const needle = compact(hasYear(query) ? stripYear(query) : query);
  const number = needle.replace(/^(ГОСТISO|ГОСТIEC|ГОСТEN|ГОСТР|ГОСТ|ПНСТ)/, "");
  return catalogRows.filter((row) => {
    const hay = compact(row.designation);
    if (number && hay.includes(number)) return true;
    return matchesQuery(query, row.designation) || compact(row.designation) === compact(query);
  });
}

function seriesNumber(designation) {
  const match = stripYear(designation).match(/(\d+)\.\d+/);
  return match ? match[1] : "";
}

function sameStem(query, designation) {
  const queryStem = compact(hasYear(query) ? stripYear(query) : query);
  const designationStem = compact(stripYear(designation));
  if (!queryStem || !designationStem) return false;
  if (queryStem === designationStem) return true;
  return !prefixOf(query) && designationStem.endsWith(queryStem);
}

function catalogResult(query) {
  const original = String(query || "").trim();
  const searchUrl = `https://protect.gost.ru/gost?search=${encodeURIComponent(original)}`;
  if (!original) {
    return {
      query: original,
      designation: "",
      status: "Пустой запрос",
      actuality: "Ошибка",
      title: "",
      replacement: "",
      rfUse: "",
      url: "",
      editions: [],
      error: "Укажите номер ГОСТ",
    };
  }

  const matches = pickMatches(original, searchCatalog(original));
  if (matches.length === 1 || (matches.length && hasYear(original))) {
    const item = matches[0];
    return {
      query: original,
      designation: item.designation,
      status: item.status,
      actuality: actualityLabel(item.status),
      title: item.title,
      replacement: "",
      rfUse: "",
      url: searchUrl,
      editions: [],
      error: "",
    };
  }
  if (matches.length > 1) {
    const current = matches.filter((row) => CURRENT_STATUSES.has(row.status));
    const editions = matches.map((row) => ({
      designation: row.designation,
      status: row.status,
      title: row.title,
      url: searchUrl,
    }));
    if (current.length === 1) {
      const item = current[0];
      return {
        query: original,
        designation: item.designation,
        status: item.status,
        actuality: actualityLabel(item.status),
        title: item.title,
        replacement: "",
        rfUse: "",
        url: searchUrl,
        editions,
        error: "",
        note: "Найдено несколько редакций. Показана действующая.",
      };
    }
    return {
      query: original,
      designation: original,
      status: "Несколько редакций",
      actuality: "Уточните год",
      title: "",
      replacement: "",
      rfUse: "",
      url: searchUrl,
      editions,
      error: "",
      note: "Укажите год в обозначении, чтобы выбрать нужную редакцию.",
    };
  }

  const relatedQuery = hasYear(original) ? stripYear(original) : original;
  const relatedRows = searchCatalog(relatedQuery);
  const same = relatedRows.filter((row) => sameStem(original, row.designation));
  const series = [];
  const number = seriesNumber(original);
  if (number && !same.length) {
    const requested = compact(hasYear(original) ? stripYear(original) : original);
    for (const row of catalogRows) {
      if (seriesNumber(row.designation) !== number) continue;
      if (compact(stripYear(row.designation)) === requested) continue;
      series.push(row);
      if (series.length >= 12) break;
    }
  }
  const notes = [
    "Этого обозначения нет в открытом каталоге, по которому идёт проверка на GitHub Pages.",
  ];
  if (same.length) {
    notes.push(
      "Найдены другие редакции: " +
        same.map((row) => `${row.designation} — ${row.status}`).join("; ") +
        "."
    );
  } else if (series.length) {
    notes.push(
      "В той же серии есть другие части: " +
        series.map((row) => `${row.designation} — ${row.status}`).join("; ") +
        "."
    );
  }
  return {
    query: original,
    designation: original,
    status: "Не найден",
    actuality: same.length ? "Есть другая редакция" : "Не найден",
    title: "",
    replacement: "",
    rfUse: "",
    url: searchUrl,
    editions: same.map((row) => ({
      designation: row.designation,
      status: row.status,
      title: row.title,
      url: searchUrl,
    })),
    error: "",
    note: notes.join(" "),
  };
}

async function prepareChecker() {
  try {
    const health = await fetch("api/health", { cache: "no-store" });
    liveApi = health.ok;
  } catch {
    liveApi = false;
  }
  if (liveApi) {
    catalogReady = true;
    checkBtn.disabled = items.length === 0 || checking;
    return;
  }
  progressEl.hidden = false;
  progressEl.textContent = "Загружаю каталог стандартов…";
  try {
    const response = await fetch("data/catalog.json");
    if (!response.ok) throw new Error("catalog");
    const payload = await response.json();
    catalogRows = (payload.items || []).map((row) => ({
      designation: row[0],
      title: row[1],
      status: row[2],
    }));
    catalogReady = catalogRows.length > 0;
    const note = document.getElementById("sourceNote");
    if (note) {
      note.innerHTML =
        `Статусы берутся из открытого каталога ФГБУ «Институт стандартизации», снимок от ${payload.updated || "неизвестной даты"}. ` +
        `В этой выгрузке есть действующие и принятые стандарты. Сведения справочные: перед применением сверяйте карточку на ` +
        `<a href="https://protect.gost.ru/gost/" target="_blank" rel="noreferrer">protect.gost.ru</a>.`;
    }
    progressEl.textContent = `Каталог загружен: ${catalogRows.length} стандартов.`;
  } catch {
    catalogReady = false;
    progressEl.hidden = false;
    progressEl.textContent = "Не удалось загрузить каталог стандартов.";
  }
  checkBtn.disabled = items.length === 0 || checking || !catalogReady;
}

async function checkAll() {
  if (!items.length || checking || !catalogReady) return;
  checking = true;
  checkBtn.disabled = true;
  results = [];
  renderResults();
  progressEl.hidden = false;

  for (let i = 0; i < items.length; i += 1) {
    const query = items[i];
    progressEl.textContent = `Проверяю ${i + 1} из ${items.length}: ${query}`;
    if (!liveApi) {
      results.push(catalogResult(query));
      renderResults();
      continue;
    }
    try {
      const response = await fetch(`api/check?q=${encodeURIComponent(query)}`);
      const data = await response.json();
      results.push(data);
    } catch (error) {
      results.push({
        query,
        designation: query,
        status: "Ошибка проверки",
        actuality: "Ошибка",
        title: "",
        replacement: "",
        rfUse: "",
        url: "",
        editions: [],
        error: "Сервер проверки не отвечает. Запустите start.bat и не закрывайте окно gost-checker-server.",
      });
    }
    renderResults();
  }

  progressEl.textContent = `Готово: проверено ${results.length} из ${items.length}.`;
  checking = false;
  checkBtn.disabled = items.length === 0 || !catalogReady;
}

function exportCsv() {
  if (!results.length) return;
  const header = ["Номер ГОСТ", "Статус", "Актуальность", "Наименование", "Замена", "Ссылка"];
  const lines = [header.join(";")];
  for (const row of results) {
    const values = [
      row.designation || row.query,
      row.status,
      row.actuality,
      row.title,
      replacementText(row),
      row.url,
    ].map((value) => `"${String(value || "").replaceAll('"', '""')}"`);
    lines.push(values.join(";"));
  }
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "gost-check.csv";
  a.click();
  URL.revokeObjectURL(url);
}

addBtn.addEventListener("click", addFromInput);
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    addFromInput();
  }
});
input.addEventListener("paste", (event) => {
  const text = event.clipboardData.getData("text");
  if (/[\n,;]/.test(text)) {
    event.preventDefault();
    input.value = text;
    addFromInput();
  }
});
checkBtn.addEventListener("click", checkAll);
clearListBtn.addEventListener("click", () => {
  items = [];
  saveItems();
  renderList();
});
clearResultsBtn.addEventListener("click", () => {
  results = [];
  progressEl.hidden = true;
  renderResults();
});
exportBtn.addEventListener("click", exportCsv);

renderList();
renderResults();
prepareChecker();
