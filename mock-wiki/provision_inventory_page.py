#!/usr/bin/env python3
"""Provision the Lab collection and embedded Inventory page in an Outline wiki.

Uses Outline's RPC API with Python's standard library only (no extra packages).

Why this script uses `/api/documents.import` (text/html) instead of `/api/documents.create`
with Markdown:
  In Outline's editor (`shared/editor/embeds/index.tsx`), the built-in generic iframe
  embed (`id: "embed"`, matching `^https?://(.*)$`) has `matchOnInput: false`, and
  Markdown links do not parse into ProseMirror `embed` nodes on the server.
  Importing an HTML document via `/api/documents.import` runs Outline's
  `ProsemirrorDOMParser` (`server/converters/DocumentConverter.ts`), which matches
  `<iframe class="embed" data-canonical-url="...">` in `Embed.schema.parseDOM` and
  writes a native resizable ProseMirror `embed` iframe node directly into the document.

Usage:
  python3 provision_inventory_page.py --token ol_api_...
  OUTLINE_API_TOKEN=ol_api_... python3 provision_inventory_page.py --replace
"""

from __future__ import annotations

import argparse
import html
import json
import os
import sys
import urllib.error
import urllib.request
import uuid
from typing import Any


class OutlineAPIError(RuntimeError):
    """Raised when an Outline RPC API request returns an HTTP or JSON error."""


