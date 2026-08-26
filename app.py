#!/usr/bin/env python3
"""
SysExplain – Flask backend
  POST /api/upload/json        validate & store model JSON
  POST /api/upload/slx         save .slx, launch MATLAB extraction
  GET  /api/jobs/<id>/progress SSE – MATLAB extraction progress
  GET  /api/models             list stored models
  GET  /api/models/<id>        full model JSON
  DELETE /api/models/<id>      remove model
  POST /api/config/keys        save API keys to .env (server-side only)
  GET  /api/config/keys/status which providers are configured
  POST /api/chat               SSE – proxied LLM stream (OpenAI or Anthropic)
  GET  /api/export/<id>/json   download extracted JSON
  GET  /api/export/<id>/csv    download connection matrix CSV
  GET  /api/export/<id>/pdf    generate PDF via Playwright (optional)
"""

import csv
import io
import json
import os
import re
import subprocess
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path

from dotenv import load_dotenv
from flask import (Flask, Response, jsonify, render_template,
                   request, send_file, stream_with_context)

load_dotenv()

app = Flask(__name__)
app.secret_key = os.environ.get("SECRET_KEY", os.urandom(32))
app.config["MAX_CONTENT_LENGTH"] = 512 * 1024 * 1024  # 512 MB

BASE_DIR   = Path(__file__).parent
MODELS_DIR = BASE_DIR / "models"
MODELS_DIR.mkdir(exist_ok=True)

_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()


# ── Validation helpers ────────────────────────────────────────────────────────

def _is_valid_uuid(s: str) -> bool:
    """Validate UUID format to prevent path traversal attacks."""
    try:
        uuid.UUID(s)
        return True
    except (ValueError, AttributeError):
        return False


# ── Model library helpers ─────────────────────────────────────────────────────

def _index_path() -> Path:
    return MODELS_DIR / "index.json"

def _load_index() -> dict:
    if _index_path().exists():
        with open(_index_path(), encoding="utf-8") as f:
            return json.load(f)
    return {}

def _save_index(index: dict) -> None:
    with open(_index_path(), "w", encoding="utf-8") as f:
        json.dump(index, f, indent=2)

def _load_model(model_id: str) -> dict | None:
    """Load model data, validating model_id to prevent path traversal."""
    if not _is_valid_uuid(model_id):
        return None
    p = MODELS_DIR / model_id / "data.json"
    if not p.exists():
        return None
    with open(p, encoding="utf-8") as f:
        return json.load(f)

