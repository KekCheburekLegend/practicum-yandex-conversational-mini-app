"""Store the original bytes of locally uploaded datasets."""

import sqlalchemy as sa
from alembic import op

revision = "a6c7308f1d2b"
down_revision = "8fc11f4775ae"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("datasets", sa.Column("original_bytes", sa.LargeBinary(), nullable=True))


def downgrade() -> None:
    op.drop_column("datasets", "original_bytes")
