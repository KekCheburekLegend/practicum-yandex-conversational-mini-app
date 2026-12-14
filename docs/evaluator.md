# Evaluator: офлайн-отчёт

`scripts/evaluate.py` формирует отчёт по осям приёмки:

- **routing accuracy** — точный выбор приложения на размеченном наборе
  `evaluator/routing_cases.json` (96 запросов, минимум 90%);
- **routing safety** — неоднозначные и off-topic запросы не запускают
  приложение (`manual_selection` или `chat`);
- **schema validity** — реальные UI-схемы трёх приложений проходят allowlist
  примитивов и графовые инварианты;
- **state round-trip** — версии, `session_id`, `app_id` и payload трёх
  приложений переживают сериализацию JSON;
- **six product scenarios** — воспроизводимый фильтр/what-if Data Explorer,
  отказ неизвестного фильтра, два конфликта Project Planner, утверждение без
  evidence и противоречие Research Board.

Запуск из корня репозитория:

```powershell
python scripts/evaluate.py
python scripts/evaluate.py --json
```

Скрипт не требует PostgreSQL, ONNX-артефактов, сети или запущенного сервера.
Он возвращает код `1`, если хотя бы одна проверка не прошла. Полные
HTTP end-to-end сценарии с состоянием в PostgreSQL по-прежнему проверяются
интеграционными тестами (`RUNTIME_INTEGRATION_TESTS=1`).
