import os
from contextlib import asynccontextmanager
from functools import lru_cache
from pathlib import Path
from typing import Annotated

from aiobotocore.session import AioSession, get_session
from botocore.client import Config
from botocore.exceptions import ClientError
from fastapi import Depends

from core.config import (
    RUSTFS_ACCESS_KEY,
    RUSTFS_BUCKET,
    RUSTFS_ENDPOINT_URL,
    RUSTFS_SECRET_KEY,
    USE_S3
)


class S3Client:
    def __init__(self) -> None:
        self.enabled = USE_S3
        self.bucket = RUSTFS_BUCKET
        self._session: AioSession = get_session()
        self._client_kwargs = {
            "service_name": "s3",
            "endpoint_url": RUSTFS_ENDPOINT_URL,
            "aws_access_key_id": RUSTFS_ACCESS_KEY,
            "aws_secret_access_key": RUSTFS_SECRET_KEY,
            "region_name": "us-east-1",
            "config": Config(
                signature_version="s3v4",
                s3={"addressing_style": "path"},
            ),
        }

    @asynccontextmanager
    async def get_client(self):
        async with self._session.create_client(**self._client_kwargs) as client:
            yield client

    async def ensure_bucket(self) -> None:
        if not self.enabled:
            return
        async with self.get_client() as client:
            try:
                await client.head_bucket(Bucket=self.bucket)
            except ClientError:
                await client.create_bucket(Bucket=self.bucket)

    async def upload_bytes(
            self,
            object_key: str,
            data: bytes,
            content_type: str = "application/octet-stream",
    ) -> tuple[str | None, str | None, bool]:
        """Return (bucket, key, created). `created` is false for an existing object."""
        if not self.enabled:
            return None, None, False

        await self.ensure_bucket()
        async with self.get_client() as client:

            try:
                await client.head_object(Bucket=self.bucket, Key=object_key)
                return self.bucket, object_key, False  # Файл с таким SHA-256 уже есть в S3, не грузим повторно!
            except ClientError:
                pass

            await client.put_object(
                Bucket=self.bucket,
                Key=object_key,
                Body=data,
                ContentType=content_type,
            )
        return self.bucket, object_key, True

    async def upload_file(self, file_path: str | Path) -> tuple[str | None, str | None, bool]:
        path = Path(file_path)
        return await self.upload_bytes(path.name, path.read_bytes())

    async def delete_file(self, object_key: str | None) -> None:
        if not self.enabled or not object_key:
            return
        async with self.get_client() as client:
            await client.delete_object(Bucket=self.bucket, Key=object_key)


@lru_cache(maxsize=1)
def get_s3_client() -> S3Client:
    return S3Client()


S3Dep = Annotated[S3Client, Depends(get_s3_client)]
