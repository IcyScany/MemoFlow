from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

from .sources import ChatSource


def export_json(
    source: ChatSource,
    conversation_id: str,
    output_path: str | Path,
    start: datetime | None = None,
    end: datetime | None = None,
) -> tuple[Path, int]:
    conversation = next(
        (item for item in source.list_conversations() if item.id == conversation_id),
        None,
    )
    if conversation is None:
        raise ValueError(f"Unknown WeChat conversation: {conversation_id}")

    messages = source.get_messages(conversation_id, start, end)
    output = Path(output_path).expanduser().resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "version": 1,
        "conversations": [
            {
                "id": conversation.id,
                "name": conversation.name,
                "kind": conversation.kind.value,
                "messages": [
                    {
                        "id": message.id,
                        "sender": message.sender,
                        "timestamp": message.timestamp.isoformat(),
                        "type": message.type.value,
                        "content": message.content,
                        "is_outgoing": message.is_outgoing,
                        **({"reply_to": message.reply_to} if message.reply_to else {}),
                    }
                    for message in messages
                ],
            }
        ],
    }
    output.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return output, len(messages)
