from sqlalchemy import select

from core.base_storage import BaseAppStore, StoreConflict, StoreNotFound
from explorer.analysis import ALGORITHM_VERSION, calculate
from explorer.models import Configuration, SaveState
from explorer.ui import make_ui_schema
from models.tables import AppSession, Conversation, Dataset, StateVersion


class ExplorerStore(BaseAppStore):
    app_id = "data-explorer"
    algorithm_version = ALGORITHM_VERSION

    def _payload(self, dataset: dict, config: Configuration) -> dict:
        return {
            "configuration": config.model_dump(mode="json"),
            "aggregates": calculate(dataset, config),
        }

    def build_ui(self, payload: dict) -> dict:
        return {}

    async def create(self, user_id: str, conversation_id: str | None,
                     filename: str, raw: bytes, parsed: dict,
                     s3_bucket: str | None = None, s3_key: str | None = None,
                     ) -> tuple[AppSession, StateVersion, Dataset]:
        config = Configuration()
        initial = self._payload(parsed, config)
        schema = make_ui_schema(parsed, config, initial["aggregates"])
        if conversation_id is None:
            conversation = Conversation(user_id=user_id, title="Data Explorer")
            self.db.add(conversation)
            await self.db.flush()
            conversation_id = conversation.id
        dataset = Dataset(
            conversation_id=conversation_id,
            filename=filename,
            file_ext=filename.rsplit(".", 1)[-1].lower(),
            size_bytes=len(raw),
            sha256=parsed["sha256"],
            s3_bucket=s3_bucket,
            s3_key=s3_key,
            original_bytes=None if s3_key else raw,
            parsed_dataset=parsed,
        )
        self.db.add(dataset)
        await self.db.flush()
        session, state = await self.create_session(
            conversation_id, user_id, initial, dataset_id=dataset.id, ui_schema=schema,
        )
        return session, state, dataset

    async def dataset_for(self, session: AppSession) -> Dataset:
        result = await self.db.execute(
            select(Dataset).where(
                Dataset.id == session.dataset_id,
                Dataset.conversation_id == session.conversation_id,
            )
        )
        dataset = result.scalar_one_or_none()
        if dataset is None:
            raise StoreNotFound("Исходный набор данных не найден")
        return dataset

    async def save(self, session: AppSession, dataset: Dataset, user_id: str,
                   update: SaveState) -> tuple[AppSession, StateVersion]:
        if (session.algorithm_version, session.state_schema_version) != (
                self.algorithm_version, self.state_schema_version,
        ):
            raise StoreConflict("Нужна миграция версии алгоритма или формата состояния")

        config = update.configuration
        parsed = dataset.parsed_dataset
        session, state, _ = await self.commit_action(
            session_id=session.id,
            user_id=user_id,
            expected_version=update.expected_version,
            action_name="save_configuration",
            operation_dump=config.model_dump(mode="json"),
            compute_next_payload=lambda _: self._payload(parsed, config),
            build_ui=lambda payload: make_ui_schema(parsed, config, payload["aggregates"]),
        )
        return session, state

    critical_actions = frozenset({"reset_configuration", "export"})

    async def request_critical_action(
        self,
        session: AppSession,
        user_id: str,
        expected_version: int,
        action_name: str,
    ) -> tuple[AppSession, StateVersion, dict | None]:
        return await self.commit_action(
            session_id=session.id,
            user_id=user_id,
            expected_version=expected_version,
            action_name=action_name,
            operation_dump={"action": action_name},
            compute_next_payload=lambda current: current,
        )

    async def decide(
        self,
        session: AppSession,
        dataset: Dataset,
        confirmation_id: str,
        approved: bool,
    ) -> tuple[AppSession, StateVersion, dict]:
        def apply_approved(current_payload: dict, op_args: dict):
            action = op_args.get("action")
            if action == "reset_configuration":
                config = Configuration()
                return self._payload(dataset.parsed_dataset, config), {"reset": True}
            if action == "export":
                return current_payload, {"export": {"filename": dataset.filename, "payload": current_payload}}
            return current_payload, None

        session_row, state_row, result = await self.resolve_confirmation(
            session_id=session.id,
            confirmation_id=confirmation_id,
            approved=approved,
            apply_approved_operation=apply_approved,
        )
        if approved and result.get("reset"):
            state_row.ui_schema = make_ui_schema(
                dataset.parsed_dataset, Configuration(), state_row.payload["aggregates"]
            )
            await self.db.commit()
            await self.db.refresh(state_row)

        return session_row, state_row, result
