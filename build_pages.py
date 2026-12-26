#!/usr/bin/env python3
"""Собирает статический сайт для GitHub Pages по открытым каталогам gostinfo.ru."""

from __future__ import annotations

import json
import re
import shutil
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
SITE = ROOT / "site"
SOURCES = (
    "https://www.gostinfo.ru/Catalog/ListCSVGostROpenData/",
    "https://www.gostinfo.ru/Catalog/ListCSVGostOpenData/",
)
STATUSES = (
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
RECORD_START = re.compile(r"^(ГОСТ|ПНСТ)\b", re.I)
USER_AGENT = "Mozilla/5.0 (compatible; gost-checker/1.0)"


def fetch_text(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=90) as resp:
        return resp.read().decode("utf-8-sig", "replace")


def iter_records(text: str):
    buf = ""
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("Обозначение;"):
            continue
        if RECORD_START.match(line):
            if buf:
                yield buf
            buf = line
        elif buf:
            buf += " " + line
    if buf:
        yield buf


def parse_record(record: str) -> list[str] | None:
    parts = [part.strip() for part in record.split(";")]
    if len(parts) < 3 or not parts[0]:
        return None
    status_idx = None
    status = ""
    for idx, part in enumerate(parts[1:], start=1):
        normalized = part.replace("Заменён", "Заменен").replace("Отменён", "Отменен")
        if part in STATUSES or normalized in STATUSES:
            status_idx = idx
            status = normalized
            break
    if status_idx is None or status_idx < 2:
        return None
    title = "; ".join(part for part in parts[1:status_idx] if part)
    title = re.sub(r"\s+", " ", title).strip()
    return [parts[0], title, status]


def build_catalog() -> dict:
    items = []
    seen = set()
    for url in SOURCES:
        text = fetch_text(url)
        for record in iter_records(text):
            parsed = parse_record(record)
            if not parsed:
                continue
            key = re.sub(r"\s+", "", parsed[0].upper().replace("Ё", "Е"))
            if key in seen:
                continue
            seen.add(key)
            items.append(parsed)
    items.sort(key=lambda row: row[0])
    return {
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "source": "Открытые данные ФГБУ «Институт стандартизации»",
        "count": len(items),
        "items": items,
    }


def main() -> None:
    if SITE.exists():
        shutil.rmtree(SITE)
    shutil.copytree(STATIC, SITE)
    catalog = build_catalog()
    data_dir = SITE / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    (SITE / ".nojekyll").write_text("", encoding="utf-8")
    print(f"Собрано записей: {catalog['count']}")
    print(f"Сайт: {SITE}")


if __name__ == "__main__":
    main()
