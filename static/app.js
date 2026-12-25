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
  checkBtn.disabled = items.length === 0 || checking;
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

async function checkAll() {
  if (!items.length || checking) return;
  checking = true;
  checkBtn.disabled = true;
  results = [];
  renderResults();
  progressEl.hidden = false;

  for (let i = 0; i < items.length; i += 1) {
    const query = items[i];
    progressEl.textContent = `Проверяю ${i + 1} из ${items.length}: ${query}`;
    try {
      const response = await fetch(`/api/check?q=${encodeURIComponent(query)}`);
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
        error: "Нет связи с локальным сервером проверки.",
      });
    }
    renderResults();
  }

  progressEl.textContent = `Готово: проверено ${results.length} из ${items.length}.`;
  checking = false;
  checkBtn.disabled = items.length === 0;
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
