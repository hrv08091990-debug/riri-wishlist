"""Prepare private D1 -> Supabase files. Never contacts a remote service.

Usage: python prepare-migration.py --private-dir /absolute/private/directory
Only aggregate counts are printed. Catalog values stay in the private directory.
"""

import argparse
import hashlib
import json
import math
import os
import re
from pathlib import Path
from urllib.parse import unquote, urlsplit

ITEM_FIELDS = (
    "id", "title", "brand", "description", "category", "source_url",
    "image_style", "image_zoom", "image_position", "image_crop",
    "price_exact", "price_note", "currency", "size", "color", "variant",
    "desired_quantity", "priority", "allow_alternatives", "lifecycle",
    "card_size", "sort_order", "price_checked_at", "created_at", "updated_at",
)
EVENT_FIELDS = ("id", "event_type", "item_id", "reservation_id", "actor_type", "metadata", "created_at")
MAX_SAFE_INTEGER = 2**53 - 1


def fail(message):
    raise ValueError(message)


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"), parse_constant=lambda _: fail("Non-finite JSON value."))
    except (OSError, UnicodeError, json.JSONDecodeError):
        fail("A required private JSON file cannot be read.")


def valid_integer(value, minimum=0, maximum=MAX_SAFE_INTEGER):
    return type(value) is int and minimum <= value <= maximum


def parse_json_field(value):
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value, parse_constant=lambda _: fail("Non-finite JSON value."))
    except json.JSONDecodeError:
        fail("An encoded JSON field is invalid.")


def normalize_crop(value):
    crop = parse_json_field(value)
    if crop is None:
        return None
    if not isinstance(crop, dict) or set(crop) != {"x", "y", "width", "height"}:
        fail("Image crop must contain exactly four normalized coordinates.")
    if any(type(n) not in (int, float) or not math.isfinite(n) for n in crop.values()):
        fail("Image crop coordinates must be finite numbers.")
    x, y, width, height = (crop[key] for key in ("x", "y", "width", "height"))
    if not (0 <= x <= 1 and 0 <= y <= 1 and 0 < width <= 1 and 0 < height <= 1 and x + width <= 1.00001 and y + height <= 1.00001):
        fail("Image crop exceeds its source image.")
    return {"x": x, "y": y, "width": width, "height": height}


