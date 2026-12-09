"""Safe construction of a router backend.

``build_router`` is the only place that decides between the neural router and
the offline baseline.  The default ``auto`` mode never accesses the network:
ONNX is used only when a complete local artifact set is already present.

Explicit class injection (``build_router(SomeRouter)``) is a documented test
seam: when the class differs from the real ``OnnxE5Router`` it is instantiated
without artifact checks.  This keeps existing API tests that monkeypatch
``main.OnnxE5Router`` working while production still goes through the factory.
"""

from __future__ import annotations

import inspect
import os
from pathlib import Path
from typing import Any

from .protocol import RouterProtocol
from .rule_based import RuleBasedRouter

REQUIRED_ARTIFACTS = ("e5_int8.onnx", "tokenizer.json")
MODEL_ARTIFACTS = ("e5_int8.onnx", "model_int8.onnx")
DEFAULT_HF_REPO = "KekCheburekLegend/practicum-yandex-conversational-mini-app"
DEFAULT_ARTIFACT_DIR = Path(__file__).resolve().parents[1] / "artifacts" / "e5_small_onnx_int8"
VALID_BACKENDS = ("auto", "onnx", "rule")


class RouterUnavailableError(RuntimeError):
    """Raised when an explicitly requested router backend cannot start."""


def _backend() -> str:
    value = (os.getenv("ROUTER_BACKEND") or "auto").strip().lower()
    if value not in VALID_BACKENDS:
        allowed = "|".join(VALID_BACKENDS)
        raise ValueError(f"ROUTER_BACKEND must be one of {allowed}, got {value!r}")
    return value


def _artifact_dir() -> Path:
    return Path(os.getenv("ONNX_ARTIFACT_DIR") or DEFAULT_ARTIFACT_DIR)


def _allow_download() -> bool:
    value = (os.getenv("ROUTER_ALLOW_DOWNLOAD") or "").strip().lower()
    return value in {"1", "true", "yes", "on"}


def _threshold() -> float:
    return float(os.getenv("ROUTER_THRESHOLD", "0.65"))


def _margin() -> float:
    return float(os.getenv("ROUTER_MARGIN", "0.15"))


def _missing_artifacts(base: Path) -> list[str]:
    # The RAG router loads an e5 int8 model; older deployments used the
    # ``model_int8.onnx`` name, so accept either spelling.  ``router_meta.json``
    # belonged to the previous router implementation and is no longer required.
    checks = (
        (MODEL_ARTIFACTS, "e5_int8.onnx (или model_int8.onnx)"),
        (("tokenizer.json",), "tokenizer.json"),
    )
    return [
        label
        for names, label in checks
        if not any(next(base.rglob(name), None) for name in names)
    ]


def _real_onnx_cls() -> type | None:
    try:
        from .neural import OnnxE5Router
    except ImportError:
        return None
    return OnnxE5Router


def _instantiate_onnx(router_cls: type, **kwargs: Any) -> RouterProtocol:
    """Instantiate a class that may accept only a subset of our kwargs.

    The production ONNX router accepts the full set; simple test doubles often
    define no ``__init__`` at all, so passing unknown kwargs would break them.
    """

    try:
        parameters = inspect.signature(router_cls).parameters
    except (TypeError, ValueError):
        return router_cls()

    accepts_kwargs = any(
        parameter.kind is inspect.Parameter.VAR_KEYWORD
        for parameter in parameters.values()
    )
    if accepts_kwargs:
        return router_cls(**kwargs)

    supported = {name: value for name, value in kwargs.items() if name in parameters}
    return router_cls(**supported)


def build_router(
    onnx_cls: type | None = None,
    *,
    real_onnx_cls: type | None = None,
) -> RouterProtocol:
    """Build a router according to ``ROUTER_BACKEND``.

    ``auto`` (default) uses ONNX only when all artifacts already exist and never
    downloads anything.  ``onnx`` fails clearly when artifacts are missing
    unless ``ROUTER_ALLOW_DOWNLOAD`` is truthy.  ``rule`` always returns the
    offline baseline.
    """

    backend = _backend()
    threshold = _threshold()
    margin = _margin()

    if backend == "rule":
        return RuleBasedRouter(threshold=threshold, margin=margin)

    real_cls = real_onnx_cls if real_onnx_cls is not None else _real_onnx_cls()
    injected = onnx_cls is not None and (real_cls is None or onnx_cls is not real_cls)

    # An explicitly injected implementation is a test/extension seam.  It does
    # not need model artifacts and is intentionally usable from ``auto`` too.
    if injected:
        return _instantiate_onnx(
            onnx_cls,
            artifact_dir=_artifact_dir(),
            hf_repo_id=_hf_repo_id() if _allow_download() else None,
            threshold=threshold,
            margin=margin,
        )

    artifact_dir = _artifact_dir()
    missing = _missing_artifacts(artifact_dir)
    allow_download = _allow_download()

    if backend == "auto":
        if missing:
            return RuleBasedRouter(threshold=threshold, margin=margin)
        target_cls = onnx_cls or real_cls
        if target_cls is None:
            return RuleBasedRouter(threshold=threshold, margin=margin)
        # A complete local artifact set is present, so auto can start ONNX
        # without the network even if downloads were allowed.
        return _instantiate_onnx(
            target_cls,
            artifact_dir=artifact_dir,
            hf_repo_id=None,
            threshold=threshold,
            margin=margin,
        )

    # backend == "onnx"
    target_cls = onnx_cls or real_cls
    if target_cls is None:
        raise RouterUnavailableError(
            "ONNX router dependencies are not installed. "
            "Install onnxruntime/tokenizers/huggingface_hub or set ROUTER_BACKEND=rule."
        )

    if missing and not allow_download:
        missing_names = ", ".join(missing)
        raise RouterUnavailableError(
            f"ONNX router artifacts are missing in '{artifact_dir}': {missing_names}. "
            "Put e5_int8.onnx (or model_int8.onnx) and tokenizer.json into "
            "ONNX_ARTIFACT_DIR, or set ROUTER_ALLOW_DOWNLOAD=1 to download them "
            "from Hugging Face, or set ROUTER_BACKEND=rule."
        )

    try:
        return _instantiate_onnx(
            target_cls,
            artifact_dir=artifact_dir,
            hf_repo_id=_hf_repo_id() if allow_download else None,
            threshold=threshold,
            margin=margin,
        )
    except RouterUnavailableError:
        raise
    except Exception as exc:  # pragma: no cover - exact model errors vary
        raise RouterUnavailableError(
            f"Failed to initialise ONNX router from '{artifact_dir}': {exc}"
        ) from exc


def _hf_repo_id() -> str:
    return os.getenv("HF_ROUTER_REPO") or DEFAULT_HF_REPO


__all__ = [
    "DEFAULT_ARTIFACT_DIR",
    "DEFAULT_HF_REPO",
    "REQUIRED_ARTIFACTS",
    "RouterUnavailableError",
    "VALID_BACKENDS",
    "build_router",
]