def _save_model(model_id: str, data: dict) -> None:
    """Save model data, validating model_id to prevent path traversal."""
    if not _is_valid_uuid(model_id):
        raise ValueError(f"Invalid model_id format: {model_id}")
    d = MODELS_DIR / model_id
    d.mkdir(exist_ok=True)
    with open(d / "data.json", "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)


# ── Schema validation ─────────────────────────────────────────────────────────

def _validate_schema(data: dict) -> list[str]:
    """Validate JSON model schema. Returns list of validation errors."""
    errs: list[str] = []
    if not isinstance(data, dict):
        errs.append("Root must be an object")
        return errs
    if "model_name" not in data:
        errs.append("Missing field: model_name")
    if not isinstance(data.get("model_name"), str):
        errs.append("model_name must be a string")
    arch = data.get("architecture")
    if not arch:
        errs.append("Missing field: architecture")
    elif not isinstance(arch, dict):
        errs.append("architecture must be an object")
    else:
        if not isinstance(arch.get("components"), list):
            errs.append("architecture.components must be an array")
        if not isinstance(arch.get("connections"), list):
            errs.append("architecture.connections must be an array")
    return errs


# ── Routes: UI ───────────────────────────────────────────────────────────────

@app.route("/")
def index():
    return render_template("index.html", print_excluded_sections=[])


@app.route("/api/csrf-token", methods=["GET"])
def csrf_token() -> dict:
    """Return a CSRF token for form submissions."""
    import secrets
    token = secrets.token_hex(32)
    # Store token in session or pass back to client for form submission
    return jsonify({"token": token})


# ── Routes: Models ───────────────────────────────────────────────────────────

@app.route("/api/models", methods=["GET"])
def list_models():
    return jsonify(list(_load_index().values()))


@app.route("/api/models/<model_id>", methods=["GET"])
def get_model(model_id: str):
    if not _is_valid_uuid(model_id):
        return jsonify({"error": "Invalid model ID"}), 400
    data = _load_model(model_id)
    if data is None:
        return jsonify({"error": "Not found"}), 404
    return jsonify(data)


@app.route("/api/models/<model_id>", methods=["DELETE"])
def delete_model(model_id: str):
    import shutil
    if not _is_valid_uuid(model_id):
        return jsonify({"error": "Invalid model ID"}), 400
    d = MODELS_DIR / model_id
    if d.exists():
        shutil.rmtree(d)
    idx = _load_index()
    idx.pop(model_id, None)
    _save_index(idx)
    return jsonify({"ok": True})


# ── Routes: Upload ────────────────────────────────────────────────────────────

@app.route("/api/upload/json", methods=["POST"])
def upload_json():
    if "file" not in request.files:
        return jsonify({"error": "No file provided"}), 400
    f = request.files["file"]
    try:
        data = json.load(f)
    except json.JSONDecodeError as exc:
        return jsonify({"error": f"Invalid JSON: {exc}"}), 422

    errs = _validate_schema(data)
    if errs:
        return jsonify({"error": "Schema validation failed", "details": errs}), 422

    data.setdefault("generated_at", datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
    model_id = str(uuid.uuid4())
    _save_model(model_id, data)

    idx = _load_index()
    idx[model_id] = {
        "id": model_id,
        "name": data.get("model_name", f.filename),
        "uploaded_at": datetime.now().isoformat(),
        "source": "json",
        "status": "ready",
    }
    _save_index(idx)
    return jsonify({"model_id": model_id, "name": data.get("model_name")})


@app.route("/api/upload/slx", methods=["POST"])
def upload_slx():
    if "file" not in request.files:
        return jsonify({"error": "No file provided"}), 400
    f = request.files["file"]
    if not f.filename.endswith((".slx", ".slxp")):
        return jsonify({"error": "File must be .slx or .slxp"}), 400

    job_id   = str(uuid.uuid4())
    model_id = str(uuid.uuid4())

    upload_dir = MODELS_DIR / model_id
    upload_dir.mkdir(exist_ok=True)
    slx_path = upload_dir / f.filename
    f.save(slx_path)

    stem = Path(f.filename).stem
    idx  = _load_index()
    idx[model_id] = {
        "id": model_id,
        "name": stem,
        "uploaded_at": datetime.now().isoformat(),
        "source": "slx",
        "status": "extracting",
        "job_id": job_id,
    }
    _save_index(idx)

    with _jobs_lock:
        _jobs[job_id] = {
            "status": "running", "progress": 0,
            "message": "Starting MATLAB…", "model_id": model_id,
        }

    t = threading.Thread(
        target=_run_extraction, args=(job_id, model_id, slx_path), daemon=True
    )
    t.start()
    return jsonify({"job_id": job_id, "model_id": model_id, "name": stem})


def _run_extraction(job_id: str, model_id: str, slx_path: Path) -> None:
    def upd(pct: int, msg: str):
        with _jobs_lock:
            _jobs[job_id].update({"progress": pct, "message": msg})

    try:
        upd(10, "Launching MATLAB…")
        json_out   = slx_path.parent / "data.json"
        slx_esc    = str(slx_path).replace("\\", "/")
        json_esc   = str(json_out).replace("\\", "/")
        script_esc = str(BASE_DIR).replace("\\", "/")
        matlab_cmd = (
            f"addpath('{script_esc}'); "
            f"extract_model('{slx_esc}', '{json_esc}'); exit;"
        )
        upd(20, "Running extract_model.m…")
        result = subprocess.run(
            ["matlab", "-batch", matlab_cmd],
            capture_output=True, text=True, timeout=600,
        )
        if result.returncode != 0:
            # Capture full error message, not just last 600 chars
            error_msg = result.stderr if result.stderr else "MATLAB extraction failed with unknown error"
            raise RuntimeError(f"MATLAB error:\n{error_msg}")

        upd(80, "Parsing JSON output…")
        if not json_out.exists():
            raise RuntimeError("MATLAB completed but JSON file not found")

        with open(json_out, encoding="utf-8") as fj:
            data = json.load(fj)

        _save_model(model_id, data)

        idx = _load_index()
        if model_id in idx:
            idx[model_id]["status"] = "ready"
            idx[model_id]["name"]   = data.get("model_name", idx[model_id]["name"])
            _save_index(idx)

        with _jobs_lock:
            _jobs[job_id].update({
                "status": "done", "progress": 100,
                "message": "Extraction complete!",
                "model_name": data.get("model_name"),
            })

    except subprocess.TimeoutExpired:
        _fail(job_id, model_id, "MATLAB extraction timed out (>10 min)")
    except Exception as exc:
        _fail(job_id, model_id, str(exc))


def _fail(job_id: str, model_id: str, err: str) -> None:
    with _jobs_lock:
        _jobs[job_id].update({"status": "error", "message": err})
    idx = _load_index()
    if model_id in idx:
        idx[model_id].update({"status": "error", "error": err})
        _save_index(idx)


@app.route("/api/jobs/<job_id>/progress")
def job_progress(job_id: str):
    """Server-sent events stream for job progress with thread-safe access."""
    @stream_with_context
    def gen():
        for _ in range(600):   # max 10 min
            with _jobs_lock:
                # Make a copy of job data to avoid race conditions
                job = dict(_jobs.get(job_id, {"status": "unknown", "message": "Job not found"}))
            yield f"data: {json.dumps(job)}\n\n"
            if job.get("status") in ("done", "error"):
                break
            time.sleep(1)
    return Response(gen(), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ── Routes: API Key config ────────────────────────────────────────────────────

@app.route("/api/config/keys/status", methods=["GET"])
def keys_status():
    return jsonify({
        "openai":    bool(os.environ.get("OPENAI_API_KEY")),
        "anthropic": bool(os.environ.get("ANTHROPIC_API_KEY")),
    })


@app.route("/api/config/keys", methods=["POST"])
def set_keys():
    data = request.json or {}
    env_path = BASE_DIR / ".env"
    keep: list[str] = []
    if env_path.exists():
        with open(env_path) as ef:
            keep = [l for l in ef if not l.startswith(("OPENAI_API_KEY=", "ANTHROPIC_API_KEY="))]
    if k := data.get("openai"):
        keep.append(f"OPENAI_API_KEY={k}\n")
        os.environ["OPENAI_API_KEY"] = k
    if k := data.get("anthropic"):
        keep.append(f"ANTHROPIC_API_KEY={k}\n")
        os.environ["ANTHROPIC_API_KEY"] = k
    with open(env_path, "w") as ef:
        ef.writelines(keep)
    return jsonify({
        "ok": True,
        "openai":    bool(os.environ.get("OPENAI_API_KEY")),
        "anthropic": bool(os.environ.get("ANTHROPIC_API_KEY")),
    })


# ── Routes: Chat (LLM proxy) ──────────────────────────────────────────────────

def _sys_prompt(model_data: dict) -> str:
    if not model_data:
        return "You are an expert systems engineer. No model is currently loaded."
    md   = model_data
    arch = md.get("architecture", {})
    lines = [
        f'You are an expert systems engineer analyzing the "{md.get("model_name","Unknown")}" model.',
        f'DESCRIPTION: {md.get("description","Not provided")}',
        f'PROFILES: {", ".join(md.get("profiles",[]))}',
        "", "═══ COMPONENTS ═══",
    ]
    for c in arch.get("components", []):
        lines.append(f'\n▸ {c["name"]} [{"Composite" if c.get("is_composite") else "Leaf"}]')
        if c.get("description"): lines.append(f'  {c["description"]}')
        ins  = [p["name"] for p in c.get("ports",[]) if p.get("direction") == "in"]
        outs = [p["name"] for p in c.get("ports",[]) if p.get("direction") == "out"]
        if ins:  lines.append(f'  Inputs:  {", ".join(ins)}')
        if outs: lines.append(f'  Outputs: {", ".join(outs)}')
        if c.get("stereotypes"): lines.append(f'  Stereotypes: {", ".join(c["stereotypes"])}')
    lines += ["", "═══ CONNECTIONS ═══"]
    for cn in arch.get("connections", []):
        lines.append(f'  {cn.get("source_component")}.{cn.get("source_port")} '
                     f'→ {cn.get("destination_component")}.{cn.get("destination_port")}')
    lines += [
        "", "═══ RESPONSE FORMAT ═══",
        "- Reference exact component names. Use markdown for structure.",
        "- When mentioning a component, wrap it: [LINK:ComponentName]",
        "- If asked to highlight a component: respond with [HIGHLIGHT:ComponentName]",
        "- Grounded answers only — say so if something is not in the model.",
    ]
    return "\n".join(lines)


@app.route("/api/chat", methods=["POST"])
def chat():
    body      = request.json or {}
    model_id  = body.get("model_id")
    messages  = body.get("messages", [])[-20:]
    provider  = body.get("provider", "openai")
    llm_model = body.get("model", "gpt-4o")
    md        = _load_model(model_id) if model_id else {}
    sys_p     = _sys_prompt(md or {})

    if provider == "openai":
        return _stream_openai(sys_p, messages, llm_model)
    if provider == "anthropic":
        return _stream_anthropic(sys_p, messages, llm_model)
    return jsonify({"error": f"Unknown provider: {provider}"}), 400


def _stream_openai(sys_p: str, messages: list, model: str):
    import urllib.request, urllib.error
    key = os.environ.get("OPENAI_API_KEY", "")
    if not key:
        return jsonify({"error": "OpenAI API key not configured. Go to ⚙ Settings."}), 401

    payload = json.dumps({
        "model": model, "stream": True, "max_tokens": 2000,
        "messages": [{"role": "system", "content": sys_p}] + messages,
    }).encode()

    @stream_with_context
    def gen():
        req = urllib.request.Request(
            "https://api.openai.com/v1/chat/completions", data=payload,
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                while True:
                    line = resp.readline()
                    if not line:
                        break
                    decoded = line.decode("utf-8").rstrip()
                    if decoded:
                        yield decoded + "\n\n"
        except urllib.error.HTTPError as exc:
            body_txt = exc.read().decode("utf-8", errors="replace")
            try:
                err_msg = json.loads(body_txt).get("error", {}).get("message", body_txt)
            except Exception:
                err_msg = body_txt[:300]
            yield f"data: {json.dumps({'error': err_msg})}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'error': str(exc)})}\n\n"

    return Response(gen(), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def _stream_anthropic(sys_p: str, messages: list, model: str):
    import urllib.request, urllib.error
    key = os.environ.get("ANTHROPIC_API_KEY", "")
    if not key:
        return jsonify({"error": "Anthropic API key not configured. Go to ⚙ Settings."}), 401

    payload = json.dumps({
        "model": model or "claude-opus-4-5",
        "max_tokens": 2000, "stream": True,
        "system": sys_p,
        "messages": messages,
    }).encode()

    @stream_with_context
    def gen():
        req = urllib.request.Request(
            "https://api.anthropic.com/v1/messages", data=payload,
            headers={
                "x-api-key": key,
                "anthropic-version": "2023-06-01",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                while True:
                    line = resp.readline()
                    if not line:
                        break
                    decoded = line.decode("utf-8").strip()
                    if not decoded.startswith("data: "):
                        continue
                    raw = decoded[6:]
                    try:
                        evt = json.loads(raw)
                        if evt.get("type") == "content_block_delta":
                            text = evt.get("delta", {}).get("text", "")
                            compat = {"choices": [{"delta": {"content": text}}]}
                            yield f"data: {json.dumps(compat)}\n\n"
                        elif evt.get("type") == "message_stop":
                            yield "data: [DONE]\n\n"
                    except json.JSONDecodeError:
                        pass
        except urllib.error.HTTPError as exc:
            body_txt = exc.read().decode("utf-8", errors="replace")
            try:
                err_msg = json.loads(body_txt).get("error", {}).get("message", body_txt)
            except Exception:
                err_msg = body_txt[:300]
            yield f"data: {json.dumps({'error': err_msg})}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'error': str(exc)})}\n\n"

    return Response(gen(), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ── Routes: Export ────────────────────────────────────────────────────────────

@app.route("/api/export/<model_id>/json")
def export_json(model_id: str):
    if not _is_valid_uuid(model_id):
        return jsonify({"error": "Invalid model ID"}), 400
    md = _load_model(model_id)
    if md is None:
        return jsonify({"error": "Not found"}), 404
    p  = MODELS_DIR / model_id / "data.json"
    return send_file(p, as_attachment=True,
                     download_name=f"{md.get('model_name', model_id)}_data.json")


@app.route("/api/export/<model_id>/csv")
def export_csv(model_id: str):
    if not _is_valid_uuid(model_id):
        return jsonify({"error": "Invalid model ID"}), 400
    md = _load_model(model_id)
    if md is None:
        return jsonify({"error": "Not found"}), 404
    buf = io.StringIO()
    w   = csv.writer(buf)
    w.writerow(["From Component", "From Port", "To Component", "To Port", "Label"])
    for c in md.get("architecture", {}).get("connections", []):
        w.writerow([c.get("source_component",""), c.get("source_port",""),
                    c.get("destination_component",""), c.get("destination_port",""),
                    c.get("label","")])
    buf.seek(0)
    return Response(buf.getvalue(), mimetype="text/csv", headers={
        "Content-Disposition":
            f"attachment; filename={md.get('model_name', model_id)}_connections.csv"
    })


@app.route("/api/export/<model_id>/markdown")
def export_markdown(model_id: str):
    if not _is_valid_uuid(model_id):
        return jsonify({"error": "Invalid model ID"}), 400
    md = _load_model(model_id)
    if md is None:
        return jsonify({"error": "Not found"}), 404

    arch  = md.get("architecture", {})
    comps = arch.get("components", [])
    conns = arch.get("connections", [])
    name  = md.get("model_name", model_id)

    lines: list[str] = [
        f"# {name}",
        "",
        f"> Generated: {md.get('generated_at', '')}  ",
        f"> Profiles: {', '.join(md.get('profiles', [])) or 'None'}",
        "",
    ]
    if md.get("description"):
        lines += [md["description"], ""]

    lines += [
        "## Summary",
        "",
        f"| Metric | Value |",
        f"|--------|-------|",
        f"| Top-level components | {len(comps)} |",
        f"| Top-level connections | {len(conns)} |",
        f"| Total components (all levels) | {_count_all(arch, 'components')} |",
        "",
        "## Components",
        "",
    ]

    # Connection lookup for impact section
    conn_up   = {c["name"]: [] for c in comps}
    conn_down = {c["name"]: [] for c in comps}
    for cn in conns:
        src, dst = cn.get("source_component",""), cn.get("destination_component","")
        if dst in conn_up:   conn_up[dst].append(src)
        if src in conn_down: conn_down[src].append(dst)

    for c in comps:
        lines.append(f"### {c['name']}")
        lines.append("")
        kind = "Composite" if c.get("is_composite") else "Leaf"
        meta = [f"**Type**: {kind}"]
        asil = _asil_from_comp(c)
        if asil: meta.append(f"**ASIL**: {asil}")
        if c.get("stereotypes"): meta.append(f"**Stereotypes**: {', '.join(c['stereotypes'])}")
        lines.append("  ".join(meta))
        lines.append("")
        if c.get("description"):
            lines += [c["description"], ""]

        ports = c.get("ports", [])
        if ports:
            lines += ["**Ports**", "", "| Name | Direction | Type |", "|------|-----------|------|"]
            for p in ports:
                lines.append(f"| `{p.get('name','')}` | {p.get('direction','')} | {p.get('type','—')} |")
            lines.append("")

        up   = conn_up.get(c["name"], [])
        down = conn_down.get(c["name"], [])
        if up:   lines += [f"**Receives from**: {', '.join(up)}", ""]
        if down: lines += [f"**Feeds into**: {', '.join(down)}", ""]

        props = c.get("properties", {})
        if props:
            lines += ["**Properties**", "", "| Key | Value |", "|-----|-------|"]
            for k, v in props.items():
                lines.append(f"| {k} | {v} |")
            lines.append("")

    lines += ["## Connections", "", "| From | Port | To | Port |", "|------|------|----|------|"]
    for cn in conns:
        lines.append(f"| **{cn.get('source_component','')}** | `{cn.get('source_port','')}` "
                     f"| **{cn.get('destination_component','')}** | `{cn.get('destination_port','')}` |")

    content = "\n".join(lines)
    return Response(content, mimetype="text/markdown", headers={
        "Content-Disposition": f"attachment; filename={name}_report.md"
    })


def _asil_from_comp(comp: dict) -> str:
    for k, v in (comp.get("properties") or {}).items():
        if "asil" in k.lower():
            import re
            m = re.search(r"[A-D]", str(v), re.IGNORECASE)
            if m: return m.group().upper()
    for st in (comp.get("stereotypes") or []):
        import re
        m = re.search(r"ASIL[._-]?([A-D])", st, re.IGNORECASE)
        if m: return m.group(1).upper()
    return ""


def _count_all(arch: dict, key: str, depth: int = 0) -> int:
    if not arch or depth > 8: return 0
    n = len(arch.get(key, []))
    for c in arch.get("components", []):
        n += _count_all(c.get("sub_architecture", {}), key, depth + 1)
    return n


@app.route("/api/export/<model_id>/pdf")
def export_pdf(model_id: str):
    if not _is_valid_uuid(model_id):
        return jsonify({"error": "Invalid model ID"}), 400
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return jsonify({"error":
            "Playwright not installed.\n"
            "Run: pip install playwright && playwright install chromium"}), 501

    md = _load_model(model_id)
    if md is None:
        return jsonify({"error": "Not found"}), 404

    pdf_path = MODELS_DIR / model_id / f"{md.get('model_name','report')}.pdf"
    url      = request.url_root.rstrip("/") + f"/api/report/{model_id}"

    # Parse query param for excluded sections
    exclude_param = request.args.get("exclude", "")
    excluded_sections = [s.strip() for s in exclude_param.split(",")] if exclude_param else []
    # URL encode the exclusions into a query param for the report page
    if excluded_sections:
        url += f"?exclude={','.join(excluded_sections)}"

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page    = browser.new_page()
        page.goto(url, wait_until="networkidle")
        page.wait_for_timeout(3000)
        page.pdf(path=str(pdf_path), format="A4", print_background=True,
                 margin={"top":"18mm","bottom":"18mm","left":"14mm","right":"14mm"})
        browser.close()

    return send_file(pdf_path, as_attachment=True,
                     download_name=f"{md.get('model_name','report')}.pdf")


@app.route("/api/report/<model_id>")
def report_print(model_id: str):
    """Print-optimised page used by Playwright PDF export."""
    if not _is_valid_uuid(model_id):
        return "Invalid model ID", 400
    md = _load_model(model_id)
    if md is None:
        return "Model not found", 404
    # Pass excluded sections list to template so it can apply .print-excluded class
    exclude_param = request.args.get("exclude", "")
    excluded = [s.strip() for s in exclude_param.split(",")] if exclude_param else []
    return render_template("index.html",
                           preload_model_id=model_id,
                           preload_model_json=json.dumps(md),
                           print_excluded_sections=excluded)


# ── Routes: Diff ──────────────────────────────────────────────────────────────

@app.route("/api/compare/<id_a>/<id_b>")
def compare(id_a: str, id_b: str):
    a = _load_model(id_a)
    b = _load_model(id_b)
    if a is None or b is None:
        return jsonify({"error": "One or both models not found"}), 404
    return jsonify(_diff(a, b))


def _diff(a: dict, b: dict) -> dict:
    arch_a = a.get("architecture", {})
    arch_b = b.get("architecture", {})
    ca = {c["name"]: c for c in arch_a.get("components", [])}
    cb = {c["name"]: c for c in arch_b.get("components", [])}

    added   = list(cb[n] for n in cb if n not in ca)
    removed = list(ca[n] for n in ca if n not in cb)
    changed = []
    for name in sorted(set(ca) & set(cb)):
        diffs = []
        if ca[name].get("description") != cb[name].get("description"):
            diffs.append({"field": "description",
                          "before": ca[name].get("description"),
                          "after":  cb[name].get("description")})
        pa = {p["name"]: p for p in ca[name].get("ports", [])}
        pb = {p["name"]: p for p in cb[name].get("ports", [])}
        add_p = [pb[n] for n in pb if n not in pa]
        rem_p = [pa[n] for n in pa if n not in pb]
        if add_p: diffs.append({"field": "ports_added",   "ports": add_p})
        if rem_p: diffs.append({"field": "ports_removed", "ports": rem_p})
        if diffs:
            changed.append({"name": name, "changes": diffs})

    def _ckey(c):
        return (f"{c.get('source_component')}.{c.get('source_port')}"
                f"→{c.get('destination_component')}.{c.get('destination_port')}")
    cna = {_ckey(c): c for c in arch_a.get("connections", [])}
    cnb = {_ckey(c): c for c in arch_b.get("connections", [])}

    return {
        "model_a": a.get("model_name"), "model_b": b.get("model_name"),
        "components": {"added": added, "removed": removed, "changed": changed},
        "connections": {
            "added":   [cnb[k] for k in cnb if k not in cna],
            "removed": [cna[k] for k in cna if k not in cnb],
        },
        "summary": {
            "components_added": len(added), "components_removed": len(removed),
            "components_changed": len(changed),
            "connections_added": len([k for k in cnb if k not in cna]),
            "connections_removed": len([k for k in cna if k not in cnb]),
        },
    }


if __name__ == "__main__":
    print("Starting SysExplain at http://localhost:5000")
    app.run(debug=True, port=5000, threaded=True)
