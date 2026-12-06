"""
Asistente Virtual IA y Reservas — Clínica Dental Sonrisa (Huánuco, Perú)

Backend FastAPI con:
  * Chat contextual con Gemini (google-genai) restringido a negocio.json
  * CRUD de reservas sobre SQLite (reservas.db) con datos iniciales de ejemplo
  * Frontend estático servido desde /static
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
from contextlib import asynccontextmanager, closing
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Literal

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, status
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

# ---------------------------------------------------------------------------
# Configuración
# ---------------------------------------------------------------------------
BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DB_PATH = Path(os.getenv("DB_PATH", BASE_DIR / "reservas.db"))

load_dotenv(BASE_DIR / ".env")

GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
# Modelo de respaldo si el principal no está disponible para la cuenta (HTTP 404)
GEMINI_FALLBACK_MODEL = os.getenv("GEMINI_FALLBACK_MODEL", "gemini-3.5-flash-lite")
_modelo_activo = GEMINI_MODEL

logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(message)s")
log = logging.getLogger("asistente")

NEGOCIO: dict = json.loads((BASE_DIR / "negocio.json").read_text(encoding="utf-8"))
SERVICIOS: dict[str, dict] = {s["nombre"]: s for s in NEGOCIO["servicios"]}
DIAS = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"]
DIAS_ES = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]
ESTADOS_ACTIVOS = ("confirmada", "pendiente")


# ---------------------------------------------------------------------------
# Base de datos
# ---------------------------------------------------------------------------
def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def _hhmm(t: str) -> time:
    return datetime.strptime(t, "%H:%M").time()


def _minutos(t: time) -> int:
    return t.hour * 60 + t.minute


def _siguiente_dia_habil(desde: date) -> date:
    d = desde
    while NEGOCIO["horario_atencion"][DIAS[d.weekday()]] is None:
        d += timedelta(days=1)
    return d


def _seed(conn: sqlite3.Connection) -> None:
    """Inserta 3 reservas de ejemplo en fechas futuras y hábiles."""
    hoy = date.today()
    d1 = _siguiente_dia_habil(hoy + timedelta(days=1))
    d2 = _siguiente_dia_habil(d1 + timedelta(days=1))
    d3 = _siguiente_dia_habil(d2 + timedelta(days=1))
    ahora = datetime.now().isoformat(timespec="seconds")
    ejemplos = [
        ("María Fernanda Quispe", "+51 987 654 321", "Limpieza dental (profilaxis)", d1, "09:00", "confirmada"),
        ("José Luis Huamán", "+51 965 112 334", "Consulta y diagnóstico", d2, "10:30", "pendiente"),
        ("Rosa Elena Tarazona", "+51 943 778 120", "Blanqueamiento dental", d3, "11:00", "confirmada"),
    ]
    conn.executemany(
        "INSERT INTO reservas (nombre, telefono, servicio, fecha, hora, estado, creado_en) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        [(n, t, s, f.isoformat(), h, e, ahora) for n, t, s, f, h, e in ejemplos],
    )
    log.info("Base de datos vacía: se insertaron 3 reservas de ejemplo.")


def init_db() -> None:
    with closing(get_conn()) as conn, conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS reservas (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                nombre     TEXT NOT NULL,
                telefono   TEXT NOT NULL,
                servicio   TEXT NOT NULL,
                fecha      TEXT NOT NULL,
                hora       TEXT NOT NULL,
                estado     TEXT NOT NULL DEFAULT 'confirmada',
                creado_en  TEXT NOT NULL
            )
            """
        )
        if conn.execute("SELECT COUNT(*) FROM reservas").fetchone()[0] == 0:
            _seed(conn)


def _row_to_dict(row: sqlite3.Row) -> dict:
    data = dict(row)
    servicio = SERVICIOS.get(data["servicio"], {})
    data["precio"] = servicio.get("precio")
    data["duracion_min"] = servicio.get("duracion_min")
    return data


# ---------------------------------------------------------------------------
# Modelos
# ---------------------------------------------------------------------------
class ReservaIn(BaseModel):
    nombre: str = Field(min_length=2, max_length=80, examples=["Ana Torres"])
    telefono: str = Field(pattern=r"^\+?[\d\s\-]{6,20}$", examples=["+51 987 654 321"])
    servicio: str = Field(examples=["Limpieza dental (profilaxis)"])
    fecha: date = Field(examples=["2026-12-10"])
    hora: time = Field(examples=["10:00"])

    @field_validator("nombre", "telefono", "servicio")
    @classmethod
    def _strip(cls, v: str) -> str:
        return v.strip()


