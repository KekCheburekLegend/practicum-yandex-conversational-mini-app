"""Сохранение структурированного результата ИИ-агента в сообщении ассистента."""

import sqlalchemy as sa
from alembic import op

revision = "c4d9e2a7b1f0"
down_revision = "a6c7308f1d2b"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("messages", sa.Column("agent_payload", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("messages", "agent_payload")
