# 🦷 Asistente Virtual IA y Reservas — Clínica Dental Sonrisa

Demo full-stack para una clínica dental en **Huánuco, Perú**: un chatbot con IA (Google Gemini) que responde
**solo** con la información oficial del negocio, y un panel de reservas en vivo sobre SQLite.

![Stack](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white) ![SQLite](https://img.shields.io/badge/SQLite-003B57?logo=sqlite&logoColor=white) ![Gemini](https://img.shields.io/badge/Gemini_2.5_Flash-4285F4?logo=google&logoColor=white)

## ✨ Funcionalidades
- **Chat IA contextual** (`POST /chat`): Gemini 2.5 Flash con un *system prompt* basado en `negocio.json`. Si algo no existe (p. ej. implantes), lo dice sin inventar. Indicador de "escribiendo…", envío con Enter y memoria de la conversación.
- **Reservas en vivo** (`GET/POST /reservas`, `DELETE /reservas/{id}`): validación de servicio, horario de atención, fechas pasadas y cruces de agenda (según la duración del servicio). El panel se sincroniza cada 5 s.
- **Datos de ejemplo**: si la base está vacía, se crean 3 reservas al iniciar.
- **UI SaaS responsive**: dos columnas (chat | reservas), métricas, horarios disponibles calculados en el cliente.

## 🚀 Puesta en marcha
```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1          # Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env                # y coloca tu GEMINI_API_KEY
uvicorn main:app --reload             # o: python main.py
```
Abre **http://127.0.0.1:8000** · Documentación interactiva en **http://127.0.0.1:8000/docs**.

> Sin `GEMINI_API_KEY` todo funciona salvo el chat, que responde con un aviso (HTTP 503).
> Si tu cuenta no tiene acceso a `gemini-2.5-flash` (HTTP 404), el backend cambia automáticamente a `GEMINI_FALLBACK_MODEL` (por defecto `gemini-3.5-flash-lite`).

## 📁 Estructura
```
main.py            API FastAPI (chat, reservas, seed, archivos estáticos)
negocio.json       Base de conocimiento: horarios, dirección, servicios, precios (S/), duración
static/            Frontend (index.html, styles.css, app.js)
reservas.db        Se crea automáticamente
```

## 🔌 Endpoints
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/` | Interfaz web |
| POST | `/chat` | `{ "message": "...", "history": [...] }` → `{ "reply": "..." }` |
| GET | `/reservas` | Lista de citas (`?incluir_canceladas=false` para filtrar) |
| POST | `/reservas` | Crea una cita `{ nombre, telefono, servicio, fecha, hora }` |
| DELETE | `/reservas/{id}` | Cancela la cita (borrado lógico: estado `cancelada`) |
| GET | `/negocio` | Datos del negocio |
| GET | `/health` | Estado del servicio |

Para personalizar la demo a otro negocio basta con editar `negocio.json`.
