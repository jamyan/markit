import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"


def upgrade():
    op.create_table(
        "sync_owners",
        sa.Column("account_id", sa.Integer(), sa.ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("owner", sa.String(36), nullable=False, unique=True),
    )
    op.create_table(
        "sync_receipts",
        sa.Column("owner", sa.String(36), sa.ForeignKey("sync_owners.owner", ondelete="CASCADE"), primary_key=True),
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
    )


def downgrade():
    op.drop_table("sync_receipts")
    op.drop_table("sync_owners")
