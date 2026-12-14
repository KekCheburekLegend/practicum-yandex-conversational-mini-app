"""Deterministic offline router used as a safe baseline and fallback.

The router does not depend on a model, network or database.  Intent groups
mirror the Registry manifests.  Matching groups contribute fixed weights;
softmax turns that evidence into probability-like scores, after which the
threshold, margin and dataset-boost logic is identical to ``OnnxE5Router``.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from re import Pattern

from .protocol import RouteOutcome

DATA_EXPLORER = "data-explorer"
PROJECT_PLANNER = "project-planner"
RESEARCH_BOARD = "research-board"
UNKNOWN = "unknown"

APP_IDS = (DATA_EXPLORER, PROJECT_PLANNER, RESEARCH_BOARD)


@dataclass(frozen=True, slots=True)
class IntentRule:
    """One Registry-style intent and the expressions that signal it."""

    app_id: str
    intent: str
    weight: float
    patterns: tuple[Pattern[str], ...]


def _rules(
    app_id: str,
    intent: str,
    weight: float,
    *expressions: str,
) -> IntentRule:
    return IntentRule(
        app_id=app_id,
        intent=intent,
        weight=weight,
        patterns=tuple(re.compile(expression, re.IGNORECASE) for expression in expressions),
    )


# ---------------------------------------------------------------------------
# Data Explorer: upload / inspect / filter / aggregate / dashboard / what-if
# ---------------------------------------------------------------------------
DATA_EXPLORER_RULES = (
    _rules(
        DATA_EXPLORER,
        "upload_csv_json",
        3.0,
        r"\bcsv\b",
        r"\bjson\b",
        r"\bexcel\b",
        r"\.xlsx?\b",
        r"\bзагруз\w*",
        r"\bupload(?:s|ed|ing)?\b",
        r"\bимпорт\w*",
        r"\bimport(?:s|ed|ing)?\b",
        r"\bфайл\w*",
        r"\bfile(?:s)?\b",
    ),
    _rules(
        DATA_EXPLORER,
        "analyze_dataset",
        2.5,
        r"\bдатасет\w*",
        r"\bdataset(?:s)?\b",
        r"\bданн\w*",
        r"\bdata(?:set)?s?\b",
        r"\bтаблиц\w*",
        r"\btable(?:s)?\b",
        r"\bдатафрейм\w*",
        r"\bdataframe(?:s)?\b",
        r"\bвыгрузк\w*",
        r"\bколонк\w*",
        r"\bcolumn(?:s)?\b",
        r"\bстрок\w*",
        r"\brows?\b",
        r"анализ\w*",
        r"\banaly[sz](?:e|es|ed|ing|is)\b",
    ),
    _rules(
        DATA_EXPLORER,
        "filter_and_group",
        2.5,
        r"фильтр\w*",
        r"\bfilter(?:s|ed|ing)?\b",
        r"группир\w*",
        r"\bgroup(?:s|ed|ing)?\b",
        r"group\s+by",
        r"\bсрез\w*",
        r"\bpivot(?:s)?\b",
        r"\bсегмент\w*",
        r"\bкатегор\w*",
        r"\bcategor(?:y|ies)\b",
        r"\bрегион\w*",
        r"\bregion(?:s|al)?\b",
        r"\bфилиал\w*",
        r"\bbranch(?:es)?\b",
        r"\bтовар\w*",
        r"\bproduct(?:s)?\b",
    ),
    _rules(
        DATA_EXPLORER,
        "dataset_summary",
        2.0,
        r"\bсводк\w*",
        r"\bsummary\b",
        r"\bстатистик\w*",
        r"\bstatistic(?:s|al)?\b",
        r"\bdescribe\b",
        r"\bсредн\w*",
        r"\baverage(?:s)?\b",
        r"\bмедиан\w*",
        r"\bmedian(?:s)?\b",
        r"\bсумм\w*",
        r"\bsum(?:s|med|ming)?\b",
        r"\bитог\w*",
        r"\btotal(?:s)?\b",
    ),
    _rules(
        DATA_EXPLORER,
        "build_dashboard",
        2.5,
        r"\bдашборд\w*",
        r"\bdashboard(?:s)?\b",
        r"\bграфик\w*",
        r"\bchart(?:s|ed|ing)?\b",
        r"\bplot(?:s|ted|ting)?\b",
        r"\bдиаграмм\w*",
        r"\bвизуализ\w*",
        r"\bvisuali[sz](?:e|es|ed|ing|ation)\b",
        r"\bраспределен\w*",
        r"\bdistribution(?:s)?\b",
    ),
    _rules(
        DATA_EXPLORER,
        "what_if",
        2.5,
        r"\bчто\s+если\b",
        r"\bwhat[- ]if\b",
        r"\bсценар\w*",
        r"\bscenario(?:s)?\b",
        r"\bсимуляц\w*",
        r"\bsimulat(?:e|es|ed|ing|ion)\b",
    ),
    _rules(
        DATA_EXPLORER,
        "sales_metrics",
        2.0,
        r"\bпродаж\w*",
        r"\bsales?\b",
        r"\bвыручк\w*",
        r"\brevenue(?:s)?\b",
        r"\bметрик\w*",
        r"\bmetric(?:s)?\b",
        r"\bkpi\b",
        r"\bприбыл\w*",
        r"\bprofit(?:s)?\b",
        r"\bзаказ\w*",
        r"\bamount(?:s)?\b",
    ),
)

# ---------------------------------------------------------------------------
# Project Planner: schedule / tasks / dependencies / deadlines / conflicts
# ---------------------------------------------------------------------------
PROJECT_PLANNER_RULES = (
    _rules(
        PROJECT_PLANNER,
        "build_schedule",
        3.0,
        r"\bплан\w*",
        r"\bplan(?:s|ned|ning)?\b",
        r"\bрасписан\w*",
        r"\bschedul(?:e|es|ed|ing)\b",
        r"\bкалендар\w*",
        r"\bcalendar(?:s)?\b",
        r"график\w*\s+(?:проект|работ|задач|спринт)\w*",
        r"\bgantt\b",
        r"\bгант\w*",
        r"\btimeline(?:s)?\b",
        r"дорожн\w*\s+карт\w*",
        r"\broadmap(?:s)?\b",
        r"критическ\w*\s+путь\w*",
        r"\bcritical\s+path\b",
    ),
    _rules(
        PROJECT_PLANNER,
        "manage_tasks",
        3.0,
        r"\bзадач\w*",
        r"\btask(?:s|ed|ing)?\b",
        r"\bбэклог\w*",
        r"\bbacklog(?:s)?\b",
        r"\bисполнител\w*",
        r"\bassign(?:ee|ees|ed|ing|s)?\b",
        r"story\s*points?\b",
        r"оценк\w*\s+задач\w*",
    ),
    _rules(
        PROJECT_PLANNER,
        "manage_dependencies",
        3.0,
        r"\bзависимост\w*",
        r"\bdepend(?:ence|encies|ency|ent|ents)?\b",
        r"\bпредшественник\w*",
        r"\bpredecessor(?:s)?\b",
        r"\bблокиру\w*",
        r"\bblock(?:er|ers|ing|ed|s)?\b",
    ),
    _rules(
        PROJECT_PLANNER,
        "set_deadline",
        2.5,
        r"\bдедлайн\w*",
        r"\bdeadline(?:s)?\b",
        r"\bсрок\w*",
        r"\bdue\s+date(?:s)?\b",
        r"дата\s+сдачи",
        r"\bmilestone(?:s)?\b",
        r"\bвех\w*",
    ),
    _rules(
        PROJECT_PLANNER,
        "detect_conflicts",
        2.5,
        r"\bконфликт\w*",
        r"\bconflict(?:s|ing|ed)?\b",
        r"\bпересечен\w*",
        r"\boverlap(?:s|ping|ped)?\b",
        r"\bперегруз\w*",
        r"двойн\w*\s+брон\w*",
        r"double[- ]book(?:ed|ing|s)?\b",
        r"\bколлизи\w*",
    ),
    _rules(
        PROJECT_PLANNER,
        "bulk_reschedule",
        2.5,
        r"\bпересчита\w*",
        r"\breschedul(?:e|es|ed|ing)\b",
        r"\bсдвин\w*",
        r"\bshift(?:s|ed|ing)?\b",
        r"\bперенес\w*",
        r"\breplan(?:s|ned|ning)?\b",
        r"\bпереплан\w*",
        r"\brecalculat(?:e|es|ed|ing)\b",
    ),
    _rules(
        PROJECT_PLANNER,
        "project_context",
        2.0,
        r"\bпроект\w*",
        r"\bproject(?:s)?\b",
        r"\bспринт\w*",
        r"\bsprint(?:s)?\b",
        r"\bрелиз\w*",
        r"\brelease(?:s|d)?\b",
        r"\bитераци\w*",
        r"\biteration(?:s)?\b",
    ),
    _rules(
        PROJECT_PLANNER,
        "manage_resources",
        1.5,
        r"\bресурс\w*",
        r"\bresource(?:s)?\b",
        r"загрузк\w*\s+команд\w*",
        r"\bcapacity\b",
        r"мощност\w*",
    ),
)

# ---------------------------------------------------------------------------
# Research Board: claims / sources / evidence / contradictions / fact-check
# ---------------------------------------------------------------------------
RESEARCH_BOARD_RULES = (
    _rules(
        RESEARCH_BOARD,
        "research_claims",
        3.0,
        r"\bутвержд\w*",
        r"\bclaim(?:s|ed|ing)?\b",
        r"\bгипотез\w*",
        r"\bhypothes(?:is|es|ize|ized|ising|izing)\b",
        r"\bтезис\w*",
        r"\bthes(?:is|es)\b",
        r"\bзаявлен\w*",
        r"\bstatement(?:s)?\b",
    ),
    _rules(
        RESEARCH_BOARD,
        "collect_sources",
        3.0,
        r"\bисточник\w*",
        r"\bsource(?:s)?\b",
        r"\bссылк\w*",
        r"\bcitation(?:s)?\b",
        r"\bлитератур\w*",
        r"\bliterature\b",
        r"\bстать[яиею]\w*",
        r"\bpaper(?:s)?\b",
        r"\bисследован\w*",
        r"\bresearch(?:es|ed|ing)?\b",
        r"\bstud(?:y|ies|ied)\b",
        r"\barticle(?:s)?\b",
    ),
    _rules(
        RESEARCH_BOARD,
        "link_evidence",
        3.0,
        r"\bдоказательств\w*",
        r"\bevidence\b",
        r"\bподтвержд\w*",
        r"неподтвержд\w*",
        r"\bsupport(?:s|ed|ing)?\b",
        r"\bопроверг\w*",
        r"\bunsupported\b",
        r"связ\w*\s+(?:с\s+)?(?:источник|доказательств|утвержд|claim|evidence|source)\w*",
    ),
    _rules(
        RESEARCH_BOARD,
        "detect_contradictions",
        3.0,
        r"\bпротивореч\w*",
        r"\bcontradict\w*",
        r"\bрасхожд\w*",
        r"\binconsisten\w*",
        r"конфликт\w*\s+источник\w*",
    ),
    _rules(
        RESEARCH_BOARD,
        "resolve_contradictions",
        2.5,
        r"разреш\w*\s+противореч\w*",
        r"\bresolv(?:e|es|ed|ing)\b",
        r"\bарбитраж\w*",
        r"\bпримир\w*",
    ),
    _rules(
        RESEARCH_BOARD,
        "research_board",
        2.0,
        r"доск\w*\s+исследован\w*",
        r"research\s+board",
        r"\bдоск\w*",
        r"\bboard(?:s)?\b",
        r"\bкарточк\w*",
        r"\bcard(?:s)?\b",
    ),
    _rules(
        RESEARCH_BOARD,
        "fact_check",
        2.5,
        r"\bфакт[- ]?чек\w*",
        r"fact[- ]?check\w*",
        r"проверк\w*\s+факт\w*",
        r"\bверификац\w*",
        r"\bverif(?:y|ies|ied|ying|ication)\b",
        r"\bфакт\w*",
        r"\bfact(?:s)?\b",
    ),
)

DEFAULT_RULES: tuple[IntentRule, ...] = (
    *DATA_EXPLORER_RULES,
    *PROJECT_PLANNER_RULES,
    *RESEARCH_BOARD_RULES,
)


class RuleBasedRouter:
    """Offline keyword/regex router with ONNX-compatible decision semantics."""

    model_version = "rule-based-v1"

    def __init__(
        self,
        threshold: float = 0.65,
        margin: float = 0.15,
        unknown_weight: float = 0.7,
        rules: tuple[IntentRule, ...] = DEFAULT_RULES,
    ) -> None:
        if not 0.0 <= threshold <= 1.0:
            raise ValueError("threshold must be between 0 and 1")
        if not 0.0 <= margin <= 1.0:
            raise ValueError("margin must be between 0 and 1")
        if unknown_weight < 0:
            raise ValueError("unknown_weight must be non-negative")

        self.threshold = threshold
        self.margin = margin
        self.unknown_weight = unknown_weight
        self.rules = rules

    def _raw_scores(self, query: str) -> tuple[dict[str, float], int]:
        text = " ".join(query.casefold().split())
        raw = {app_id: 0.0 for app_id in APP_IDS}
        matched_rules = 0

        for rule in self.rules:
            if any(pattern.search(text) for pattern in rule.patterns):
                raw[rule.app_id] += rule.weight
                matched_rules += 1

        raw[UNKNOWN] = self.unknown_weight
        return raw, matched_rules

    def _scores(self, query: str) -> tuple[dict[str, float], int]:
        raw, matched_rules = self._raw_scores(query)
        offset = max(raw.values())
        weights = {label: math.exp(value - offset) for label, value in raw.items()}
        total = sum(weights.values())
        scores = {label: weight / total for label, weight in weights.items()}
        return scores, matched_rules

    def route(self, query: str, has_dataset: bool = False) -> RouteOutcome:
        scores, matched_rules = self._scores(query)

        boosted = False
        if has_dataset and DATA_EXPLORER in scores:
            scores[DATA_EXPLORER] = min(1.0, scores[DATA_EXPLORER] + 0.15)
            total = sum(scores.values())
            scores = {label: value / total for label, value in scores.items()}
            boosted = True

        app_scores = {label: value for label, value in scores.items() if label != UNKNOWN}
        ranked = sorted(app_scores.items(), key=lambda item: item[1], reverse=True)
        top_app, top_score = ranked[0]
        second_app, second_score = ranked[1]
        unknown_score = scores.get(UNKNOWN, 0.0)
        rounded = {label: round(value, 4) for label, value in scores.items()}

        # A message that matched no intent at all is a normal conversational
        # turn, not an ambiguous mini-app request.  Return it to the chat shell
        # instead of forcing the user to choose an unrelated app.
        if matched_rules == 0 and not (has_dataset and boosted):
            return RouteOutcome(
                status="chat",
                app_id=None,
                candidates=[],
                confidence=round(top_score, 4),
                scores=rounded,
                reason="no_intent_evidence",
                model_version=self.model_version,
            )

        if unknown_score >= self.threshold or top_score < self.threshold:
            return RouteOutcome(
                status="manual_selection",
                app_id=None,
                candidates=[top_app, second_app],
                confidence=round(top_score, 4),
                scores=rounded,
                reason=f"below_threshold (top={top_score:.2f}, unknown={unknown_score:.2f})",
                model_version=self.model_version,
            )

        if (top_score - second_score) < self.margin:
            return RouteOutcome(
                status="manual_selection",
                app_id=None,
                candidates=[top_app, second_app],
                confidence=round(top_score, 4),
                scores=rounded,
                reason=f"low_margin ({top_app}={top_score:.2f} vs {second_app}={second_score:.2f})",
                model_version=self.model_version,
            )

        return RouteOutcome(
            status="matched",
            app_id=top_app,
            candidates=[top_app],
            confidence=round(top_score, 4),
            scores=rounded,
            reason="matched_with_dataset_boost" if boosted else "matched",
            model_version=self.model_version,
        )


__all__ = [
    "APP_IDS",
    "DATA_EXPLORER",
    "DEFAULT_RULES",
    "IntentRule",
    "PROJECT_PLANNER",
    "RESEARCH_BOARD",
    "RuleBasedRouter",
    "UNKNOWN",
]
