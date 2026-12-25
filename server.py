#!/usr/bin/env python3
"""Локальный сервер проверки актуальности ГОСТ по каталогу Росстандарта."""

from __future__ import annotations

import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
# Локально слушаем только этот компьютер. На хостинге PORT задаёт площадка,
# и тогда сервер принимает внешние запросы.
HOST = os.environ.get("HOST") or ("0.0.0.0" if os.environ.get("PORT") else "127.0.0.1")
PORT = int(os.environ.get("PORT") or "8765")
SOURCE_BASE = "https://protect.gost.ru"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)
CACHE_TTL_SEC = 60 * 30
REQUEST_TIMEOUT = 30
MAX_SEARCH_PAGES = 5
RST_CATALOG = "https://www.rst.gov.ru/portal/gost/home/standarts/catalognational"

CURRENT_STATUSES = {"Действует", "Действует только в РФ"}
KNOWN_STATUSES = (
    "Действует только в РФ",
    "Срок действия истек",
    "Утратил силу в РФ",
    "Действует",
    "Заменен",
    "Заменён",
    "Отменен",
    "Отменён",
    "Принят",
)

_cache: dict[str, tuple[float, object]] = {}
_cache_lock = threading.Lock()


def cache_get(key: str):
    with _cache_lock:
        item = _cache.get(key)
        if not item:
            return None
        ts, value = item
        if time.time() - ts > CACHE_TTL_SEC:
            _cache.pop(key, None)
            return None
        return value


def cache_set(key: str, value: object) -> None:
    with _cache_lock:
        _cache[key] = (time.time(), value)


def fetch_html(url: str) -> str:
    cached = cache_get(url)
    if isinstance(cached, str):
        return cached
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "ru-RU,ru;q=0.9",
        },
    )
    last_error = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT) as resp:
                html = resp.read().decode("utf-8", "replace")
            cache_set(url, html)
            return html
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_error = exc
            time.sleep(0.8 * (attempt + 1))
    raise RuntimeError(f"Не удалось обратиться к каталогу Росстандарта: {last_error}")


def normalize(text: str) -> str:
    value = (text or "").upper().replace("Ё", "Е")
    value = value.replace("–", "-").replace("—", "-").replace("−", "-")
    value = value.replace("ГОСТР", "ГОСТ Р").replace("ГОСТ-", "ГОСТ ")
    value = re.sub(r"\s+", " ", value).strip()
    return value


def compact(text: str) -> str:
    return re.sub(r"[\s]", "", normalize(text))


def strip_year(designation: str) -> str:
    return re.sub(r"-\d{2,4}$", "", normalize(designation)).strip()


def has_year(designation: str) -> bool:
    return bool(re.search(r"-\d{2,4}$", normalize(designation)))


def prefix_of(designation: str) -> str:
    value = normalize(designation)
    for prefix in ("ГОСТ ISO", "ГОСТ IEC", "ГОСТ EN", "ГОСТ Р", "ГОСТ", "ПНСТ"):
        if value.startswith(prefix):
            return prefix
    return ""


def parse_search_rows(html: str) -> list[dict]:
    table_match = re.search(
        r'<div class="hidden sm:block overflow-x-auto">([\s\S]*?)</table>',
        html,
    )
    block = table_match.group(1) if table_match else html
    rows = []
    for row_html in re.findall(r"<tr[\s\S]*?</tr>", block):
        href = re.search(r'href="(/gost/details/[^"]+)"', row_html)
        designation = re.search(r"<span>([^<]+)</span>", row_html)
        title = re.search(r'line-clamp-2">([^<]*)</span>', row_html)
        status = None
        for known in KNOWN_STATUSES:
            if re.search(rf">\s*{re.escape(known)}\s*<", row_html):
                status = known.replace("Заменён", "Заменен").replace("Отменён", "Отменен")
                break
        if not href or not designation or not status:
            continue
        rows.append(
            {
                "designation": designation.group(1).strip(),
                "title": (title.group(1).strip() if title else ""),
                "status": status,
                "url": SOURCE_BASE + href.group(1),
            }
        )
    return rows


def parse_found_count(html: str) -> int:
    match = re.search(r"найдено\s*<strong>(\d+)</strong>", html)
    if match:
        return int(match.group(1))
    match = re.search(r"Всего:\s*(\d+)", html)
    return int(match.group(1)) if match else 0


def parse_page_count(html: str) -> int:
    match = re.search(r"Стр\.\s*\d+\s*из\s*(\d+)", html)
    return int(match.group(1)) if match else 1


