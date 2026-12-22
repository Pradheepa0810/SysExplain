<p align="center">
  <img src="static/images/SysExplain.png" alt="SysExplain – Making SysML Models Clear" width="700"/>
</p>

<h1 align="center">SysExplain</h1>

<p align="center">
  <strong>A web-based explorer for System Composer architecture models.</strong><br/>
  Upload an <code>.slx</code> or <code>.json</code> model → get an interactive diagram, component documentation, dependency analysis, and an AI assistant — all in the browser.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Python-3.10%2B-blue?logo=python" alt="Python"/>
  <img src="https://img.shields.io/badge/Flask-3.0-green?logo=flask" alt="Flask"/>
  <img src="https://img.shields.io/badge/Mermaid-10-purple?logo=mermaid" alt="Mermaid"/>
  <img src="https://img.shields.io/badge/ISO_26262-ASIL_A--D-orange" alt="ASIL"/>
  <img src="https://img.shields.io/badge/License-MIT-lightgrey" alt="MIT"/>
</p>

---

## Table of Contents

1. [Overview](#overview)
2. [Features](#features)
3. [Screenshots](#screenshots)
4. [Quick Start](#quick-start)
5. [Usage Guide](#usage-guide)
6. [Model JSON Schema](#model-json-schema)
7. [Architecture](#architecture)
8. [API Reference](#api-reference)
9. [Configuration](#configuration)
10. [Export Options](#export-options)
11. [Contributing](#contributing)

---

## Overview

**SysExplain** bridges the gap between complex MBSE (Model-Based Systems Engineering) artefacts and human understanding. Engineers can upload a System Composer architecture model and immediately explore:

- **Who connects to whom** — interactive Mermaid flowchart with click-to-navigate nodes
- **What each component does** — auto-extracted descriptions, port tables, and ASIL safety ratings
- **Signal flows** — full connection matrix showing source ports → destination ports
- **AI-powered Q&A** — ask natural-language questions about the model using GPT-4o or Claude

The autonomous driving example below illustrates a complete SAE Level 3 platform with ISO 26262 ASIL assignments.

---

## Features

| Feature | Description |
|---|---|
| **Upload .slx / .json** | Drag-drop or browse. `.slx` files are extracted via a MATLAB background job with live progress streaming. `.json` renders instantly. |
| **ASIL color-coding** | Nodes are colored by safety level: 🔴 ASIL-D · 🟠 ASIL-C · 🟡 ASIL-B · 🟢 ASIL-A · 🔵 No ASIL |
| **Click-to-navigate diagram** | Click any node in the architecture diagram to jump to that component's documentation card |
| **Sub-architecture drill-down** | Composite components expose their inner architecture diagram |
| **Dependency analysis** | Each component card shows upstream *receives-from* and downstream *feeds-into* dependencies |
| **AI chat assistant** | Contextual Q&A using OpenAI (GPT-4o, GPT-4-turbo) or Anthropic (Claude) — model architecture injected as context |
| **Search & filter** | Real-time text search + ASIL filter across all components |
| **Multi-format export** | Download as JSON, CSV (connection matrix), Markdown report, or PDF |
| **Dark mode** | Full dark theme with no flash-of-unstyled-content (FOUC) |
| **Model library** | Persistent library of all uploaded models with status indicators |
| **Mobile responsive** | Hamburger nav, slide-over sidebar, touch-friendly |

---

## Screenshots

### Splash Screen
> The branded intro screen greets you on first load and auto-dismisses after 2.5 seconds (or click to skip).

<p align="center">
  <img src="static/images/SysExplain.png" alt="SysExplain Splash Screen" width="700"/>
</p>

---

### Model Summary & Architecture Diagram
> The **AutonomousDrivingSystem** — an SAE Level 3 platform — rendered with ASIL color-coded nodes. Red = ASIL-D (highest criticality), Orange = ASIL-C, Yellow/Amber = ASIL-B, Green = ASIL-A.

```
PerceptionSubsystem (ASIL-D) ──→ PathPlanningSubsystem (ASIL-C) ──→ VehicleControlSubsystem (ASIL-D)
LocalisationSubsystem (ASIL-B) ──→ ↑                              ──→ ↑
V2XCommunicationUnit (ASIL-A) ──→  ↑
SafetyMonitor (ASIL-D) ─────────────────────────────────────────────→ ↑
```

The summary header shows at-a-glance stats:

| Stat | Value |
|---|---|
| Components (total incl. sub-arch) | 15 |
| Connections | 10 |
| Top-level subsystems | 6 |

---

### Component Cards with Port Tables
> Each component expands into a full documentation card: description, input/output ports with data types, ASIL badge, and dependency arrows.

**Example — `PathPlanningSubsystem`** (ASIL-C):

| Port | Direction | Type |
|---|---|---|
| `EnvironmentModel_In` | in | `SceneRepresentation` |
| `VehiclePose_In` | in | `Pose6DOF` |
| `Trajectory_Out` | out | `TrajectoryArray` |

**Dependency / Impact:**
- *Receives from:* `PerceptionSubsystem`, `LocalisationSubsystem`, `V2XCommunicationUnit`
- *Feeds into:* `VehicleControlSubsystem`

---

### Connection Matrix
> The full signal-flow table showing every port-level connection in the top-level architecture.

| From | Port | → | Port | To |
|---|---|---|---|---|
| `PerceptionSubsystem` | `EnvironmentModel_Out` | → | `EnvironmentModel_In` | `PathPlanningSubsystem` |
| `LocalisationSubsystem` | `VehiclePose_Out` | → | `VehiclePose_In` | `PathPlanningSubsystem` |
| `V2XCommunicationUnit` | `TrafficInfo_Out` | → | `RouteGoal_In` | `PathPlanningSubsystem` |
| `PathPlanningSubsystem` | `Trajectory_Out` | → | `Trajectory_In` | `VehicleControlSubsystem` |
| `LocalisationSubsystem` | `VehiclePose_Out` | → | `VehicleState_In` | `VehicleControlSubsystem` |
| `SafetyMonitor` | `SafeState_Out` | → | `Trajectory_In` | `VehicleControlSubsystem` |

---

### AI Chat Assistant
> Ask anything about your model. The full architecture JSON is injected as context so the AI can answer questions like:
> - *"Which components are ASIL-D?"*
> - *"What does the PerceptionSubsystem output?"*
> - *"Explain the signal flow from sensors to actuators."*
> - *"Are there any components without safety classifications?"*

The assistant supports **OpenAI** (GPT-4o, GPT-4-turbo, GPT-4o-mini) and **Anthropic** (Claude Opus, Sonnet, Haiku). API keys are stored server-side in `.env` — never exposed to the browser.

---

## Quick Start

### Prerequisites

| Requirement | Purpose |
|---|---|
| Python 3.10+ | Flask backend |
| MATLAB + System Composer Toolbox | Only needed for `.slx` extraction |
| OpenAI or Anthropic API key | For the AI chat assistant |

### Installation

```bash
# 1. Clone the repository
git clone https://github.com/your-username/SysExplain.git
cd SysExplain

# 2. Create a virtual environment
python -m venv .venv
.venv\Scripts\activate       # Windows
# source .venv/bin/activate  # macOS / Linux

# 3. Install dependencies
pip install -r requirements.txt

# 4. (Optional) Install Playwright for server-side PDF export
pip install playwright
playwright install chromium

# 5. Create .env for your API keys
echo OPENAI_API_KEY=sk-... >> .env
echo SECRET_KEY=your-random-secret >> .env

# 6. Start the server
python app.py
# → http://localhost:5000
```

---

## Usage Guide

### Uploading a Model

**Option A — Pre-extracted JSON** (recommended for quick start):
1. Export your System Composer model to JSON using the provided `extract_model.m` script
2. Drag-and-drop the `.json` file onto the upload zone, or click **Browse files**
3. The model renders instantly — no MATLAB required at runtime

**Option B — Raw .slx file** (requires MATLAB on the server):
1. Drag-and-drop your `.slx` file
2. A background MATLAB extraction job starts — watch the live progress bar
3. Extraction typically takes **a few seconds to ~2 minutes** depending on model size (10-minute timeout)

### Extracting a JSON from MATLAB

Run the helper script from MATLAB:

```matlab
% From MATLAB command window:
run('extract_model.m')
% Output: <ModelName>.json in the current folder
```

Then upload the `.json` to SysExplain.

### Configuring AI Chat

1. Click **Settings** in the top-right header
2. Select your LLM provider (OpenAI or Anthropic)
3. Paste your API key — it is saved to `.env` on the server and **never stored in the browser**
4. Click **Save keys**, then open the **Chat** panel

### Searching & Filtering

- Use the **Filter components** search bar to find components by name
- Use the **ASIL filter** dropdown to show only components at a specific safety level (A/B/C/D)

---

## Model JSON Schema

SysExplain accepts pre-extracted JSON files with the following structure:

```json
{
  "model_name": "AutonomousDrivingSystem",
  "description": "SAE Level 3 autonomous driving platform.",
  "architecture": {
    "components": [
      {
        "name": "PerceptionSubsystem",
        "type": "composite",
        "description": "Fuses sensor data into a 360° environment model.",
        "asil": "ASIL-D",
        "ports": [
          { "name": "CameraData_In", "direction": "in",  "type": "VideoStream" },
          { "name": "EnvironmentModel_Out", "direction": "out", "type": "SceneRepresentation" }
        ],
        "sub_architecture": {
          "components": [
            { "name": "CameraProcessor", "type": "leaf", "asil": "ASIL-D", "ports": [] },
            { "name": "SensorFusionEngine", "type": "leaf", "asil": "ASIL-D", "ports": [] }
          ],
          "connections": [
            {
              "source_component": "CameraProcessor",
              "source_port": "Detections_Out",
              "destination_component": "SensorFusionEngine",
              "destination_port": "CamTracks_In"
            }
          ]
        }
      }
    ],
    "connections": [
      {
        "source_component": "PerceptionSubsystem",
        "source_port": "EnvironmentModel_Out",
        "destination_component": "PathPlanningSubsystem",
        "destination_port": "EnvironmentModel_In"
      }
    ]
  }
}
```

### ASIL Field Formats Supported

The `asil` field on a component can be in any of these formats:

| Format | Example |
|---|---|
| Full string | `"ASIL-D"`, `"ASIL-C"` |
| Short letter | `"D"`, `"C"` |
| Property key | `{ "properties": { "ASIL": "D" } }` |
| Stereotype | `{ "stereotypes": ["ASIL-D"] }` |

---

## Architecture

```
SysExplain/
├── app.py                  # Flask backend (REST API + SSE + MATLAB job runner)
├── extract_model.m         # MATLAB extraction script
├── requirements.txt        # Python dependencies
├── .env                    # API keys (git-ignored)
│
├── templates/
│   └── index.html          # SPA shell (Jinja2 template)
│
├── static/
│   ├── app.js              # All frontend logic (~1300 lines, no framework)
│   ├── style.css           # Complete custom CSS (~1200 lines)
│   └── images/
│       ├── SysExplain.png       # Splash screen image
│       └── SysExplain_Logo.png  # Header logo
│
└── models/                 # Uploaded model storage (auto-created)
    ├── index.json          # Model library metadata
    └── <uuid>/
        ├── data.json       # Extracted architecture data
        └── *.slx           # Original uploaded file (if .slx)
```

### Technology Stack

| Layer | Technology |
|---|---|
| Backend | Python 3 / Flask 3.0 |
| Frontend | Vanilla JavaScript (no framework) |
| Diagrams | [Mermaid.js v10](https://mermaid.js.org/) (ESM, CDN) |
| Markdown parsing | [marked.js v9](https://marked.js.org/) |
| XSS sanitization | [DOMPurify v3](https://github.com/cure53/DOMPurify) |
| PDF generation | [Playwright](https://playwright.dev/) (optional) |
| LLM streaming | OpenAI API / Anthropic API (SSE) |
| Progress streaming | Server-Sent Events (SSE) |

---

## API Reference

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/` | SPA shell |
| `POST` | `/api/upload/json` | Upload pre-extracted JSON model |
| `POST` | `/api/upload/slx` | Upload `.slx` file, start MATLAB extraction |
| `GET` | `/api/jobs/<id>/progress` | SSE stream of MATLAB extraction progress |
| `GET` | `/api/models` | List all stored models |
| `GET` | `/api/models/<id>` | Get full model JSON |
| `DELETE` | `/api/models/<id>` | Delete a model |
| `POST` | `/api/chat` | SSE streaming LLM chat with model context |
| `GET` | `/api/export/<id>/json` | Download model as JSON |
| `GET` | `/api/export/<id>/csv` | Download connection matrix as CSV |
| `GET` | `/api/export/<id>/markdown` | Download Markdown report |
| `GET` | `/api/export/<id>/pdf` | Generate PDF via Playwright |
| `POST` | `/api/config/keys` | Save API keys to `.env` (server-side only) |
| `GET` | `/api/config/keys/status` | Check which providers are configured |
| `GET` | `/api/csrf-token` | Get CSRF token for state-changing requests |

### PDF Scope Filtering

Exclude sections from the PDF by passing `exclude` query parameters:

```
GET /api/export/<id>/pdf?exclude=sec-summary,sec-diagram
```

Available section IDs: `sec-summary`, `sec-diagram`, `sec-components`, `sec-connections`

---

## Configuration

All configuration is via environment variables in `.env`:

```ini
# Required
SECRET_KEY=your-random-secret-key-here

# LLM Providers (at least one recommended)
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...

# Optional: override default models
OPENAI_MODEL=gpt-4o
ANTHROPIC_MODEL=claude-opus-4-5
```

---

## Export Options

| Format | How | Notes |
|---|---|---|
| **JSON** | Export → Download JSON | Full architecture JSON |
| **CSV** | Export → Download CSV | Connection matrix only |
| **Markdown** | Export → Download Markdown | Human-readable report |
| **PDF (browser)** | Export → Browser print to PDF | Uses browser print dialog |
| **PDF (server)** | Export → Generate PDF (server) | Headless Chromium via Playwright; requires `pip install playwright` + `playwright install chromium` |

---

## Contributing

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/my-feature`
3. Commit your changes: `git commit -m 'Add my feature'`
4. Push to the branch: `git push origin feature/my-feature`
5. Open a Pull Request

---
## Author

Pradheepa Ramasundaram [LinkedIn](https://www.linkedin.com/in/pradheepa-ramasundaram/)

---
<p align="center">
  <img src="static/images/SysExplain_Logo.png" alt="SysExplain Logo" width="60"/>
  <br/>
  <sub>Built for systems engineers who want clarity from complexity.</sub>
</p>