class Reserva(BaseModel):
    id: int
    nombre: str
    telefono: str
    servicio: str
    fecha: str
    hora: str
    estado: str
    creado_en: str
    precio: float | None = None
    duracion_min: int | None = None


class Mensaje(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=4000)


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    history: list[Mensaje] = Field(default_factory=list, max_length=30)


class ChatOut(BaseModel):
    reply: str
    model: str


# ---------------------------------------------------------------------------
# IA (Gemini)
# ---------------------------------------------------------------------------
_client = None


def _api_key() -> str:
    """Devuelve la API key, ignorando el valor de ejemplo de .env.example."""
    key = os.getenv("GEMINI_API_KEY", "").strip()
    return "" if key in ("", "tu_api_key_aqui") else key


def get_client():
    """Crea el cliente de Gemini de forma perezosa (solo si hay API key)."""
    global _client
    if _client is None:
        api_key = _api_key()
        if not api_key:
            return None
        from google import genai

        _client = genai.Client(api_key=api_key)
    return _client


def build_system_prompt() -> str:
    hoy = date.today()
    return f"""Eres "Sonri", la asistente virtual de {NEGOCIO['nombre']} en {NEGOCIO['ciudad']}.
Hoy es {DIAS_ES[hoy.weekday()]} {hoy.isoformat()}.

REGLAS ESTRICTAS:
1. Responde SOLO con la información de la BASE DE CONOCIMIENTO (JSON) de abajo. Nunca inventes precios,
   servicios, horarios, promociones, doctores, seguros ni ningún otro dato.
2. Si te preguntan por algo que no figura en la base de conocimiento, dilo con claridad
   (p. ej. "No contamos con ese servicio" o "No tengo esa información") y sugiere comunicarse al
   {NEGOCIO['telefono']} (WhatsApp) para más detalles.
3. Sé amable, cálida y concisa: máximo 3-4 oraciones o una lista corta. Escribe en español neutro
   de Perú y expresa los precios en soles con el formato "S/ 80".
4. Para agendar una cita, indica al usuario que use el formulario "Agendar cita" del panel de
   reservas (a la derecha de la pantalla). Tú no puedes crear ni cancelar reservas.
5. No des diagnósticos ni recomendaciones médicas; ante dolor intenso o emergencia, recomienda
   llamar a la clínica de inmediato.
6. Si la pregunta no tiene relación con la clínica, redirige amablemente la conversación.
7. Puedes usar **negritas** y listas con guiones. No uses tablas ni encabezados.

BASE DE CONOCIMIENTO:
{json.dumps(NEGOCIO, ensure_ascii=False, indent=2)}
"""


# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------
@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    if not _api_key():
        log.warning("GEMINI_API_KEY no configurada: /chat responderá 503 hasta que la agregues en .env")
    yield


app = FastAPI(
    title="Asistente Virtual IA y Reservas",
    description=f"API demo para **{NEGOCIO['nombre']}** ({NEGOCIO['ciudad']}): chat IA con Gemini y gestión de citas.",
    version="1.0.0",
    lifespan=lifespan,
)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/", include_in_schema=False)
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/health", tags=["Sistema"])
async def health() -> dict:
    return {"status": "ok", "ia_configurada": bool(_api_key()), "modelo": _modelo_activo}


@app.get("/negocio", tags=["Negocio"])
async def negocio() -> dict:
    """Base de conocimiento pública del negocio (usada por el frontend)."""
    return NEGOCIO


# ----------------------------- Chat ----------------------------------------
@app.post("/chat", response_model=ChatOut, tags=["Chat IA"])
async def chat(payload: ChatIn) -> ChatOut:
    client = get_client()
    if client is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "El asistente IA no está configurado. Agrega tu GEMINI_API_KEY en el archivo .env y reinicia el servidor.",
        )

    from google.genai import types

    contents = [
        types.Content(
            role="user" if m.role == "user" else "model",
            parts=[types.Part.from_text(text=m.content)],
        )
        for m in payload.history[-12:]
    ]
    contents.append(types.Content(role="user", parts=[types.Part.from_text(text=payload.message)]))

    from google.genai import errors as genai_errors

    global _modelo_activo

    def _config(modelo: str) -> types.GenerateContentConfig:
        extra = {}
        if modelo.startswith("gemini-2.5"):
            # Sin "thinking" en 2.5 Flash: respuestas más rápidas para un chat de atención
            extra["thinking_config"] = types.ThinkingConfig(thinking_budget=0)
        return types.GenerateContentConfig(
            system_instruction=build_system_prompt(), temperature=0.3, max_output_tokens=800, **extra
        )

    async def _generar(modelo: str):
        return await client.aio.models.generate_content(model=modelo, contents=contents, config=_config(modelo))

    try:
        try:
            response = await _generar(_modelo_activo)
        except genai_errors.ClientError as exc:
            if exc.code != 404 or _modelo_activo == GEMINI_FALLBACK_MODEL:
                raise
            log.warning("Modelo '%s' no disponible (404). Usando respaldo '%s'.", _modelo_activo, GEMINI_FALLBACK_MODEL)
            _modelo_activo = GEMINI_FALLBACK_MODEL
            response = await _generar(_modelo_activo)
    except Exception as exc:  # errores de red, cuota, API key inválida, etc.
        log.exception("Error llamando a Gemini")
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            "No pude conectarme con el asistente IA en este momento. Intenta nuevamente en unos segundos.",
        ) from exc

    reply = (response.text or "").strip() or (
        f"Disculpa, no pude generar una respuesta. Puedes escribirnos al WhatsApp {NEGOCIO['whatsapp']}."
    )
    return ChatOut(reply=reply, model=_modelo_activo)