def search_catalog(query: str) -> list[dict]:
    encoded = urllib.parse.quote(query)
    first_url = f"{SOURCE_BASE}/gost?search={encoded}"
    html = fetch_html(first_url)
    rows = parse_search_rows(html)
    pages = min(parse_page_count(html), MAX_SEARCH_PAGES)
    for page in range(2, pages + 1):
        html = fetch_html(f"{SOURCE_BASE}/gost?search={encoded}&page={page}")
        rows.extend(parse_search_rows(html))
    # Deduplicate by designation, keep first occurrence.
    unique = []
    seen = set()
    for row in rows:
        key = compact(row["designation"])
        if key in seen:
            continue
        seen.add(key)
        unique.append(row)
    return unique


def extract_detail_field(html: str, label: str) -> str:
    pattern = (
        rf"{re.escape(label)}</span>\s*<p[^>]*>([\s\S]*?)</p>"
    )
    match = re.search(pattern, html)
    if not match:
        return ""
    value = re.sub(r"<[^>]+>", " ", match.group(1))
    value = re.sub(r"\s+", " ", value).strip()
    if value in {"", "-", "—"}:
        return ""
    return value


def enrich_from_details(item: dict) -> dict:
    try:
        html = fetch_html(item["url"])
    except RuntimeError:
        return item
    replacement = extract_detail_field(html, "Обозначение заменяющего")
    replacement_part = extract_detail_field(html, "Обозначение заменяющего в части")
    rf_use = extract_detail_field(html, "На территории РФ пользоваться")
    item["replacement"] = replacement or replacement_part
    item["rfUse"] = rf_use
    return item


def matches_query(query: str, designation: str) -> bool:
    q = compact(query)
    d = compact(designation)
    if not q:
        return False
    if q == d:
        return True
    # User entered only the number, without ГОСТ/ГОСТ Р.
    if not prefix_of(query) and (d.endswith(q) or strip_year(designation).endswith(normalize(query))):
        if has_year(query):
            return d.endswith(q)
        return compact(strip_year(designation)).endswith(q) or d.endswith(q)
    if not has_year(query):
        q_base = compact(strip_year(query) if has_year(query) else query)
        d_base = compact(strip_year(designation))
        if q_base == d_base:
            return True
        if not prefix_of(query) and d_base.endswith(q_base):
            return True
    return False


def pick_matches(query: str, rows: list[dict]) -> list[dict]:
    exact = [row for row in rows if compact(row["designation"]) == compact(query)]
    if exact:
        return exact
    matched = [row for row in rows if matches_query(query, row["designation"])]
    if matched:
        return matched
    if has_year(query) and prefix_of(query):
        return []
    return rows if len(rows) == 1 else matched


def series_number(designation: str) -> str:
    base = strip_year(normalize(designation))
    match = re.search(r"(\d+)\.\d+", base)
    return match.group(1) if match else ""


def same_stem(query: str, designation: str) -> bool:
    query_stem = compact(strip_year(query) if has_year(query) else query)
    designation_stem = compact(strip_year(designation))
    if not query_stem or not designation_stem:
        return False
    if query_stem == designation_stem:
        return True
    if not prefix_of(query) and designation_stem.endswith(query_stem):
        return True
    return False


def edition_brief(row: dict) -> dict:
    return {
        "designation": row["designation"],
        "status": row["status"],
        "title": row.get("title", ""),
        "url": row.get("url", ""),
    }


def lookup_related(query: str) -> tuple[list[dict], list[dict]]:
    related_query = strip_year(query) if has_year(query) else query
    rows = search_catalog(related_query)
    same = [row for row in rows if same_stem(query, row["designation"])]
    series = []
    number = series_number(query)
    if number and not same:
        series_rows = search_catalog(number)
        requested = compact(strip_year(query) if has_year(query) else query)
        for row in series_rows:
            if series_number(row["designation"]) != number:
                continue
            if compact(strip_year(row["designation"])) == requested:
                continue
            series.append(row)
    return same, series[:12]


def not_found_result(query: str, same: list[dict], series: list[dict]) -> dict:
    notes = [
        "Этого обозначения нет в каталоге protect.gost.ru, по которому идёт проверка."
    ]
    if same:
        notes.append(
            "Найдены другие редакции: "
            + "; ".join(f"{row['designation']} — {row['status']}" for row in same)
            + "."
        )
    elif series:
        notes.append(
            "В той же серии есть другие части: "
            + "; ".join(f"{row['designation']} — {row['status']}" for row in series)
            + "."
        )
    notes.append(
        "Каталог национальных стандартов на rst.gov.ru может содержать документ, "
        "которого ещё нет в protect.gost.ru."
    )
    editions = [edition_brief(row) for row in same]
    return {
        "query": query,
        "designation": query,
        "status": "Не найден",
        "actuality": "Есть другая редакция" if same else "Не найден",
        "title": "",
        "replacement": "",
        "rfUse": "",
        "url": f"{SOURCE_BASE}/gost?search={urllib.parse.quote(query)}",
        "editions": editions,
        "error": "",
        "note": " ".join(notes),
        "rstUrl": RST_CATALOG,
    }


