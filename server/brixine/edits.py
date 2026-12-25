"""Step 08: edit by typing (local edits through the ID mask). Filled in with step 08."""
from .store import StoreError


def prepare(*a, **k):
    raise StoreError("Editing by typing comes in step 08.", 400, "bad_request")


def prompt(*a, **k):  # pragma: no cover
    return ""
