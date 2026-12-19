#!/usr/bin/env python3
"""Unit tests for provider draft validation/testing without persistence."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

try:
    from . import _bootstrap  # noqa: F401
except ImportError:
    import _bootstrap  # noqa: F401

import provider_setup  # noqa: E402

META = {
    "id": "openai", "name": "OpenAI",
    "env": ["OPENAI_API_KEY"], "baseEnv": "OPENAI_BASE_URL",
    "baseEnvAliases": [], "baseUrl": "https://api.openai.com/v1",
    "model": "gpt-4.1-mini", "keyOptional": False,
}


def first_env(names):
    return "", ""


class ProviderSetupTest(unittest.TestCase):
    def test_draft_merge_and_validation(self):
        existing = {"apiKey": "saved-key", "baseUrl": "https://api.openai.com/v1"}
        with self.assertRaises(provider_setup.ProviderConfirmationRequired) as exc:
            provider_setup.merge_provider_body(
                existing, META,
                {"baseUrl": "https://proxy.example.com/v1", "model": "gpt-5"},
                first_env)
        self.assertIn("confirmBaseUrlChange", str(exc.exception))
        self.assertIn("api.openai.com", str(exc.exception))
        merged = provider_setup.merge_provider_body(
            existing, META,
            {"baseUrl": "https://proxy.example.com/v1", "apiKey": "new-key",
             "model": "gpt-5", "confirmBaseUrlChange": True},
            first_env)
        self.assertEqual(merged["apiKey"], "new-key")
        self.assertEqual(merged["baseUrl"], "https://proxy.example.com/v1")
        self.assertEqual(merged["model"], "gpt-5")
        with self.assertRaises(provider_setup.ProviderCallError):
            provider_setup.merge_provider_body(
                existing, META, {"baseUrl": "http://insecure.example.com/v1"}, first_env)
        with self.assertRaises(provider_setup.ProviderCallError):
            provider_setup.merge_provider_body(
                existing, META, {"baseUrl": "https://user:pw@x.example.com/v1"}, first_env)

    def test_test_provider_draft_uses_candidate_without_persisting(self):
        seen = {}

        def settings_fn(provider_id, overrides=None):
            cfg = (overrides or {}).get(provider_id) or {}
            return {
                "id": provider_id, "name": "OpenAI",
                "configured": bool(cfg.get("apiKey")),
                "apiKey": cfg.get("apiKey") or "",
                "baseUrl": cfg.get("baseUrl") or META["baseUrl"],
                "model": cfg.get("model") or META["model"],
            }

        def chat_fn(provider_id, prompt, system, max_tokens=32, settings=None):
            seen.update(settings or {})
            return {"text": "OK", "model": settings.get("model") or "",
                    "tokensIn": 3, "tokensOut": 1}

        result = provider_setup.test_provider_draft(
            "openai", {"apiKey": "draft-key", "model": "gpt-draft"},
            META, {}, {}, settings_fn, chat_fn, first_env)
        self.assertTrue(result["ok"])
        self.assertTrue(result["draft"])
        self.assertFalse(result["saved"])
        self.assertEqual(seen.get("apiKey"), "draft-key")
        self.assertEqual(seen.get("model"), "gpt-draft")
        self.assertEqual(result["model"], "gpt-draft")
        with self.assertRaises(provider_setup.ProviderNotConfigured):
            provider_setup.test_provider_draft(
                "openai", {}, META, {}, {}, settings_fn, chat_fn, first_env)

    def test_test_provider_draft_requires_base_url_confirmation(self):
        existing = {"apiKey": "saved-key", "baseUrl": "https://api.openai.com/v1"}
        with self.assertRaises(provider_setup.ProviderConfirmationRequired):
            provider_setup.test_provider_draft(
                "openai", {"baseUrl": "https://proxy.example.com/v1"},
                META, existing, {"openai": existing},
                lambda pid, overrides=None: {"id": pid, "name": "OpenAI",
                                             "configured": True},
                lambda *a, **k: {"text": "OK"}, first_env)
        called = {}

        def chat_fn(provider_id, prompt, system, max_tokens=32, settings=None):
            called["settings"] = settings
            return {"text": "OK", "model": "m"}

        result = provider_setup.test_provider_draft(
            "openai", {"baseUrl": "https://proxy.example.com/v1",
                       "confirmBaseUrlChange": True},
            META, existing, {"openai": existing},
            lambda pid, overrides=None: dict(
                {"id": pid, "name": "OpenAI", "configured": True},
                baseUrl=(overrides or {}).get(pid, {}).get("baseUrl", "")),
            chat_fn, first_env)
        self.assertTrue(result["ok"])
        self.assertEqual(called["settings"]["baseUrl"],
                         "https://proxy.example.com/v1")


if __name__ == "__main__":
    unittest.main()