def actuality_label(status: str) -> str:
    if status in CURRENT_STATUSES:
        return "Актуален"
    if status == "Принят":
        return "Принят, ещё не введён"
    if status in {"Заменен", "Отменен", "Утратил силу в РФ", "Срок действия истек"}:
        return "Не актуален"
    return status


def check_one(query: str) -> dict:
    original = (query or "").strip()
    if not original:
        return {
            "query": original,
            "designation": "",
            "status": "Пустой запрос",
            "actuality": "Ошибка",
            "title": "",
            "replacement": "",
            "rfUse": "",
            "url": "",
            "editions": [],
            "error": "Укажите номер ГОСТ",
        }

    try:
        rows = search_catalog(original)
    except RuntimeError as exc:
        return {
            "query": original,
            "designation": original,
            "status": "Ошибка проверки",
            "actuality": "Ошибка",
            "title": "",
            "replacement": "",
            "rfUse": "",
            "url": f"{SOURCE_BASE}/gost?search={urllib.parse.quote(original)}",
            "editions": [],
            "error": str(exc),
        }

    matches = pick_matches(original, rows)
    if not matches:
        try:
            same, series = lookup_related(original)
        except RuntimeError:
            same, series = [], []
        return not_found_result(original, same, series)

    if len(matches) == 1 or has_year(original):
        item = dict(matches[0])
        if item["status"] not in CURRENT_STATUSES:
            item = enrich_from_details(item)
        return {
            "query": original,
            "designation": item["designation"],
            "status": item["status"],
            "actuality": actuality_label(item["status"]),
            "title": item.get("title", ""),
            "replacement": item.get("replacement", ""),
            "rfUse": item.get("rfUse", ""),
            "url": item.get("url", ""),
            "editions": [],
            "error": "",
        }

    current = [row for row in matches if row["status"] in CURRENT_STATUSES]
    editions = [
        {
            "designation": row["designation"],
            "status": row["status"],
            "title": row["title"],
            "url": row["url"],
        }
        for row in matches
    ]
    if len(current) == 1:
        item = dict(current[0])
        return {
            "query": original,
            "designation": item["designation"],
            "status": item["status"],
            "actuality": actuality_label(item["status"]),
            "title": item.get("title", ""),
            "replacement": "",
            "rfUse": "",
            "url": item.get("url", ""),
            "editions": editions,
            "error": "",
            "note": "Найдено несколько редакций. Показана действующая.",
        }

    return {
        "query": original,
        "designation": original,
        "status": "Несколько редакций",
        "actuality": "Уточните год",
        "title": "",
        "replacement": "",
        "rfUse": "",
        "url": f"{SOURCE_BASE}/gost?search={urllib.parse.quote(original)}",
        "editions": editions,
        "error": "",
        "note": "Укажите год в обозначении, чтобы выбрать нужную редакцию.",
    }


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC), **kwargs)

    def log_message(self, format: str, *args) -> None:
        sys.stdout.write("%s - %s\n" % (self.address_string(), format % args))

    def _send_json(self, payload: object, code: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/health":
            self._send_json({"ok": True, "source": SOURCE_BASE + "/gost/"})
            return
        if parsed.path == "/api/check":
            params = urllib.parse.parse_qs(parsed.query)
            query = (params.get("q") or [""])[0]
            self._send_json(check_one(query))
            return
        if parsed.path in {"/", "/index.html"}:
            self.path = "/index.html"
        super().do_GET()

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/api/check-batch":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            self._send_json({"error": "Некорректный JSON"}, 400)
            return
        items = payload.get("items") or []
        if not isinstance(items, list):
            self._send_json({"error": "Ожидался список items"}, 400)
            return
        results = [check_one(str(item)) for item in items[:200]]
        self._send_json({"results": results, "source": SOURCE_BASE + "/gost/"})


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if not STATIC.exists():
        raise SystemExit(f"Не найдена папка интерфейса: {STATIC}")
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Проверка ГОСТ: http://{HOST}:{PORT}/")
    print("Источник: https://protect.gost.ru/gost/")
    print("Остановка: Ctrl+C")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nСервер остановлен")
        server.server_close()


if __name__ == "__main__":
    main()
