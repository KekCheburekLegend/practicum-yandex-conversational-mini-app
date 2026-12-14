from __future__ import annotations

import json
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Annotated, Any

import numpy as np
import onnxruntime as ort
from fastapi import Depends, HTTPException, Request
from huggingface_hub import hf_hub_download
from tokenizers import Tokenizer

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_MANIFESTS_DIR = REPO_ROOT / "manifests"
DEFAULT_ARTIFACTS_DIR = REPO_ROOT / "backend" / "artifacts" / "e5_small_onnx_int8"

HF_REPO_ID = "KekCheburekLegend/practicum-yandex-conversational-mini-app"
HF_REQUIRED_FILES = ("e5_int8.onnx", "tokenizer.json", "tokenizer_config.json")


@dataclass
class RagDocument:
    doc_id: str
    text: str
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass
class RagHit:
    doc_id: str
    text: str
    raw_similarity: float
    attention_weight: float
    metadata: dict[str, Any]

REQUIRED_ARTIFACTS = ("model_int8.onnx", "router_meta.json", "tokenizer.json")

@dataclass
class RouteOutcome:
    status: str  # "matched" | "manual_selection" | "chat"
    app_id: str | None
    candidates: list[str]
    confidence: float
    scores: dict[str, float]
    reason: str
    # Оставлено со значением по умолчанию для обратной совместимости:
    # тесты и внешние интеграции создают RouteOutcome без этого поля.
    model_version: str = "e5-small-attn-int8"


def ensure_model_artifacts(
        artifacts_dir: Path,
        repo_id: str = HF_REPO_ID,
) -> tuple[Path, Path]:
    artifacts_dir.mkdir(parents=True, exist_ok=True)

    existing_onnx = [p for p in artifacts_dir.rglob("e5_int8.onnx") if ".cache" not in p.parts]
    if not existing_onnx:
        # Совместимость с более ранним именем артефакта из этого репозитория.
        existing_onnx = [p for p in artifacts_dir.rglob("model_int8.onnx") if ".cache" not in p.parts]
    existing_tok = [p for p in artifacts_dir.rglob("tokenizer.json") if ".cache" not in p.parts]

    if existing_onnx and existing_tok:
        return existing_onnx[0], existing_tok[0]

    if not repo_id:
        # ROUTER_ALLOW_DOWNLOAD=false passes repo_id=None.  Never fall through
        # to hf_hub_download in that case: it would contact the network with an
        # empty repository id.
        raise FileNotFoundError(
            f"Не найдены артефакты e5_int8.onnx/tokenizer.json в {artifacts_dir}. "
            "Загрузка отключена (ROUTER_ALLOW_DOWNLOAD=false)."
        )

    for filename in HF_REQUIRED_FILES:
        hf_hub_download(
            repo_id=repo_id,
            filename=filename,
            local_dir=str(artifacts_dir),
        )

    return artifacts_dir / "e5_int8.onnx", artifacts_dir / "tokenizer.json"