def validate_item(row):
    if not isinstance(row["id"], str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", row["id"]):
        fail("An item identifier is incompatible with the owner API.")
    for key, maximum, mandatory in (("title", 240, True), ("category", 100, True), ("price_note", 240, False)):
        value = row[key]
        if value is None and not mandatory:
            continue
        if not isinstance(value, str) or len(value) > maximum or (mandatory and not value.strip()):
            fail("A text field violates the target schema.")
    source = urlsplit(row["source_url"])
    if source.scheme != "https" or not source.netloc or source.username or source.password:
        fail("A product source is not an authenticated-free HTTPS URL.")
    if row["currency"] != "RUB" or row["lifecycle"] not in ("active", "received", "changed_mind", "self_bought"):
        fail("An item currency or lifecycle is incompatible.")
    if row["card_size"] not in ("standard", "feature", "postcard") or row["image_style"] not in ("organic", "cutout"):
        fail("An item presentation enum is incompatible.")
    zoom = row["image_zoom"]
    if type(zoom) not in (int, float) or not math.isfinite(zoom) or not 1.3 <= zoom <= 1.5:
        fail("Image zoom is incompatible with the target schema.")
    if not isinstance(row["image_position"], str) or not re.fullmatch(r"(100|[0-9]{1,2})% (100|[0-9]{1,2})%", row["image_position"]):
        fail("Image position is incompatible with the target schema.")
    price = row["price_exact"]
    if price is not None and (type(price) not in (int, float) or not math.isfinite(price) or price < 0 or price >= 10**12):
        fail("A price violates the target schema.")
    for key, minimum, maximum in (("desired_quantity", 1, 100), ("priority", 0, 5), ("sort_order", 0, MAX_SAFE_INTEGER), ("created_at", 0, MAX_SAFE_INTEGER), ("updated_at", 0, MAX_SAFE_INTEGER)):
        if not valid_integer(row[key], minimum, maximum):
            fail("An item integer field violates the target schema.")
    if row["price_checked_at"] is not None and not valid_integer(row["price_checked_at"]):
        fail("A price timestamp is incompatible.")


def prepare(private_dir):
    private_dir = private_dir.resolve(strict=True)
    assets_dir = (private_dir / "assets").resolve(strict=True)
    snapshot_path = private_dir / "migration-live-2026-12-04.json"
    snapshot = read_json(snapshot_path)
    asset_map = read_json(private_dir / "publish-asset-map.json")
    if not isinstance(snapshot, dict) or not all(isinstance(snapshot.get(key), list) for key in ("items", "events", "settings", "reservations")):
        fail("Unexpected snapshot structure.")
    if snapshot["reservations"]:
        fail("Active reservations require an explicit identity transition; conversion stopped.")
    if not snapshot["items"] or len(snapshot["items"]) > 10000 or len(snapshot["events"]) > 100000:
        fail("Snapshot counts violate import bounds.")
    if not isinstance(asset_map, list) or not all(isinstance(entry, dict) for entry in asset_map):
        fail("Unexpected private asset map structure.")
    by_id = {entry.get("id"): entry for entry in asset_map}
    item_ids = [row.get("id") for row in snapshot["items"]]
    if len(by_id) != len(asset_map) or len(set(item_ids)) != len(item_ids) or set(by_id) != set(item_ids):
        fail("Snapshot items and current asset map must match one to one.")

    items, uploads = [], []
    for source_row in snapshot["items"]:
        if not all(key in source_row for key in ITEM_FIELDS):
            fail("An item is missing required source columns.")
        row = {key: source_row[key] for key in ITEM_FIELDS}
        row["image_crop"] = normalize_crop(row["image_crop"])
        flag = row["allow_alternatives"]
        if type(flag) not in (bool, int) or flag not in (0, 1):
            fail("An alternatives flag is not boolean or 0/1.")
        row["allow_alternatives"] = bool(flag)
        validate_item(row)
        entry = by_id[row["id"]]
        media = urlsplit(source_row.get("image_url") or "")
        if media.scheme or media.netloc or media.query or media.fragment or not media.path.startswith("/api/media/"):
            fail("An image source is not a private local media URL.")
        if unquote(media.path).removeprefix("/api/media/") != entry.get("key"):
            fail("An image source does not match the current asset map.")
        local_path = Path(entry.get("localPath", ""))
        if not local_path.is_absolute():
            fail("Asset paths must be explicit absolute paths.")
        local_path = local_path.resolve(strict=True)
        if not local_path.is_file() or not local_path.is_relative_to(assets_dir):
            fail("An asset resolves outside the private asset directory.")
        binary = local_path.read_bytes()
        if not binary or len(binary) > 5242880:
            fail("An asset violates the private Storage size limit.")
        if binary.startswith(b"\x89PNG\r\n\x1a\n"):
            extension, content_type = ".png", "image/png"
        elif binary[:4] == b"RIFF" and binary[8:12] == b"WEBP":
            extension, content_type = ".webp", "image/webp"
        else:
            fail("An asset has an unexpected image format.")
        digest = hashlib.sha256(binary).hexdigest()
        storage_path = f"catalog/{digest}{extension}"
        row["image_url"], row["image_storage_path"] = None, storage_path
        items.append(row)
        uploads.append({"itemId": row["id"], "localPath": str(local_path), "storagePath": storage_path, "contentType": content_type, "bytes": len(binary), "sha256": digest})

    events = []
    for source_event in snapshot["events"]:
        if not isinstance(source_event, dict) or not all(key in source_event for key in EVENT_FIELDS):
            fail("An event is missing required source columns.")
        event = {key: source_event[key] for key in EVENT_FIELDS}
        event["metadata"] = parse_json_field(event["metadata"])
        if not isinstance(event["id"], str) or not event["id"] or not isinstance(event["event_type"], str) or not event["event_type"]:
            fail("An event identifier or type is invalid.")
        if event["actor_type"] not in ("guest", "owner", "system") or not valid_integer(event["created_at"]):
            fail("An event violates the target schema.")
        events.append(event)
    if len({event["id"] for event in events}) != len(events):
        fail("The event snapshot contains duplicate identifiers.")

    # This export has no transferable access settings. Do not copy deployment
    # markers, obsolete catalogue metadata or secrets into application settings.
    if any(setting.get("key") in ("guest_access_code", "guest_access_generation") for setting in snapshot["settings"]):
        fail("This export includes access settings and needs explicit review before conversion.")
    digest = hashlib.sha256(snapshot_path.read_bytes()).hexdigest()
    source_project = snapshot.get("sourceProject")
    if not isinstance(source_project, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", source_project):
        fail("Snapshot project identifier is invalid.")
    marker = f"{source_project}:sha256:{digest}"
    payload = {"p_source": marker, "p_items": items, "p_events": events, "p_settings": []}
    manifest = {"version": 1, "source": marker, "snapshotSha256": digest, "bucket": "wishlist-images", "count": len(uploads), "uniqueObjects": len({entry["storagePath"] for entry in uploads}), "totalBytes": sum(entry["bytes"] for entry in uploads), "entries": uploads}
    return payload, manifest


def save_private(path, value):
    serialized = json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if path.exists():
        if json.loads(path.read_text(encoding="utf-8-sig")) != value:
            fail("A different prepared migration file already exists; refusing to overwrite it.")
        return
    temporary = path.with_suffix(path.suffix + ".tmp")
    with temporary.open("x", encoding="utf-8", newline="\n") as stream:
        stream.write(serialized)
    os.replace(temporary, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-dir", required=True, type=Path)
    args = parser.parse_args()
    try:
        payload, manifest = prepare(args.private_dir)
        save_private(args.private_dir / "migration-import-2026-12-04.json", payload)
        save_private(args.private_dir / "migration-upload-manifest-2026-12-04.json", manifest)
        print(json.dumps({"items": len(payload["p_items"]), "events": len(payload["p_events"]), "settings": len(payload["p_settings"]), "reservations": 0, "uploadEntries": manifest["count"], "uniqueObjects": manifest["uniqueObjects"], "totalBytes": manifest["totalBytes"]}))
    except (ValueError, KeyError, TypeError, OSError):
        # Never echo exception details: paths and malformed values may be private.
        print("Private migration preparation failed validation; no catalog values were logged.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
