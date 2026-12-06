"""Data Explorer UI schema, kept in sync with frontend/src/renderer/schema.ts."""
from __future__ import annotations

import math
from typing import Annotated, Literal

from pydantic import Field, StrictFloat, StrictInt

from explorer.models import Configuration, StrictModel

MAX_TEXT = 10_000
MAX_ITEMS = 100
MAX_TABLE_ROWS = 1_000
MAX_CHART_VALUE = 1_000_000_000.0
WHAT_IF_MULTIPLIERS = ["1.0", "1.1", "1.2", "1.5", "2.0"]

Text = Annotated[str, Field(max_length=MAX_TEXT)]
Identifier = Annotated[str, Field(min_length=1, max_length=100, pattern=r'^[a-zA-Z0-9_.-]+$')]


class TextProps(StrictModel):
    text: Text


class CardProps(StrictModel):
    title: Text


class TableProps(StrictModel):
    columns: Annotated[list[Text], Field(min_length=1, max_length=MAX_ITEMS)]
    rows: Annotated[
        list[Annotated[list[Text], Field(max_length=MAX_ITEMS)]],
        Field(max_length=MAX_TABLE_ROWS),
    ]


class ChartValue(StrictModel):
    label: Text
    value: StrictInt | StrictFloat = Field(ge=0, le=MAX_CHART_VALUE)


class ChartProps(StrictModel):
    title: Text
    values: Annotated[list[ChartValue], Field(max_length=MAX_ITEMS)]


class FilterProps(StrictModel):
    label: Text
    options: Annotated[list[Text], Field(min_length=1, max_length=MAX_ITEMS)]
    action: Identifier
    name: Identifier | None = None


class FormProps(StrictModel):
    label: Text
    action: Identifier


class TextNode(StrictModel):
    component_type: Literal['text']
    props: TextProps


class FilterNode(StrictModel):
    component_type: Literal['filter']
    props: FilterProps


class FormNode(StrictModel):
    component_type: Literal['form']
    props: FormProps
    nodes: Annotated[list[Node], Field(max_length=MAX_ITEMS)]


class CardNode(StrictModel):
    component_type: Literal['card']
    props: CardProps
    nodes: Annotated[list[Node], Field(max_length=MAX_ITEMS)]


class ChartNode(StrictModel):
    component_type: Literal['chart']
    props: ChartProps


class TableNode(StrictModel):
    component_type: Literal['table']
    props: TableProps


Node = Annotated[
    TextNode | FilterNode | FormNode | CardNode | ChartNode | TableNode,
    Field(discriminator='component_type'),
]


class UISchema(StrictModel):
    schema_version: Literal['1.0'] = '1.0'
    app_id: Literal['data-explorer'] = 'data-explorer'
    nodes: Annotated[list[Node], Field(max_length=MAX_ITEMS)]


def _is_number(value) -> bool:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _stringify(value) -> str:
    if value is None:
        return ''
    if isinstance(value, bool):
        return 'true' if value else 'false'
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def _text(value) -> str:
    return _stringify(value)[:MAX_TEXT]


def _summary_nodes(aggregates: dict) -> list[dict]:
    nodes = [{
        'component_type': 'text',
        'props': {'text': f"Записей: {aggregates.get('count', 0)}"},
    }]
    for name, value in (aggregates.get('sums') or {}).items():
        if _is_number(value):
            nodes.append({
                'component_type': 'text',
                'props': {'text': f"Сумма {name}: {_text(value)}"},
            })
    return nodes


def _chart_values(columns: list[dict], aggregates: dict) -> list[dict]:
    numeric_names = {column['name'] for column in columns if column.get('type') == 'number'}
    values = []
    for group in (aggregates.get('groups') or [])[:MAX_ITEMS]:
        sums = group.get('sums') or {}
        numbers = [
            value
            for name, value in sums.items()
            if name in numeric_names and _is_number(value)
        ]
        if numbers:
            try:
                total = math.fsum(numbers)
            except OverflowError:
                total = MAX_CHART_VALUE
        else:
            total = group.get('count', 0)
        if not _is_number(total):
            total = 0
        values.append({
            'label': _text(group.get('value')),
            'value': min(max(float(total), 0.0), MAX_CHART_VALUE),
        })
    return values


def _category_options(columns: list[dict], rows: list[dict]) -> list[str]:
    column = next(
        (item['name'] for item in columns if item.get('type') == 'string'),
        None,
    )
    options: list[str] = []
    seen: set[str] = set()
    if column is not None:
        for row in rows:
            value = row.get(column)
            if isinstance(value, str) and value not in seen:
                seen.add(value)
                options.append(_text(value))
                if len(options) >= MAX_ITEMS - 1:
                    break
    return [*options, 'Все']


def _grouping_options(columns: list[dict]) -> list[str]:
    options = [
        _text(column['name'])
        for column in columns
        if column.get('type') == 'string'
    ][:MAX_ITEMS]
    return options or ['Все']


def make_ui_schema(dataset: dict, config: Configuration, aggregates: dict) -> dict:
    columns = dataset.get('columns') or []
    source_rows = dataset.get('rows') or []
    column_names = [_text(column['name']) for column in columns][:MAX_ITEMS]
    table_rows = [
        [_text(row.get(column['name'])) for column in columns[:MAX_ITEMS]]
        for row in source_rows[:MAX_TABLE_ROWS]
    ]

    nodes = [
        {'component_type': 'text', 'props': {'text': 'Исходные данные не изменяются'}},
        {
            'component_type': 'card',
            'props': {'title': 'Сводка'},
            'nodes': _summary_nodes(aggregates),
        },
        {
            'component_type': 'chart',
            'props': {
                'title': 'Суммы по группам',
                'values': _chart_values(columns, aggregates),
            },
        },
        {
            'component_type': 'filter',
            'props': {
                'label': 'Категория',
                'options': _category_options(columns, source_rows),
                'action': 'filter_category',
                'name': 'category',
            },
        },
        {
            'component_type': 'form',
            'props': {'label': 'What-if', 'action': 'apply_what_if'},
            'nodes': [{
                'component_type': 'filter',
                'props': {
                    'label': 'Множитель',
                    'options': WHAT_IF_MULTIPLIERS,
                    'action': 'what_if_multiplier',
                    'name': 'multiplier',
                },
            }],
        },
        {
            'component_type': 'form',
            'props': {'label': 'Группировка', 'action': 'apply_grouping'},
            'nodes': [{
                'component_type': 'filter',
                'props': {
                    'label': 'Колонка',
                    'options': _grouping_options(columns),
                    'action': 'group_by',
                    'name': 'group_by',
                },
            }],
        },
        {
            'component_type': 'table',
            'props': {'columns': column_names, 'rows': table_rows},
        },
    ]
    return UISchema(nodes=nodes).model_dump(mode='json', exclude_none=True)
