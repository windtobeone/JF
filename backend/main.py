"""FastAPI application entry point: security middleware, router assembly, and static serving."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend import config
from backend.database import init_db
from backend.routers import auth, logs, photos, rooms, users
from backend.security import verify_same_origin_csrf

CSP_POLICY = (
    "default-src 'self'; "
    "img-src 'self' blob: data:; "
    "style-src 'self' 'unsafe-inline'; "
    "script-src 'self'; "
    "object-src 'none'; "
    "frame-ancestors 'none'; "
    "base-uri 'self'"
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title=config.APP_TITLE,
    version=config.APP_VERSION,
    lifespan=lifespan,
    docs_url="/docs" if config.ENABLE_DOCS else None,
    redoc_url="/redoc" if config.ENABLE_DOCS else None,
    openapi_url="/openapi.json" if config.ENABLE_DOCS else None,
)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = None
    if request.url.path.startswith("/api/"):
        try:
            verify_same_origin_csrf(request)
        except HTTPException as exc:
            response = JSONResponse({"detail": exc.detail}, status_code=exc.status_code)
    if response is None:
        response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    if not (config.ENABLE_DOCS and request.url.path in ("/docs", "/redoc")):
        response.headers.setdefault("Content-Security-Policy", CSP_POLICY)
    if request.url.path.startswith("/static/js/"):
        response.headers.setdefault("Cache-Control", "no-cache, must-revalidate")
    elif request.url.path.startswith(("/static/", "/hig/")):
        response.headers.setdefault("Cache-Control", "public, max-age=3600, must-revalidate")
    return response


# Domain API Routers
app.include_router(auth.router)
app.include_router(users.router)
app.include_router(rooms.router)
app.include_router(logs.router)
app.include_router(photos.router)

# Runtime-Only HIG Assets & Frontend Static Mount
if (config.HIG_DIR / "styles").exists():
    app.mount("/hig/styles", StaticFiles(directory=str(config.HIG_DIR / "styles")), name="hig_styles")


@app.get("/hig/tokens/hig-tokens.css")
def serve_hig_tokens_css(request: Request):
    tokens_css = config.HIG_DIR / "tokens" / "hig-tokens.css"
    if not tokens_css.exists():
        return JSONResponse({"detail": "HIG tokens not found"}, status_code=404)
    resp = FileResponse(
        tokens_css,
        stat_result=tokens_css.stat(),
        media_type="text/css; charset=utf-8",
    )
    etag = resp.headers.get("etag")
    inm = request.headers.get("if-none-match")
    if etag and inm:
        tags = [t.strip().removeprefix("W/") for t in inm.split(",")]
        if "*" in tags or etag.removeprefix("W/") in tags:
            return Response(
                status_code=304,
                headers={k: resp.headers[k] for k in ("etag", "last-modified") if k in resp.headers},
            )
    return resp


if config.FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(config.FRONTEND_DIR)), name="static")


@app.get("/")
def serve_index():
    index_path = config.FRONTEND_DIR / "index.html"
    if not index_path.exists():
        return JSONResponse({"detail": "Frontend not built"}, status_code=404)
    return FileResponse(
        index_path,
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )
