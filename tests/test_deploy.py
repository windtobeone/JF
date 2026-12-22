"""Unit tests for deployment entrypoint, Compose/CI YAML validity, and systemd template rendering."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import yaml

ROOT_DIR = Path(__file__).resolve().parent.parent


def _load_entrypoint_module():
    path = ROOT_DIR / "deploy" / "docker-entrypoint.py"
    spec = importlib.util.spec_from_file_location("docker_entrypoint", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_docker_entrypoint_uvicorn_command_and_proxy_flags(monkeypatch):
    ep = _load_entrypoint_module()
    monkeypatch.delenv("JF_HOST", raising=False)
    monkeypatch.delenv("JF_PORT", raising=False)
    monkeypatch.delenv("JF_PROXY_HEADERS", raising=False)
    monkeypatch.delenv("JF_FORWARDED_ALLOW_IPS", raising=False)

    cmd = ep.build_uvicorn_command("/app")
    assert "--workers" in cmd and cmd[cmd.index("--workers") + 1] == "1"
    assert "--host" in cmd and cmd[cmd.index("--host") + 1] == "0.0.0.0"
    assert "--port" in cmd and cmd[cmd.index("--port") + 1] == "8080"
    assert "--proxy-headers" not in cmd

    monkeypatch.setenv("JF_HOST", "127.0.0.1")
    monkeypatch.setenv("JF_PORT", "9090")
    monkeypatch.setenv("JF_PROXY_HEADERS", "1")
    monkeypatch.setenv("JF_FORWARDED_ALLOW_IPS", "172.16.0.0/12,127.0.0.1")
    cmd_proxy = ep.build_uvicorn_command("/app")
    assert cmd_proxy[cmd_proxy.index("--host") + 1] == "127.0.0.1"
    assert cmd_proxy[cmd_proxy.index("--port") + 1] == "9090"
    assert "--proxy-headers" in cmd_proxy
    assert cmd_proxy[cmd_proxy.index("--forwarded-allow-ips") + 1] == "172.16.0.0/12,127.0.0.1"


def test_docker_entrypoint_prepare_data_dir_non_root(tmp_path):
    ep = _load_entrypoint_module()
    data_dir = tmp_path / "data"
    ep.prepare_data_dir(data_dir, uid=1000, gid=1000, is_root=False)
    assert data_dir.is_dir()
    assert (data_dir / "uploads").is_dir()


def test_compose_and_workflow_yaml_contracts():
    compose = yaml.safe_load((ROOT_DIR / "docker-compose.yml").read_text(encoding="utf-8"))
    assert "services" in compose
    app_svc = compose["services"]["jf-logbook"]
    assert app_svc["read_only"] is True
    assert "no-new-privileges:true" in app_svc["security_opt"]
    assert "./data:/app/data" in app_svc["volumes"]
    assert app_svc["environment"]["TZ"] == "${TZ:-Asia/Shanghai}"

    nginx_svc = compose["services"]["nginx"]
    assert "nginx" in nginx_svc["profiles"]
    assert nginx_svc["depends_on"]["jf-logbook"]["condition"] == "service_healthy"

    workflow = yaml.safe_load((ROOT_DIR / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8"))
    assert "jobs" in workflow
    assert "test" in workflow["jobs"]
    assert "release" in workflow["jobs"]
    assert workflow["jobs"]["release"]["needs"] == "test"

    tpl = (ROOT_DIR / "deploy" / "jf-logbook.service.tpl").read_text(encoding="utf-8")
    for placeholder in ("{{INSTALL_DIR}}", "{{RUN_USER}}", "{{RUN_GROUP}}", "{{DATA_DIR}}", "{{HOST}}", "{{PORT}}"):
        assert placeholder in tpl
    assert "UMask=0077" in tpl
    assert "NoNewPrivileges=true" in tpl