class AttentionRagEngine:
    def __init__(
            self,
            artifact_dir: str | Path = DEFAULT_ARTIFACTS_DIR,
            manifests_dir: str | Path = DEFAULT_MANIFESTS_DIR,
            hf_repo_id: str = HF_REPO_ID,
            threshold: float = 0.52,
            margin: float = 0.12,
            top_k: int = 8,
            temperature: float = 0.04,
            context_boost: float = 0.25,
            min_similarity: float = 0.78,
    ):
        self.artifacts_dir = Path(artifact_dir)
        self.manifests_dir = Path(manifests_dir)
        self.hf_repo_id = hf_repo_id
        self.threshold = threshold
        self.margin = margin
        self.top_k = top_k
        self.temperature = temperature
        self.context_boost = context_boost
        self.min_similarity = min_similarity
        self.model_version = f"e5-small-attn-int8"

        onnx_path, tokenizer_path = ensure_model_artifacts(
            artifacts_dir=self.artifacts_dir,
            repo_id=self.hf_repo_id,
        )

        self.tokenizer = Tokenizer.from_file(str(tokenizer_path))
        self.tokenizer.enable_truncation(max_length=160)
        self.tokenizer.enable_padding()

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.session = ort.InferenceSession(
            str(onnx_path),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        self.input_names = {inp.name for inp in self.session.get_inputs()}
        self.output_name = self.session.get_outputs()[0].name

        self.manifests_by_id: dict[str, dict[str, Any]] = {}
        self.documents: list[RagDocument] = []
        self.doc_matrix: np.ndarray | None = None

        self.reload()

    def _encode(self, prefixed_texts: list[str], batch_size: int = 64) -> np.ndarray:
        vectors = []
        for i in range(0, len(prefixed_texts), batch_size):
            batch = prefixed_texts[i: i + batch_size]
            encoded = self.tokenizer.encode_batch(batch)
            input_ids = np.array([e.ids for e in encoded], dtype=np.int64)
            attention_mask = np.array([e.attention_mask for e in encoded], dtype=np.int64)

            feeds: dict[str, np.ndarray] = {
                "input_ids": input_ids,
                "attention_mask": attention_mask,
            }
            if "token_type_ids" in self.input_names:
                feeds["token_type_ids"] = np.zeros_like(input_ids, dtype=np.int64)

            raw_out = self.session.run([self.output_name], feeds)[0]

            if raw_out.ndim == 3:
                mask_f = attention_mask[:, :, None].astype(np.float32)
                embs = (raw_out * mask_f).sum(axis=1) / np.clip(mask_f.sum(axis=1), 1e-9, None)
            else:
                embs = raw_out.astype(np.float32)

            norms = np.linalg.norm(embs, axis=1, keepdims=True)
            embs = embs / np.clip(norms, 1e-9, None)
            vectors.append(embs.astype(np.float32))

        return np.vstack(vectors)

    def reload(self) -> int:
        self.manifests_by_id.clear()
        docs: list[RagDocument] = []

        for path in sorted(self.manifests_dir.glob("*.json")):
            manifest = json.loads(path.read_text(encoding="utf-8"))
            app_id = manifest["app_id"]
            is_fallback = manifest.get("is_fallback", False)

            if not is_fallback:
                self.manifests_by_id[app_id] = manifest

            meta = {
                "app_id": app_id,
                "title": manifest.get("title", app_id),
                "is_fallback": is_fallback,
                "launch_endpoint": manifest.get("endpoints", {}).get("launch"),
            }
            # Индексируем короткие триггеры, интенты, примеры и описание
            chunks = (
                    manifest.get("short_triggers", [])
                    + manifest.get("intents", [])
                    + manifest.get("examples", [])
                    + ([manifest["description"]] if manifest.get("description") else [])
            )
            for idx, text in enumerate(chunks):
                if text and text.strip():
                    docs.append(
                        RagDocument(
                            doc_id=f"{app_id}#{idx}",
                            text=text.strip(),
                            metadata=meta,
                        )
                    )

        self.documents = docs
        if not docs:
            self.doc_matrix = None
            return 0

        self.doc_matrix = self._encode([f"passage: {d.text}" for d in docs])
        return len(docs)

    @staticmethod
    def _softmax(x: np.ndarray) -> np.ndarray:
        e = np.exp(x - np.max(x))
        return e / np.sum(e)

    def get_candidates(self) -> list[dict[str, Any]]:
        return [
            {
                "app_id": aid,
                "title": m.get("title", aid),
                "description": m.get("description", ""),
                "launch_endpoint": m.get("endpoints", {}).get("launch"),
            }
            for aid, m in self.manifests_by_id.items()
        ]

    def retrieve(self, query: str) -> list[RagHit]:
        clean = query.strip()
        if self.doc_matrix is None or not clean:
            return []

        word_count = len(clean.split())
        is_short = word_count <= 3

        effective_k = min(3 if is_short else 5, len(self.documents))
        effective_min_sim = 0.76 if is_short else 0.82
        effective_temp = 0.02 if is_short else 0.03
        effective_boost = 0.0 if is_short else 0.05

        q_vec = self._encode([f"query: {clean}"])[0]
        sims = self.doc_matrix @ q_vec

        top_idx = np.argpartition(sims, -effective_k)[-effective_k:]
        top_idx = top_idx[np.argsort(sims[top_idx])[::-1]]
        top_sims = sims[top_idx]

        if float(top_sims[0]) < effective_min_sim:
            return []

        top_vecs = self.doc_matrix[top_idx]
        peer_sim = top_vecs @ top_vecs.T
        base_attn = self._softmax(top_sims / effective_temp)
        ctx_support = peer_sim @ base_attn

        final_attn = self._softmax((top_sims + effective_boost * ctx_support) / effective_temp)

        return [
            RagHit(
                doc_id=self.documents[idx].doc_id,
                text=self.documents[idx].text,
                raw_similarity=round(float(sims[idx]), 4),
                attention_weight=round(float(w), 4),
                metadata=self.documents[idx].metadata,
            )
            for idx, w in zip(top_idx.tolist(), final_attn.tolist())
        ]

    def select_manual(self, app_id: str) -> RouteOutcome:
        if app_id == "none":
            return RouteOutcome(
                model_version="manual-user-override",
                status="chat",
                app_id=None,
                candidates=[],
                confidence=1.0,
                scores={"none": 1.0},
                reason="manual_chat_selected",
            )
        if app_id not in self.manifests_by_id:
            raise ValueError(f"Unknown app_id: {app_id}")

        return RouteOutcome(
            model_version="manual-user-override",
            status="matched",
            app_id=app_id,
            candidates=[app_id],
            confidence=1.0,
            scores={app_id: 1.0},
            reason="manual_user_selection",
        )

    def route(self, query: str, has_dataset: bool = False) -> RouteOutcome:
        hits = self.retrieve(query)

        if not hits and not (has_dataset and "data-explorer" in self.manifests_by_id):
            return RouteOutcome(
                model_version=self.model_version,
                status="chat",
                app_id=None,
                candidates=[],
                confidence=0.0,
                scores={},
                reason="below_min_similarity",
            )

        app_weights: dict[str, float] = defaultdict(float)
        for h in hits:
            app_weights[h.metadata["app_id"]] += h.attention_weight

        if has_dataset and "data-explorer" in self.manifests_by_id:
            app_weights["data-explorer"] = app_weights.get("data-explorer", 0.0) + 0.30

        total = sum(app_weights.values())
        app_weights = {k: v / total for k, v in app_weights.items()}
        ranked = sorted(app_weights.items(), key=lambda x: x[1], reverse=True)
        scores_dict = {k: round(v, 4) for k, v in ranked}

        best_app, best_conf = ranked[0]
        second_conf = ranked[1][1] if len(ranked) > 1 else 0.0
        cur_margin = best_conf - second_conf
        top_two = [app_id for app_id, _ in ranked[:2]]

        if best_app == "none":
            return RouteOutcome(
                model_version=self.model_version,
                status="chat",
                app_id=None,
                candidates=[],
                confidence=round(best_conf, 4),
                scores=scores_dict,
                reason="matched_unknown_manifest",
            )

        if best_conf < self.threshold:
            return RouteOutcome(
                model_version=self.model_version,
                status="manual_selection",
                app_id=None,
                candidates=top_two,
                confidence=round(best_conf, 4),
                scores=scores_dict,
                reason=f"low_confidence ({best_conf:.3f} < {self.threshold})",
            )

        if cur_margin < self.margin:
            return RouteOutcome(
                model_version=self.model_version,
                status="manual_selection",
                app_id=None,
                candidates=top_two,
                confidence=round(best_conf, 4),
                scores=scores_dict,
                reason=f"ambiguous_margin ({cur_margin:.3f} < {self.margin})",
            )

        return RouteOutcome(
            model_version=self.model_version,
            status="matched",
            app_id=best_app,
            candidates=[best_app],
            confidence=round(best_conf, 4),
            scores=scores_dict,
            reason="rag_attention_matched",
        )


def get_router(request: Request) -> AttentionRagEngine:
    instance: AttentionRagEngine | None = getattr(request.app.state, "router", None)
    if instance is None:
        raise HTTPException(status_code=503, detail="AttentionRagEngine is not initialized")
    return instance


RouterDep = Annotated[AttentionRagEngine, Depends(get_router)]

# Обратная совместимость: более ранние версии main.py и внешние интеграции
# импортировали класс под именем OnnxE5Router.
OnnxE5Router = AttentionRagEngine
