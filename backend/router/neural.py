import json
from pathlib import Path
from typing import Annotated

import numpy as np
import onnxruntime as ort
from fastapi import Depends, Request
from huggingface_hub import snapshot_download
from tokenizers import Tokenizer

from .protocol import RouteOutcome, RouterProtocol

LABEL_TO_APP_ID = {
    "data_explorer": "data-explorer",
    "project_planner": "project-planner",
    "research_board": "research-board",
    "unknown": "unknown",
}

REQUIRED_ARTIFACTS = ("model_int8.onnx", "router_meta.json", "tokenizer.json")


def _find_artifact(base: Path, name: str) -> Path | None:
    return next(base.rglob(name), None)


class OnnxE5Router:
    def __init__(
        self,
        artifact_dir: str | Path,
        hf_repo_id: str | None = "KekCheburekLegend/practicum-yandex-conversational-mini-app",
        hf_token: str | None = None,
        threshold: float = 0.65,
        margin: float = 0.15,
        max_len: int = 256,
    ) -> None:
        base = Path(artifact_dir)
        self.threshold = threshold
        self.margin = margin

        # 1. Скачиваем файлы из Hugging Face, если комплект ещё не закэширован в base.
        #    Проверяем все три артефакта: частично скачанная папка не должна
        #    блокировать повторную загрузку.
        missing = [name for name in REQUIRED_ARTIFACTS if _find_artifact(base, name) is None]
        if hf_repo_id and missing:
            base.mkdir(parents=True, exist_ok=True)
            snapshot_download(
                repo_id=hf_repo_id,
                local_dir=str(base),
                token=hf_token or None,
                allow_patterns=["*.onnx", "*.json"],
            )

        # 2. Рекурсивно находим скачанные файлы (даже если на HF они лежат во вложенной папке)
        model_path = _find_artifact(base, "model_int8.onnx")
        meta_path = _find_artifact(base, "router_meta.json")
        tok_path = _find_artifact(base, "tokenizer.json")

        if not (model_path and meta_path and tok_path):
            found = [p.name for p in base.rglob("*") if p.is_file()]
            raise FileNotFoundError(f"Не найдены артефакты модели в {base}. Найдено: {found}")

        # 3. Читаем метаданные из router_meta.json
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if isinstance(meta, list):
            raw_labels = meta
        elif "labels" in meta:
            raw_labels = meta["labels"]
        elif "id2label" in meta:
            id2label = meta["id2label"]
            raw_labels = [id2label[str(i)] for i in range(len(id2label))]
        else:
            raise ValueError(f"Не найдены метки классов в router_meta.json: {list(meta.keys())}")

        self.labels = [LABEL_TO_APP_ID.get(lbl, lbl) for lbl in raw_labels]
        self.max_len = int(meta.get("max_len", max_len)) if isinstance(meta, dict) else max_len

        self.tokenizer = Tokenizer.from_file(str(tok_path))
        self.tokenizer.enable_truncation(max_length=self.max_len)

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        self.session = ort.InferenceSession(
            str(model_path),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        self.output_name = self.session.get_outputs()[0].name

    def route(self, query: str, has_dataset: bool = False) -> RouteOutcome:
        enc = self.tokenizer.encode(f"query: {query.strip()}")
        logits = self.session.run(
            [self.output_name],
            {
                "input_ids": np.array([enc.ids], dtype=np.int64),
                "attention_mask": np.array([enc.attention_mask], dtype=np.int64),
            },
        )[0][0]

        exp = np.exp(logits - np.max(logits))
        probs = exp / np.sum(exp)
        scores = {lbl: float(p) for lbl, p in zip(self.labels, probs)}

        boosted = False
        if has_dataset and "data-explorer" in scores:
            scores["data-explorer"] = min(1.0, scores["data-explorer"] + 0.15)
            total = sum(scores.values())
            scores = {k: v / total for k, v in scores.items()}
            boosted = True

        app_scores = {k: v for k, v in scores.items() if k != "unknown"}
        ranked = sorted(app_scores.items(), key=lambda x: x[1], reverse=True)
        top_app, top_score = ranked[0]
        second_app, second_score = ranked[1]
        unknown_score = scores.get("unknown", 0.0)
        rounded = {k: round(v, 4) for k, v in scores.items()}

        if unknown_score >= self.threshold or top_score < self.threshold:
            return RouteOutcome(
                status="manual_selection",
                app_id=None,
                candidates=[top_app, second_app],
                confidence=round(top_score, 4),
                scores=rounded,
                reason=f"below_threshold (top={top_score:.2f}, unknown={unknown_score:.2f})",
            )

        if (top_score - second_score) < self.margin:
            return RouteOutcome(
                status="manual_selection",
                app_id=None,
                candidates=[top_app, second_app],
                confidence=round(top_score, 4),
                scores=rounded,
                reason=f"low_margin ({top_app}={top_score:.2f} vs {second_app}={second_score:.2f})",
            )

        return RouteOutcome(
            status="matched",
            app_id=top_app,
            candidates=[top_app],
            confidence=round(top_score, 4),
            scores=rounded,
            reason="matched_with_dataset_boost" if boosted else "matched",
        )


def get_router(request: Request) -> RouterProtocol:
    return request.app.state.router


RouterDep = Annotated[RouterProtocol, Depends(get_router)]

__all__ = [
    "LABEL_TO_APP_ID",
    "OnnxE5Router",
    "RouteOutcome",
    "RouterDep",
    "RouterProtocol",
    "get_router",
]
