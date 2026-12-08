"""Smoke fixture for basedpyright and debugpy."""

from dataclasses import dataclass


@dataclass
class User:
    id: int
    name: str


def describe(user: User) -> str:
    # TODO: use f-string formatting options
    return f"{user.id}: {user.name}"


if __name__ == "__main__":
    print(describe(User(1, "Forge")))
