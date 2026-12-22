"""SubtitleVx PoC-0 — servidor WebSocket Echo local.

Provisional. No almacena audio. Solo métricas en memoria:
bytes_received, chunks_received, connection_time, last_chunk_time.
Responde {"type":"ack","bytes":N} por mensaje binario.
"""
import asyncio
import json
import time

HOST = "127.0.0.1"
PORT = 8765

try:
    import websockets
except ImportError as exc:  # pragma: no cover
    raise SystemExit("Falta dependencia 'websockets'. Activa .venv y ejecuta: pip install -r server/requirements.txt") from exc

stats = {
    "connections": 0,
    "bytes_received": 0,
    "chunks_received": 0,
    "connection_time": None,
    "last_chunk_time": None,
}

async def handler(ws):
    stats["connections"] += 1
    stats["connection_time"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    peer = getattr(ws, "remote_address", "?")
    print(f"[echo] conexion #{stats['connections']} desde {peer}", flush=True)
    try:
        async for msg in ws:
            if isinstance(msg, (bytes, bytearray)):
                stats["bytes_received"] += len(msg)
                stats["chunks_received"] += 1
                stats["last_chunk_time"] = time.strftime("%Y-%m-%dT%H:%M:%S")
                if stats["chunks_received"] % 10 == 0 or stats["chunks_received"] <= 3:
                    print(
                        f"[echo] chunks={stats['chunks_received']} bytes={stats['bytes_received']} last={stats['last_chunk_time']}",
                        flush=True,
                    )
                await ws.send(json.dumps({"type": "ack", "bytes": stats["bytes_received"]}))
            else:
                await ws.send(json.dumps({"type": "ack", "bytes": stats["bytes_received"], "note": "text-ignored"}))
    except Exception as exc:
        print(f"[echo] conexion cerrada con error: {exc}", flush=True)
    else:
        print(
            f"[echo] conexion cerrada. total chunks={stats['chunks_received']} bytes={stats['bytes_received']}",
            flush=True,
        )

async def main():
    print(f"[echo] SubtitleVx PoC-0 escuchando en ws://{HOST}:{PORT} (sin almacenamiento)", flush=True)
    async with websockets.serve(handler, HOST, PORT, max_size=4 * 1024 * 1024):
        await asyncio.get_running_loop().create_future()

if __name__ == "__main__":
    asyncio.run(main())
