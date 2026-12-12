#!/usr/bin/env python3
"""Export/import portable, idempotent JSON bundles for future database sync."""
import argparse
import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

TABLES = ("environments", "devices", "test_runs", "test_steps", "artifacts", "secret_refs")
VERSION = 1


def export_bundle(database, output):
    with sqlite3.connect(database) as db:
        db.row_factory = sqlite3.Row
        records = {}
        for table in TABLES:
            if table == "artifacts":
                rows = db.execute("SELECT * FROM artifacts WHERE redacted=1 ORDER BY id")
            else:
                rows = db.execute(f"SELECT * FROM {table} ORDER BY id")
            records[table] = [dict(row) for row in rows]
    payload = {"format": "vinted-test-sync", "version": VERSION,
               "created_at": datetime.now(timezone.utc).isoformat(), "records": records}
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    payload["sha256"] = hashlib.sha256(canonical).hexdigest()
    Path(output).write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    return sum(map(len, records.values()))


def import_bundle(database, bundle):
    payload = json.loads(Path(bundle).read_text())
    if payload.get("format") != "vinted-test-sync" or payload.get("version") != VERSION:
        raise ValueError("Unsupported sync bundle format/version")
    supplied_hash = payload.pop("sha256", None)
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    if not supplied_hash or hashlib.sha256(canonical).hexdigest() != supplied_hash:
        raise ValueError("Sync bundle checksum mismatch")
    records = payload.get("records", {})
    with sqlite3.connect(database) as db:
        db.execute("PRAGMA foreign_keys=ON")
        for table in TABLES:
            allowed = {r[1] for r in db.execute(f"PRAGMA table_info({table})")}
            for row in records.get(table, []):
                if not set(row) <= allowed:
                    raise ValueError(f"Unexpected columns in {table}")
                if table == "artifacts" and not row.get("redacted", 1):
                    continue
                cols = list(row)
                db.execute(f"INSERT OR IGNORE INTO {table} ({','.join(cols)}) VALUES ({','.join('?' for _ in cols)})", [row[c] for c in cols])
    return sum(map(len, records.values()))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("export", "import"))
    parser.add_argument("database", type=Path)
    parser.add_argument("path", type=Path)
    args = parser.parse_args()
    count = export_bundle(args.database, args.path) if args.mode == "export" else import_bundle(args.database, args.path)
    print(f"{args.mode} complete: {count} records")


if __name__ == "__main__":
    main()
