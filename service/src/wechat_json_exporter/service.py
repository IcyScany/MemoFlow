from __future__ import annotations

import json
import sys
from datetime import datetime, time
from pathlib import Path
from typing import Any

from .exporter import export_json
from .sources import SourceError, WeChat4LocalSource, discover_wechat4_accounts


class Service:
    def __init__(self) -> None:
        self.source: WeChat4LocalSource | None = None

    def close(self) -> None:
        if self.source is not None:
            self.source.close()
            self.source = None

    def handle(self, request: dict[str, Any]) -> dict[str, Any]:
        request_id = request.get("id")
        command = request.get("command")
        try:
            if command == "ping":
                data = {"service": "wechat-json-exporter-service", "ok": True}
            elif command == "discover_accounts":
                data = {
                    "accounts": [
                        {
                            "id": account.id,
                            "account_dir": str(account.account_dir),
                        }
                        for account in discover_wechat4_accounts()
                    ]
                }
            elif command == "load_account":
                account = request.get("account")
                self.close()

                def progress(current: int, total: int, message: str) -> None:
                    _write_response({
                        "id": request_id,
                        "ok": True,
                        "event": "progress",
                        "data": {
                            "current": current,
                            "total": total,
                            "message": message,
                        },
                    })

                self.source = WeChat4LocalSource(
                    Path(account).expanduser() if account else None,
                    progress=progress,
                )
                data = {
                    "loaded": True,
                    "account_name": self.source.account_name,
                    "account_id": self.source.account.id,
                }
            elif command == "list_conversations":
                if self.source is None:
                    raise SourceError("No account loaded")
                data = {
                    "conversations": [
                        {
                            "id": conversation.id,
                            "name": conversation.name,
                            "kind": conversation.kind.value,
                        }
                        for conversation in self.source.list_conversations()
                    ]
                }
            elif command == "export":
                if self.source is None:
                    raise SourceError("No account loaded")
                conversation_id = str(request.get("conversation_id", "")).strip()
                output = str(request.get("output", "")).strip()
                if not conversation_id:
                    raise ValueError("conversation_id is required")
                if not output:
                    raise ValueError("output is required")
                start = _parse_date(request.get("start"), time.min)
                end = _parse_date(request.get("end"), time.max)
                if start is not None and end is not None and start > end:
                    raise ValueError("start cannot be later than end")
                exported, count = export_json(
                    self.source,
                    conversation_id,
                    Path(output),
                    start,
                    end,
                )
                data = {"output": str(exported), "count": count}
            elif command == "shutdown":
                data = {"shutdown": True}
            else:
                raise ValueError(f"Unknown command: {command}")
            return {"id": request_id, "ok": True, "data": data}
        except Exception as exc:
            return {
                "id": request_id,
                "ok": False,
                "error": {"type": type(exc).__name__, "message": str(exc)},
            }


def _parse_date(value: Any, fallback_time: time) -> datetime | None:
    if value is None or str(value).strip() == "":
        return None
    parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone().replace(tzinfo=None)
    return datetime.combine(parsed.date(), fallback_time)


def _write_response(response: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> int:
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    service = Service()
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                request = json.loads(line)
                if not isinstance(request, dict):
                    raise ValueError("Request must be a JSON object")
            except Exception as exc:
                _write_response(
                    {
                        "id": None,
                        "ok": False,
                        "error": {
                            "type": type(exc).__name__,
                            "message": str(exc),
                        },
                    }
                )
                continue

            response = service.handle(request)
            _write_response(response)
            if request.get("command") == "shutdown" and response["ok"]:
                break
    finally:
        service.close()
    return 0
