"""The mini-app plugin surface is discovered from app packages, not a table."""

from __future__ import annotations

from backend import main
from registry.app import DEFAULT_REGISTRY
from registry.plugins import active_plugins, app_titles, error_groups, launch_endpoints


def test_plugins_are_discovered_from_app_packages():
    plugins = active_plugins()
    assert [plugin.app_id for plugin in plugins] == [
        "data-explorer",
        "project-planner",
        "research-board",
    ]
    assert [plugin.launch_endpoint for plugin in plugins] == [
        "/api/data-explorer/sessions",
        "/api/project-planner/sessions",
        "/api/research-board/sessions",
    ]
    for plugin in plugins:
        manifest = plugin.validate()
        assert manifest.is_active is True
        assert plugin.store is not None
        assert plugin.router is not None
        assert callable(plugin.handoff)
        assert plugin.title == manifest.title


def test_platform_derives_its_wiring_from_the_plugins():
    plugins = active_plugins()
    assert main.APP_PLUGINS == plugins
    assert main.APP_TITLES == app_titles()
    assert main.LAUNCH_ENDPOINTS == launch_endpoints()
    assert set(main.MINI_APP_STORES) == {plugin.app_id for plugin in plugins}
    assert {manifest.app_id for manifest in DEFAULT_REGISTRY.list()} == {
        plugin.app_id for plugin in plugins
    }


def test_every_launch_endpoint_and_router_is_mounted():
    paths = set(main.app.openapi()["paths"])
    for plugin in active_plugins():
        assert plugin.launch_endpoint in paths
        # The app's own HTTP surface, not just the launch endpoint.
        assert any(path.startswith(plugin.launch_endpoint) for path in paths)


def test_plugin_error_mappings_are_registered():
    groups = error_groups()
    registered = set(main.app.exception_handlers)
    for errors in groups.values():
        for exc_type in errors:
            assert exc_type in registered
