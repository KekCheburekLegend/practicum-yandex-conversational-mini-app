"""Target-specific tests for the AI collaborator's manifest bridge."""

from __future__ import annotations

import json

from registry.actions import BASE_PATHS, build_agent_manifest
from registry.catalog import build_registry
from services.agent_hub import manifest_to_openai_tools


def test_agent_manifest_uses_registry_metadata_and_real_action_schemas():
    registry = build_registry()

    for manifest in registry.list():
        rich = build_agent_manifest(manifest)

        assert rich["app_id"] == manifest.app_id
        assert rich["title"] == manifest.title
        assert rich["description"] == manifest.description
        assert rich["endpoints"]["base_path"] == BASE_PATHS[manifest.app_id]
        assert rich["allowed_actions"]

        tools = manifest_to_openai_tools(rich)
        names = [tool["function"]["name"] for tool in tools]
        assert len(names) == len(set(names))
        assert names == [item["action"] for item in rich["allowed_actions"]]

        for tool in tools:
            parameters = tool["function"]["parameters"]
            serialized = json.dumps(parameters)
            # Providers receive a flat schema; no unresolved Pydantic refs.
            assert "$ref" not in serialized
            assert "$defs" not in serialized
            assert parameters["properties"]["action"]["enum"] == [
                tool["function"]["name"]
            ]


def test_agent_manifest_marks_critical_registry_actions_for_confirmation():
    registry = build_registry()

    board = build_agent_manifest(registry.get("research-board"))
    by_name = {item["action"]: item for item in board["allowed_actions"]}
    assert by_name["delete_claim"]["requires_confirmation"] is True
    assert by_name["bulk_delete_links"]["requires_confirmation"] is True
    assert by_name["export"]["requires_confirmation"] is True
    assert by_name["add_claim"]["requires_confirmation"] is False

    planner = build_agent_manifest(registry.get("project-planner"))
    by_name = {item["action"]: item for item in planner["allowed_actions"]}
    assert by_name["delete_task"]["requires_confirmation"] is True
    assert by_name["bulk_shift_durations"]["requires_confirmation"] is True
    assert by_name["add_task"]["requires_confirmation"] is False


def test_manifest_to_tools_supports_compact_registry_manifests():
    tools = manifest_to_openai_tools(
        {
            "app_id": "demo-app",
            "allowed_actions": ["save_configuration"],
            "critical_actions": ["export"],
        }
    )

    assert [tool["function"]["name"] for tool in tools] == ["save_configuration"]
    parameters = tools[0]["function"]["parameters"]
    assert parameters["required"] == ["action"]
    assert parameters["properties"]["action"]["enum"] == ["save_configuration"]