# ----------------------------- Reservas ------------------------------------
@app.get("/reservas", response_model=list[Reserva], tags=["Reservas"])
async def listar_reservas(incluir_canceladas: bool = True) -> list[dict]:
    query = "SELECT * FROM reservas"
    if not incluir_canceladas:
        query += " WHERE estado != 'cancelada'"
    query += " ORDER BY (estado = 'cancelada'), fecha, hora"
    with closing(get_conn()) as conn:
        return [_row_to_dict(r) for r in conn.execute(query).fetchall()]


@app.post("/reservas", response_model=Reserva, status_code=status.HTTP_201_CREATED, tags=["Reservas"])
async def crear_reserva(data: ReservaIn) -> dict:
    servicio = SERVICIOS.get(data.servicio)
    if servicio is None:
        raise HTTPException(422, f"El servicio '{data.servicio}' no existe.")

    inicio = datetime.combine(data.fecha, data.hora.replace(second=0, microsecond=0))
    if inicio <= datetime.now():
        raise HTTPException(422, "La fecha y hora de la cita deben ser futuras.")

    horario = NEGOCIO["horario_atencion"][DIAS[data.fecha.weekday()]]
    if horario is None:
        raise HTTPException(422, f"La clínica no atiende los {DIAS_ES[data.fecha.weekday()]}.")

    ini_min = _minutos(data.hora)
    fin_min = ini_min + servicio["duracion_min"]
    if ini_min < _minutos(_hhmm(horario["apertura"])) or fin_min > _minutos(_hhmm(horario["cierre"])):
        raise HTTPException(
            422,
            f"Fuera del horario de atención ({horario['apertura']}–{horario['cierre']}). "
            f"Este servicio dura {servicio['duracion_min']} min.",
        )

    hora_txt = data.hora.strftime("%H:%M")
    with closing(get_conn()) as conn, conn:
        ocupadas = conn.execute(
            "SELECT hora, servicio FROM reservas WHERE fecha = ? AND estado IN (?, ?)",
            (data.fecha.isoformat(), *ESTADOS_ACTIVOS),
        ).fetchall()
        for r in ocupadas:
            o_ini = _minutos(_hhmm(r["hora"]))
            o_fin = o_ini + SERVICIOS.get(r["servicio"], {}).get("duracion_min", 30)
            if ini_min < o_fin and o_ini < fin_min:
                raise HTTPException(409, f"Ese horario se cruza con otra cita a las {r['hora']}. Elige otra hora.")

        cur = conn.execute(
            "INSERT INTO reservas (nombre, telefono, servicio, fecha, hora, estado, creado_en) "
            "VALUES (?, ?, ?, ?, ?, 'confirmada', ?)",
            (data.nombre, data.telefono, data.servicio, data.fecha.isoformat(), hora_txt,
             datetime.now().isoformat(timespec="seconds")),
        )
        row = conn.execute("SELECT * FROM reservas WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_dict(row)


@app.delete("/reservas/{reserva_id}", response_model=Reserva, tags=["Reservas"])
async def cancelar_reserva(reserva_id: int) -> dict:
    """Cancela una reserva (borrado lógico: el estado pasa a 'cancelada' para conservar el historial)."""
    with closing(get_conn()) as conn, conn:
        row = conn.execute("SELECT * FROM reservas WHERE id = ?", (reserva_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "Reserva no encontrada.")
        if row["estado"] == "cancelada":
            raise HTTPException(409, "La reserva ya estaba cancelada.")
        conn.execute("UPDATE reservas SET estado = 'cancelada' WHERE id = ?", (reserva_id,))
        row = conn.execute("SELECT * FROM reservas WHERE id = ?", (reserva_id,)).fetchone()
    return _row_to_dict(row)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
