"""Single source of truth for the Aperdex code version used by in-app updates."""

__version__ = "1.6.0"

# Oldest desktop shell (installer) that can run this code. Bump it whenever the update needs a
# newer Python runtime, new Python dependencies, or new desktop (Electron) features.
MIN_SHELL_VERSION = "1.5.0"