class OutlineClient:
    def __init__(self, base_url: str, token: str, timeout: int = 30) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token.strip()
        self.timeout = timeout

    def _headers(self, content_type: str) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.token}",
            "Accept": "application/json",
            "Content-Type": content_type,
        }

    def post_json(self, endpoint: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        url = f"{self.base_url}/api/{endpoint.lstrip('/')}"
        body = json.dumps(payload or {}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=body,
            headers=self._headers("application/json"),
            method="POST",
        )
        return self._execute(req, endpoint)

    def post_multipart(
        self,
        endpoint: str,
        fields: dict[str, str],
        file_field: str,
        filename: str,
        file_bytes: bytes,
        file_content_type: str,
    ) -> dict[str, Any]:
        boundary = f"----OutlineProvisioner{uuid.uuid4().hex}"
        chunks: list[bytes] = []

        for key, value in fields.items():
            chunks.append(f"--{boundary}\r\n".encode("utf-8"))
            chunks.append(
                f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode("utf-8")
            )
            chunks.append(f"{value}\r\n".encode("utf-8"))

        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(
            (
                f'Content-Disposition: form-data; name="{file_field}"; '
                f'filename="{filename}"\r\n'
            ).encode("utf-8")
        )
        chunks.append(f"Content-Type: {file_content_type}\r\n\r\n".encode("utf-8"))
        chunks.append(file_bytes)
        chunks.append(b"\r\n")
        chunks.append(f"--{boundary}--\r\n".encode("utf-8"))

        body = b"".join(chunks)
        url = f"{self.base_url}/api/{endpoint.lstrip('/')}"
        req = urllib.request.Request(
            url,
            data=body,
            headers=self._headers(f"multipart/form-data; boundary={boundary}"),
            method="POST",
        )
        return self._execute(req, endpoint)

    def _execute(self, req: urllib.request.Request, endpoint: str) -> dict[str, Any]:
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            raise OutlineAPIError(
                f"{endpoint} failed with HTTP {exc.code}: {detail}"
            ) from exc
        except urllib.error.URLError as exc:
            raise OutlineAPIError(
                f"Could not reach {self.base_url} for {endpoint}: {exc.reason}"
            ) from exc


def build_inventory_html(title: str, portal_url: str, phone_url: str) -> bytes:
    safe_title = html.escape(title)
    safe_portal = html.escape(portal_url, quote=True)
    safe_phone = html.escape(phone_url, quote=True)
    doc = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>{safe_title}</title>
</head>
<body>
  <h1>{safe_title}</h1>
  <p>
    Embedded Lab Inventory Control Panel —
    <a href="{safe_portal}">Open Portal Standalone</a> |
    <a href="{safe_phone}">Mobile / Shelf Kiosk</a>
  </p>
  <iframe class="embed" data-canonical-url="{safe_portal}" src="{safe_portal}"></iframe>
</body>
</html>
"""
    return doc.encode("utf-8")


def build_kiosk_html(title: str, phone_url: str, portal_url: str) -> bytes:
    safe_title = html.escape(title)
    safe_phone = html.escape(phone_url, quote=True)
    safe_portal = html.escape(portal_url, quote=True)
    doc = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>{safe_title}</title>
</head>
<body>
  <h1>{safe_title}</h1>
  <p>
    Mobile / Shelf Kiosk view —
    <a href="{safe_phone}">Open Kiosk Standalone</a> |
    <a href="{safe_portal}">Full Control Panel</a>
  </p>
  <iframe class="embed" data-canonical-url="{safe_phone}" src="{safe_phone}"></iframe>
</body>
</html>
"""
    return doc.encode("utf-8")


def get_or_create_collection(client: OutlineClient, name: str) -> dict[str, Any]:
    res = client.post_json("collections.list", {"limit": 100})
    for col in res.get("data", []):
        if col.get("name", "").strip().lower() == name.strip().lower():
            print(f"Found existing collection '{col['name']}' (id={col['id']})")
            return col

    created = client.post_json(
        "collections.create",
        {
            "name": name,
            "description": "Lab operations, equipment, and inventory.",
            "permission": "read_write",
        },
    )
    col = created["data"]
    print(f"Created collection '{col['name']}' (id={col['id']})")
    return col


def find_document_by_title(
    client: OutlineClient, collection_id: str, title: str
) -> dict[str, Any] | None:
    res = client.post_json(
        "documents.list",
        {"collectionId": collection_id, "limit": 100},
    )
    for doc in res.get("data", []):
        if doc.get("title", "").strip().lower() == title.strip().lower():
            return doc
    return None


def upsert_embedded_page(
    client: OutlineClient,
    collection_id: str,
    title: str,
    html_bytes: bytes,
    replace: bool,
    full_width: bool = True,
) -> dict[str, Any]:
    existing = find_document_by_title(client, collection_id, title)
    if existing:
        if not replace:
            print(
                f"Document '{existing['title']}' already exists (id={existing['id']}). "
                "Re-run with --replace to recreate it."
            )
            return existing
        client.post_json("documents.delete", {"id": existing["id"]})
        print(f"Deleted previous '{existing['title']}' document (id={existing['id']})")

    filename = f"{title.replace('/', '-')}.html"
    imported = client.post_multipart(
        "documents.import",
        fields={
            "collectionId": collection_id,
            "publish": "true",
        },
        file_field="file",
        filename=filename,
        file_bytes=html_bytes,
        file_content_type="text/html",
    )
    doc = imported["data"]

    if full_width:
        updated = client.post_json(
            "documents.update",
            {
                "id": doc["id"],
                "fullWidth": True,
            },
        )
        doc = updated.get("data", doc)

    print(f"Provisioned '{doc['title']}' (id={doc['id']}, fullWidth={doc.get('fullWidth')})")
    return doc


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Create the Lab collection and embedded Inventory page in Outline."
    )
    parser.add_argument(
        "--url",
        default=os.environ.get("OUTLINE_URL", "http://192.168.1.170:3000"),
        help="Base URL of the Outline instance (default: http://192.168.1.170:3000)",
    )
    parser.add_argument(
        "--token",
        default=os.environ.get("OUTLINE_API_TOKEN", ""),
        help="Outline API token (or set OUTLINE_API_TOKEN env var)",
    )
    parser.add_argument(
        "--collection",
        default="Lab",
        help="Outline collection name to create or reuse (default: Lab)",
    )
    parser.add_argument(
        "--title",
        default="Inventory",
        help="Title of the main embedded inventory document (default: Inventory)",
    )
    parser.add_argument(
        "--portal-url",
        default="http://192.168.1.170:8000/portal/",
        help="URL of the Inventory Control Panel to embed (default: http://192.168.1.170:8000/portal/)",
    )
    parser.add_argument(
        "--phone-url",
        default="http://192.168.1.170:8000/phone/",
        help="URL of the Mobile / Shelf Kiosk view (default: http://192.168.1.170:8000/phone/)",
    )
    parser.add_argument(
        "--include-kiosk-page",
        action="store_true",
        help="Also provision a second page titled 'Shelf Kiosk' embedding --phone-url",
    )
    parser.add_argument(
        "--replace",
        action="store_true",
        help="Delete and recreate matching document(s) if they already exist",
    )
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    if not args.token:
        print(
            "Error: Outline API token is required. Pass --token ol_api_... "
            "or set OUTLINE_API_TOKEN.",
            file=sys.stderr,
        )
        return 2

    client = OutlineClient(args.url, args.token)

    try:
        auth_info = client.post_json("auth.info")
        user_name = auth_info.get("data", {}).get("user", {}).get("name", "unknown")
        team_name = auth_info.get("data", {}).get("team", {}).get("name", "unknown")
        print(f"Authenticated to {client.base_url} as '{user_name}' (team: '{team_name}')")

        collection = get_or_create_collection(client, args.collection)

        inv_doc = upsert_embedded_page(
            client=client,
            collection_id=collection["id"],
            title=args.title,
            html_bytes=build_inventory_html(args.title, args.portal_url, args.phone_url),
            replace=args.replace,
            full_width=True,
        )
        print(f"Inventory page URL: {client.base_url}{inv_doc['url']}")

        if args.include_kiosk_page:
            kiosk_doc = upsert_embedded_page(
                client=client,
                collection_id=collection["id"],
                title="Shelf Kiosk",
                html_bytes=build_kiosk_html("Shelf Kiosk", args.phone_url, args.portal_url),
                replace=args.replace,
                full_width=False,
            )
            print(f"Shelf Kiosk page URL: {client.base_url}{kiosk_doc['url']}")
    except OutlineAPIError as exc:
        print(f"Outline API error: {exc}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
