#!/usr/bin/env python3
"""Provider configuration candidate building and draft connection tests.

Kept separate from bridge.py so the HTTP layer stays thin and the draft test
can exercise the exact same validation (Base URL confirmation, key handling)
without persisting anything.
"""
from __future__ import annotations

import time
from urllib.parse import urlparse


class ProviderNotConfigured(Exception):
    pass


class ProviderCallError(Exception):
    pass


class ProviderConfirmationRequired(ProviderCallError):
    pass


def provider_text(value, limit, label):
    text = str(value or "").strip()
    if len(text) > limit:
        raise ProviderCallError("%s is too long (max %d characters)" % (label, limit))
    if "\r" in text or "\n" in text:
        raise ProviderCallError("%s must be a single line" % label)
    return text


def merge_provider_body(existing, meta, body, first_env, normalize_pricing=None):
    """Merge one configure/test request body into a stored provider record."""
    existing = dict(existing) if isinstance(existing, dict) else {}
    merged = dict(existing)
    body = body if isinstance(body, dict) else {}
    if body.get("useEnvironment"):
        env_key, env_key_name = first_env(meta.get("env", []))
        base_names = [meta.get("baseEnv", "")] + list(meta.get("baseEnvAliases") or [])
        env_base, _ = first_env(base_names)
        model_names = [meta.get("modelEnv", "")] + list(meta.get("modelEnvAliases") or [])
        env_model, _ = first_env(model_names)
        if env_key:
            merged.pop("apiKey", None)
            merged["useEnvironment"] = True
            merged["authType"] = (
                "bearer" if env_key_name == "ANTHROPIC_AUTH_TOKEN" else "x-api-key")
        if env_base:
            merged["baseUrl"] = env_base
        if env_model:
            merged["model"] = env_model
    if "apiKey" in body:
        api_key = provider_text(body.get("apiKey"), 4096, "API key")
        if api_key:
            merged["apiKey"] = api_key
            if not body.get("useEnvironment"):
                merged["authType"] = "x-api-key"
        elif body.get("clearKey"):
            merged["apiKey"] = ""
    if "baseUrl" in body:
        base_url = provider_text(body.get("baseUrl"), 500, "base URL")
        if base_url:
            parsed = urlparse(base_url)
            if parsed.scheme not in ("http", "https") or not parsed.hostname:
                raise ProviderCallError("base URL must be an http(s) URL")
            if parsed.username or parsed.password:
                raise ProviderCallError("base URL must not contain credentials")
            host = (parsed.hostname or "").lower()
            if parsed.scheme == "http" and host not in ("127.0.0.1", "localhost", "::1"):
                raise ProviderCallError(
                    "base URL must use https unless it points to localhost")
            old_base = str(
                existing.get("baseUrl") or meta.get("baseUrl") or "").strip().rstrip("/")
            new_base = base_url.rstrip("/")
            if (str(existing.get("apiKey") or "").strip() and old_base
                    and new_base != old_base
                    and not body.get("confirmBaseUrlChange")):
                old_host = (urlparse(old_base).hostname or old_base)
                new_host = (urlparse(new_base).hostname or new_base)
                raise ProviderConfirmationRequired(
                    "changing the base URL while an API key is stored sends that key "
                    "to a new host (%s -> %s); resend with confirmBaseUrlChange=true" % (
                        old_host, new_host))
            merged["baseUrl"] = new_base
    if "model" in body:
        model = provider_text(body.get("model"), 200, "model")
        if model:
            merged["model"] = model
    if "pricing" in body and normalize_pricing is not None:
        pricing = normalize_pricing(body.get("pricing"))
        if pricing:
            merged["pricing"] = pricing
            merged.pop("pricingDisabled", None)
        else:
            merged.pop("pricing", None)
    if body.get("clearPricing"):
        merged.pop("pricing", None)
        merged["pricingDisabled"] = True
    return merged


def test_provider_draft(provider_id, body, meta, existing, overrides,
                        provider_settings, provider_chat, first_env,
                        normalize_pricing=None, timeout=120):
    """Test unsaved draft settings via the existing provider client."""
    merged = merge_provider_body(
        existing, meta, body, first_env, normalize_pricing=normalize_pricing)
    candidate = dict(overrides)
    candidate[provider_id] = merged
    settings = provider_settings(provider_id, overrides=candidate)
    if not settings:
        raise ProviderCallError("unknown provider")
    if not settings.get("configured"):
        raise ProviderNotConfigured(
            "missing API key for %s; enter a key or use the detected environment" %
            settings["name"])
    prompt = str((body or {}).get("prompt") or "").strip() or "Reply with exactly: OK"
    started = time.time()
    result = provider_chat(
        provider_id, prompt, "", max_tokens=32, settings=settings)
    duration_ms = int(round((time.time() - started) * 1000))
    return {
        "ok": True,
        "provider": provider_id,
        "model": result.get("model", ""),
        "text": str(result.get("text", ""))[:200],
        "tokensIn": int(result.get("tokensIn") or 0),
        "tokensOut": int(result.get("tokensOut") or 0),
        "durationMs": duration_ms,
        "draft": True,
        "saved": False,
    }
