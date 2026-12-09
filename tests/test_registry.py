from datetime import datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.registry import catalog
from backend.registry.app import router
from backend.registry.catalog import (
    APP_VERSION,
    STATE_SCHEMA_VERSION,
    Registry,
    build_registry,
)
from backend.registry.models import AppManifest, VersionedStateEnvelope

REQUIRED_APP_IDS = ["data-explorer", "project-planner", "research-board"]
SUMMARY_FIELDS = {
    "app_id",
    "version",
    "title",
    "description",
    "intents",
    "allowed_actions",
    "critical_actions",
    "state_schema_version",
}


def manifest_payload(**overrides):
    payload = {
        "app_id": "demo-app",
        "version": "1.0.0",
        "title": "Demo App",
        "description": "Demo manifest used by contract tests.",
        "intents": ["demo_task"],
        "input_schema": {"type": "object", "properties": {}},
        "output_schema": {"type": "object", "properties": {}},
        "allowed_actions": ["save_configuration"],
        "critical_actions": [],
        "state_schema_version": "1.0",
    }
    payload.update(overrides)
    return payload


def envelope_payload(**overrides):
    payload = {
        "session_id": "session-123",
        "app_id": "project-planner",
        "app_version": "1.0.0",
        "state_schema_version": "1.0",
        "state_version": 1,
        "payload": {"tasks": []},
        "updated_at": datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc),
    }
    payload.update(overrides)
    return payload


@pytest.fixture(scope="module")
def api():
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        yield client


def test_default_registry_contains_three_valid_apps():
    registry = build_registry()
    manifests = registry.list()

    assert [manifest.app_id for manifest in manifests] == REQUIRED_APP_IDS
    assert len(registry) == 3
    assert len({manifest.app_id for manifest in manifests}) == 3

    for manifest in manifests:
        assert isinstance(manifest, AppManifest)
        assert manifest.version == APP_VERSION
        assert manifest.state_schema_version == STATE_SCHEMA_VERSION
        assert manifest.is_active is True
        assert manifest.intents
        assert manifest.input_schema["type"] == "object"
        assert manifest.output_schema["type"] == "object"
        assert set(manifest.critical_actions) <= set(manifest.allowed_actions)
        assert registry.get(manifest.app_id) == manifest

    assert registry.get("does-not-exist") is None
    assert registry.validate_all() is True


@pytest.mark.parametrize(
    "overrides",
    [
        {"app_id": "Bad_App"},
        {"app_id": ""},
        {"app_id": "bad app"},
        {"version": ""},
        {"version": "-1.0.0"},
        {"version": "not-a-version"},
        {"state_schema_version": ""},
        {"intents": []},
        {"allowed_actions": ["export", "export"]},
        {"critical_actions": ["export"]},
    ],
)
def test_invalid_manifest_is_rejected(overrides):
    with pytest.raises(ValidationError):
        AppManifest.model_validate(manifest_payload(**overrides))


def test_manifest_missing_required_field_is_rejected():
    payload = manifest_payload()
    del payload["description"]

    with pytest.raises(ValidationError):
        AppManifest.model_validate(payload)


def test_manifest_rejects_unknown_fields():
    with pytest.raises(ValidationError):
        AppManifest.model_validate(manifest_payload(unexpected="value"))


def test_duplicate_registration_is_rejected():
    registry = Registry()
    first = AppManifest.model_validate(manifest_payload(app_id="duplicate-app"))
    second = AppManifest.model_validate(
        manifest_payload(app_id="duplicate-app", title="Another title")
    )

    registry.register(first)
    with pytest.raises(ValueError, match="Duplicate app_id"):
        registry.register(second)

    assert registry.list() == [first]


def test_versioned_state_envelope_validates():
    envelope = VersionedStateEnvelope.model_validate(envelope_payload())

    assert envelope.session_id == "session-123"
    assert envelope.app_id == "project-planner"
    assert envelope.state_version == 1
    assert envelope.payload == {"tasks": []}
    assert envelope.updated_at.tzinfo is not None


@pytest.mark.parametrize(
    "overrides",
    [
        {"state_version": 0},
        {"state_version": -1},
        {"state_version": "1"},
        {"app_id": "Project Planner"},
        {"app_version": "-1.0.0"},
    ],
)
def test_versioned_state_envelope_rejects_invalid_values(overrides):
    with pytest.raises(ValidationError):
        VersionedStateEnvelope.model_validate(envelope_payload(**overrides))


def test_versioned_state_envelope_rejects_extra_field():
    with pytest.raises(ValidationError):
        VersionedStateEnvelope.model_validate(
            envelope_payload(unexpected="value")
        )


def test_versioned_state_envelope_rejects_missing_field():
    payload = envelope_payload()
    del payload["payload"]

    with pytest.raises(ValidationError):
        VersionedStateEnvelope.model_validate(payload)


def test_list_apps_endpoint_returns_three_summaries(api):
    response = api.get("/api/v1/apps")

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"apps"}
    assert [app["app_id"] for app in body["apps"]] == REQUIRED_APP_IDS
    for app in body["apps"]:
        assert set(app) == SUMMARY_FIELDS
        assert app["version"] == APP_VERSION
        assert app["state_schema_version"] == STATE_SCHEMA_VERSION


def test_get_app_endpoint_returns_full_manifest(api):
    response = api.get("/api/v1/apps/project-planner")

    assert response.status_code == 200
    manifest = response.json()
    assert manifest["app_id"] == "project-planner"
    assert manifest["is_active"] is True
    assert "input_schema" in manifest
    assert "output_schema" in manifest
    assert manifest["critical_actions"] == [
        "delete_task",
        "bulk_shift_durations",
        "export",
    ]


def test_get_unknown_app_returns_404(api):
    response = api.get("/api/v1/apps/unknown-app")

    assert response.status_code == 404
    assert response.json()["detail"]


def test_build_registry_rejects_injected_bad_manifest(monkeypatch):
    duplicate = AppManifest.model_validate(manifest_payload(app_id="injected-app"))
    monkeypatch.setattr(catalog, "default_manifests", lambda: [duplicate, duplicate])

    with pytest.raises(ValueError, match="Duplicate app_id"):
        catalog.build_registry()


def test_build_registry_rejects_invalid_manifest_instance():
    manifest = AppManifest.model_validate(manifest_payload())
    tampered = AppManifest.model_construct(
        **{**manifest.model_dump(), "version": "-1.0.0"}
    )

    with pytest.raises(ValueError):
        build_registry([tampered])
