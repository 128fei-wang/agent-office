#!/usr/bin/env python3
"""Project-level configuration and shared worktree file copying.

This module intentionally uses only the Python 3.9 standard library. It reads
the safe, flat subset of YAML used by ``orca.yaml`` without constructing
arbitrary Python objects or invoking a YAML library.
"""
from __future__ import annotations

import errno
import math
import os
import re
import stat
import subprocess
from pathlib import Path


PROJECT_CONFIG_FILENAME = "orca.yaml"
WORKTREE_INCLUDE_FILENAME = ".worktreeinclude"

MAX_PROJECT_CONFIG_BYTES = 256 * 1024
MAX_WORKTREE_INCLUDE_BYTES = 256 * 1024
MAX_WORKTREE_INCLUDE_PATTERNS = 200
MAX_WORKTREE_INCLUDE_PATTERN_LENGTH = 500
MAX_WORKTREE_SEARCH_ENTRIES = 50000
MAX_WORKTREE_CANDIDATE_FILES = 10000
MAX_WORKTREE_COPY_FILES = 2000
MAX_WORKTREE_COPY_FILE_BYTES = 5 * 1024 * 1024
MAX_WORKTREE_COPY_TOTAL_BYTES = 50 * 1024 * 1024
WORKTREE_INCLUDE_SUMMARY_LIMIT = 100

SETUP_MODES = ("run", "inherit", "skip")
SAVE_POLICIES = ("manual", "on_accept", "never")
KNOWN_PROJECT_CONFIG_KEYS = (
    "setup",
    "setupCommand",
    "setupMode",
    "baseBranch",
    "runCommand",
    "savePolicy",
    "testCommand",
    "readinessCommand",
    "readinessTimeout",
    "allowedPaths",
    "worktreeInclude",
    "concurrency",
)
_KNOWN_PROJECT_CONFIG_KEY_SET = set(KNOWN_PROJECT_CONFIG_KEYS)
_KEY_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]*$")
_BRANCH_RE = re.compile(r"^[A-Za-z0-9._/-]+$")
_INT_RE = re.compile(r"^[+-]?[0-9]+$")
_FLOAT_RE = re.compile(
    r"^[+-]?(?:(?:[0-9]+\.[0-9]*)|(?:\.[0-9]+)|(?:[0-9]+[eE][+-]?[0-9]+))$")
_WINDOWS_ABS_RE = re.compile(r"^[A-Za-z]:/")


class ProjectConfigError(RuntimeError):
    """A bounded, user-readable project configuration failure."""

    def __init__(self, message, code="project_config_error"):
        self.message = str(message or "project configuration error")
        self.code = str(code or "project_config_error")
        super().__init__(self.message)


class _BlockScalar(str):
    """Marks a literal block scalar so setup commands can fail fast."""


def _error(code, message):
    return {"code": str(code), "message": str(message)}


def _strip_inline_comment(text):
    """Remove a YAML comment that begins at line start or after whitespace."""
    for index, char in enumerate(text):
        if char == "#" and (index == 0 or text[index - 1].isspace()):
            return text[:index].rstrip()
    return text.rstrip()


def _decode_quoted_scalar(raw, line_no):
    quote = raw[0]
    out = []
    index = 1
    closed = False
    if quote == "'":
        while index < len(raw):
            char = raw[index]
            if char == "'":
                if index + 1 < len(raw) and raw[index + 1] == "'":
                    out.append("'")
                    index += 2
                    continue
                closed = True
                index += 1
                break
            out.append(char)
            index += 1
    else:
        escapes = {
            "\\": "\\",
            '"': '"',
            "/": "/",
            "b": "\b",
            "f": "\f",
            "n": "\n",
            "r": "\r",
            "t": "\t",
        }
        while index < len(raw):
            char = raw[index]
            if char == '"':
                closed = True
                index += 1
                break
            if char == "\\":
                if index + 1 >= len(raw):
                    raise ProjectConfigError(
                        "unterminated escape in quoted string at line %s" %
                        line_no, "yaml_syntax")
                escape = raw[index + 1]
                if escape in escapes:
                    out.append(escapes[escape])
                    index += 2
                    continue
                if escape in ("x", "u", "U"):
                    width = {"x": 2, "u": 4, "U": 8}[escape]
                    digits = raw[index + 2:index + 2 + width]
                    if len(digits) != width or not re.fullmatch(
                            r"[0-9A-Fa-f]+", digits):
                        raise ProjectConfigError(
                            "invalid Unicode escape at line %s" % line_no,
                            "yaml_syntax")
                    codepoint = int(digits, 16)
                    if codepoint > 0x10FFFF or 0xD800 <= codepoint <= 0xDFFF:
                        raise ProjectConfigError(
                            "invalid Unicode code point at line %s" % line_no,
                            "yaml_syntax")
                    out.append(chr(codepoint))
                    index += 2 + width
                    continue
                raise ProjectConfigError(
                    "unsupported string escape at line %s" % line_no,
                    "yaml_syntax")
            if char in ("\r", "\n"):
                raise ProjectConfigError(
                    "multiline quoted strings are not supported at line %s" %
                    line_no, "yaml_syntax")
            out.append(char)
            index += 1
    if not closed:
        raise ProjectConfigError(
            "unterminated quoted string at line %s" % line_no, "yaml_syntax")
    remainder = raw[index:].strip()
    if remainder and not remainder.startswith("#"):
        raise ProjectConfigError(
            "unexpected content after quoted string at line %s" % line_no,
            "yaml_syntax")
    return "".join(out)


def _parse_bare_scalar(raw, line_no):
    if "\x00" in raw:
        raise ProjectConfigError(
            "NUL byte is not allowed in configuration at line %s" % line_no,
            "yaml_syntax")
    value = _strip_inline_comment(raw).strip()
    if not value:
        return ""
    if value[0] in ("!", "&", "*"):
        raise ProjectConfigError(
            "YAML tags, anchors and aliases are not supported at line %s" %
            line_no, "yaml_unsupported")
    if value[0] in ("{", "}"):
        raise ProjectConfigError(
            "flow mappings are not supported at line %s" % line_no,
            "yaml_unsupported")
    if value[0] == ">":
        raise ProjectConfigError(
            "folded block scalars are not supported at line %s" % line_no,
            "yaml_unsupported")
    if value[0] in ("|", "["):
        raise ProjectConfigError(
            "nested or inline block syntax is not supported at line %s" %
            line_no, "yaml_unsupported")
    lowered = value.lower()
    if lowered == "true":
        return True
    if lowered == "false":
        return False
    if _INT_RE.fullmatch(value):
        try:
            return int(value, 10)
        except ValueError:
            pass
    if _FLOAT_RE.fullmatch(value):
        try:
            return float(value)
        except ValueError:
            pass
    return value


def _parse_inline_list(raw, line_no):
    if not raw.startswith("["):
        raise ProjectConfigError(
            "expected an inline list at line %s" % line_no, "yaml_syntax")
    items = []
    start = 1
    index = 1
    quote = None
    escaped = False
    last_was_comma = False
    while index < len(raw):
        char = raw[index]
        if quote:
            if quote == '"' and escaped:
                escaped = False
                index += 1
                continue
            if quote == '"' and char == "\\":
                escaped = True
                index += 1
                continue
            if quote == "'" and char == "'" and index + 1 < len(raw) \
                    and raw[index + 1] == "'":
                index += 2
                continue
            if char == quote:
                quote = None
            index += 1
            continue
        if char in ("'", '"'):
            last_was_comma = False
            quote = char
            index += 1
            continue
        if char in ("[", "]"):
            if char == "[":
                raise ProjectConfigError(
                    "nested lists are not supported at line %s" % line_no,
                    "yaml_unsupported")
            remainder = raw[index + 1:].strip()
            if remainder and not remainder.startswith("#"):
                raise ProjectConfigError(
                    "unexpected content after inline list at line %s" %
                    line_no, "yaml_syntax")
            chunk = raw[start:index].strip()
            if last_was_comma:
                raise ProjectConfigError(
                    "empty inline list item at line %s" % line_no,
                    "yaml_syntax")
            if chunk:
                items.append(_parse_scalar_text(chunk, line_no, True))
            elif items:
                raise ProjectConfigError(
                    "empty inline list item at line %s" % line_no,
                    "yaml_syntax")
            return items
        if char == "{":
            raise ProjectConfigError(
                "flow mappings are not supported at line %s" % line_no,
                "yaml_unsupported")
        if char == ",":
            chunk = raw[start:index].strip()
            if not chunk:
                raise ProjectConfigError(
                    "empty inline list item at line %s" % line_no,
                    "yaml_syntax")
            items.append(_parse_scalar_text(chunk, line_no, True))
            start = index + 1
            last_was_comma = True
            index += 1
            continue
        if not char.isspace():
            last_was_comma = False
        index += 1
    if quote:
        raise ProjectConfigError(
            "unterminated quoted string in inline list at line %s" % line_no,
            "yaml_syntax")
    raise ProjectConfigError(
        "unterminated inline list at line %s" % line_no, "yaml_syntax")


def _parse_scalar_text(raw, line_no, allow_inline_list=False):
    value = raw.strip()
    if not value:
        return ""
    if "\x00" in value:
        raise ProjectConfigError(
            "NUL byte is not allowed in configuration at line %s" % line_no,
            "yaml_syntax")
    if value[0] in ("'", '"'):
        return _decode_quoted_scalar(value, line_no)
    if value.startswith("["):
        if not allow_inline_list:
            raise ProjectConfigError(
                "nested lists are not supported at line %s" % line_no,
                "yaml_unsupported")
        return _parse_inline_list(value, line_no)
    if value[0] in ("{", "}"):
        raise ProjectConfigError(
            "flow mappings are not supported at line %s" % line_no,
            "yaml_unsupported")
    return _parse_bare_scalar(value, line_no)


def _indent_of(line):
    if line.startswith("\t"):
        raise ProjectConfigError(
            "tab indentation is not supported", "yaml_unsupported")
    return len(line) - len(line.lstrip(" "))


def _looks_like_nested_mapping_item(text):
    if not text or text[0] in ("'", '"'):
        return False
    return bool(re.match(r"^[A-Za-z][A-Za-z0-9_-]*:\s", text))


def _parse_block_list(lines, start_index, parent_indent):
    items = []
    index = start_index
    list_indent = None
    while index < len(lines):
        raw = lines[index]
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            lookahead = index + 1
            while lookahead < len(lines):
                candidate = lines[lookahead]
                candidate_stripped = candidate.strip()
                if candidate_stripped and not candidate_stripped.startswith("#"):
                    break
                lookahead += 1
            if lookahead >= len(lines):
                break
            next_line = lines[lookahead]
            next_indent = _indent_of(next_line)
            next_content = next_line[next_indent:]
            if (next_indent > parent_indent and
                    (next_content == "-" or
                     next_content.startswith("- "))):
                index = lookahead
                continue
            break
        indent = _indent_of(raw)
        if indent <= parent_indent:
            break
        content = raw[indent:]
        if not (content == "-" or content.startswith("- ")):
            raise ProjectConfigError(
                "nested mappings are not supported at line %s" %
                (index + 1), "yaml_unsupported")
        if list_indent is None:
            list_indent = indent
        elif indent != list_indent:
            raise ProjectConfigError(
                "inconsistent list indentation at line %s" % (index + 1),
                "yaml_unsupported")
        item_text = content[1:].strip()
        if not item_text:
            raise ProjectConfigError(
                "empty list item at line %s" % (index + 1), "yaml_syntax")
        if _looks_like_nested_mapping_item(item_text):
            raise ProjectConfigError(
                "nested mappings in lists are not supported at line %s" %
                (index + 1), "yaml_unsupported")
        items.append(_parse_scalar_text(item_text, index + 1, False))
        index += 1
    return items, index


def _parse_block_scalar(lines, start_index, indicator, parent_indent):
    raw_lines = []
    index = start_index
    content_indent = None
    while index < len(lines):
        line = lines[index]
        if line.startswith("\t"):
            raise ProjectConfigError(
                "tab indentation is not supported at line %s" % (index + 1),
                "yaml_unsupported")
        if not line.strip():
            if content_indent is None:
                raw_lines.append("")
            else:
                raw_lines.append(
                    line[content_indent:]
                    if len(line) >= content_indent else "")
            index += 1
            continue
        indent = len(line) - len(line.lstrip(" "))
        if indent <= parent_indent:
            break
        if content_indent is None:
            content_indent = indent
        if indent < content_indent:
            raise ProjectConfigError(
                "inconsistent block indentation at line %s" % (index + 1),
                "yaml_unsupported")
        raw_lines.append(line[content_indent:])
        index += 1
    text = "\n".join(raw_lines)
    if indicator == "|-":
        text = text.rstrip("\n")
    elif indicator == "|+":
        if raw_lines:
            text += "\n"
    else:
        text = text.rstrip("\n")
        if text:
            text += "\n"
    return _BlockScalar(text), index


def _lookahead_block_kind(lines, start_index, parent_indent):
    index = start_index
    while index < len(lines):
        line = lines[index]
        stripped = line.strip()
        if stripped and not stripped.startswith("#"):
            break
        index += 1
    if index >= len(lines):
        return "empty", index
    line = lines[index]
    if line.startswith("\t"):
        raise ProjectConfigError(
            "tab indentation is not supported at line %s" % (index + 1),
            "yaml_unsupported")
    indent = len(line) - len(line.lstrip(" "))
    if indent <= parent_indent:
        return "empty", start_index
    content = line[indent:]
    if content == "-" or content.startswith("- "):
        return "list", index
    raise ProjectConfigError(
        "nested mappings are not supported at line %s" % (index + 1),
        "yaml_unsupported")


def _parse_yaml_subset(text):
    if text.startswith("\ufeff"):
        text = text[1:]
    if "\x00" in text:
        raise ProjectConfigError(
            "NUL byte is not allowed in configuration", "yaml_syntax")
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    values = {}
    index = 0
    while index < len(lines):
        raw = lines[index]
        line_no = index + 1
        if not raw.strip() or raw.lstrip().startswith("#"):
            index += 1
            continue
        if raw.startswith("\t"):
            raise ProjectConfigError(
                "tab indentation is not supported at line %s" % line_no,
                "yaml_unsupported")
        indent = len(raw) - len(raw.lstrip(" "))
        if indent:
            raise ProjectConfigError(
                "nested mappings are not supported at line %s" % line_no,
                "yaml_unsupported")
        stripped = raw.strip()
        if stripped in ("---", "...") or stripped.startswith("--- ") or \
                stripped.startswith("... "):
            raise ProjectConfigError(
                "multi-document YAML is not supported at line %s" % line_no,
                "yaml_unsupported")
        if stripped.startswith("%"):
            raise ProjectConfigError(
                "YAML directives are not supported at line %s" % line_no,
                "yaml_unsupported")
        if ":" not in raw:
            raise ProjectConfigError(
                "expected 'key: value' at line %s" % line_no, "yaml_syntax")
        key, remainder = raw.split(":", 1)
        if not _KEY_RE.fullmatch(key):
            raise ProjectConfigError(
                "invalid top-level key at line %s" % line_no, "yaml_syntax")
        if key in values:
            raise ProjectConfigError(
                "duplicate key '%s' at line %s" % (key, line_no),
                "duplicate_key")
        remainder = remainder.strip()
        if not remainder or remainder.startswith("#"):
            kind, next_index = _lookahead_block_kind(
                lines, index + 1, parent_indent=0)
            if kind == "list":
                value, index = _parse_block_list(
                    lines, next_index, parent_indent=0)
            else:
                value = None
                index += 1
        elif remainder.startswith("|"):
            indicator = _strip_inline_comment(remainder).strip()
            if indicator not in ("|", "|-", "|+"):
                raise ProjectConfigError(
                    "unsupported block scalar style at line %s" % line_no,
                    "yaml_unsupported")
            value, index = _parse_block_scalar(
                lines, index + 1, indicator, parent_indent=0)
        else:
            value = _parse_scalar_text(remainder, line_no, True)
            index += 1
        values[key] = value
    return values


def _valid_branch_name(branch):
    return bool(
        branch and _BRANCH_RE.fullmatch(branch) and
        not branch.startswith(("-", "/", ".")) and
        not branch.endswith(("/", ".", ".lock")) and
        ".." not in branch and "//" not in branch and
        "@{" not in branch and branch not in ("HEAD", "@") and
        all(part not in ("", ".", "..") for part in branch.split("/")))


def _fail_fast_script(script):
    value = str(script or "").strip()
    if not value:
        return ""
    first = next(
        (line.strip() for line in value.splitlines() if line.strip()), "")
    if first == "set -e" or re.fullmatch(r"set\s+-[A-Za-z]*e[A-Za-z]*", first):
        return value
    return "set -e\n" + value


def _normalize_setup_command(value, errors):
    if value is None:
        return ""
    if isinstance(value, str):
        text = value.strip()
        if isinstance(value, _BlockScalar) or "\n" in text:
            return _fail_fast_script(text)
        return text
    if isinstance(value, list):
        if any(not isinstance(item, str) for item in value):
            errors.append(_error(
                "bad_config_type",
                "setup must be a string or a list of strings"))
            return ""
        parts = [item.strip() for item in value if item.strip()]
        if not parts:
            return ""
        if len(parts) == 1:
            return _fail_fast_script(parts[0]) if "\n" in parts[0] else parts[0]
        return _fail_fast_script("\n".join(parts))
    errors.append(_error(
        "bad_config_type", "setup must be a string or a list of strings"))
    return ""


def _normalize_string_list(value, field, errors, item_limit=500,
                          max_items=200):
    if value is None:
        return []
    if not isinstance(value, list):
        errors.append(_error(
            "bad_config_type", "%s must be a list of strings" % field))
        return []
    cleaned = []
    for item in value:
        if not isinstance(item, str):
            errors.append(_error(
                "bad_config_type", "%s must be a list of strings" % field))
            return []
        item = item.strip()
        if not item:
            continue
        if "\x00" in item:
            errors.append(_error(
                "bad_config_value", "%s cannot contain NUL bytes" % field))
            return []
        if len(item) > item_limit:
            errors.append(_error(
                "config_value_too_long",
                "%s entries must be at most %s characters" %
                (field, item_limit)))
            return []
        cleaned.append(item)
    if len(cleaned) > max_items:
        errors.append(_error(
            "too_many_config_items",
            "%s supports at most %s entries" % (field, max_items)))
        return []
    return cleaned


def _normalize_project_config(raw):
    raw = raw if isinstance(raw, dict) else {}
    errors = []
    unknown = []
    config = {}
    for key in raw:
        if key not in _KNOWN_PROJECT_CONFIG_KEY_SET:
            unknown.append(key)

    if "setup" in raw and "setupCommand" in raw:
        errors.append(_error(
            "duplicate_key", "setup and setupCommand cannot both be set"))
    else:
        setup_key = (
            "setupCommand" if "setupCommand" in raw else
            ("setup" if "setup" in raw else ""))
        if setup_key:
            command = _normalize_setup_command(raw.get(setup_key), errors)
            if len(command) > 4000:
                errors.append(_error(
                    "config_value_too_long",
                    "setupCommand must be at most 4000 characters"))
            config["setupCommand"] = command

    if "setupMode" in raw:
        value = raw.get("setupMode")
        if not isinstance(value, str):
            errors.append(_error(
                "bad_config_type", "setupMode must be a string"))
        else:
            mode = value.strip().lower()
            if mode not in SETUP_MODES:
                errors.append(_error(
                    "bad_setup_mode",
                    "setupMode must be one of: " + ", ".join(SETUP_MODES)))
            else:
                config["setupMode"] = mode

    if "baseBranch" in raw:
        value = raw.get("baseBranch")
        if not isinstance(value, str):
            errors.append(_error(
                "bad_config_type", "baseBranch must be a string"))
        else:
            branch = value.strip()
            if branch and (len(branch) > 200 or
                           not _valid_branch_name(branch)):
                errors.append(_error(
                    "bad_base_branch",
                    "baseBranch is not a valid Git branch name"))
            else:
                config["baseBranch"] = branch

    for field, limit in (
            ("runCommand", 4000), ("testCommand", 600),
            ("readinessCommand", 4000)):
        if field not in raw:
            continue
        value = raw.get(field)
        if not isinstance(value, str):
            errors.append(_error(
                "bad_config_type", "%s must be a string" % field))
            continue
        text = value.strip()
        if "\x00" in text:
            errors.append(_error(
                "bad_config_value", "%s cannot contain NUL bytes" % field))
            continue
        if len(text) > limit:
            errors.append(_error(
                "config_value_too_long",
                "%s must be at most %s characters" % (field, limit)))
            continue
        config[field] = text

    if "savePolicy" in raw:
        value = raw.get("savePolicy")
        if not isinstance(value, str):
            errors.append(_error(
                "bad_config_type", "savePolicy must be a string"))
        else:
            policy = value.strip().lower()
            if policy not in SAVE_POLICIES:
                errors.append(_error(
                    "bad_save_policy",
                    "savePolicy must be one of: " + ", ".join(SAVE_POLICIES)))
            else:
                config["savePolicy"] = policy

    if "readinessTimeout" in raw:
        value = raw.get("readinessTimeout")
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            errors.append(_error(
                "bad_config_type", "readinessTimeout must be a number"))
        elif not math.isfinite(float(value)) or float(value) < 0.1 or \
                float(value) > 600:
            errors.append(_error(
                "bad_readiness_timeout",
                "readinessTimeout must be between 0.1 and 600 seconds"))
        else:
            config["readinessTimeout"] = round(float(value), 3)

    if "allowedPaths" in raw:
        error_count = len(errors)
        paths = _normalize_string_list(
            raw.get("allowedPaths"), "allowedPaths", errors,
            item_limit=500, max_items=200)
        if len(errors) == error_count:
            config["allowedPaths"] = paths

    if "worktreeInclude" in raw:
        error_count = len(errors)
        patterns = _normalize_string_list(
            raw.get("worktreeInclude"), "worktreeInclude", errors,
            item_limit=MAX_WORKTREE_INCLUDE_PATTERN_LENGTH,
            max_items=MAX_WORKTREE_INCLUDE_PATTERNS)
        if len(errors) == error_count:
            config["worktreeInclude"] = patterns

    if "concurrency" in raw:
        value = raw.get("concurrency")
        if isinstance(value, bool) or not isinstance(value, int):
            errors.append(_error(
                "bad_config_type", "concurrency must be an integer"))
        elif value < 1 or value > 4:
            errors.append(_error(
                "bad_concurrency", "concurrency must be between 1 and 4"))
        else:
            config["concurrency"] = value

    return ({} if errors else config), unknown, errors


def load_project_config(root):
    """Load and validate ``<root>/orca.yaml`` without executing anything.

    The result always has ``config``, ``errors`` and ``unknownKeys`` keys.
    Any error makes ``config`` empty so callers never apply a partially
    validated configuration.
    """
    result = {
        "config": {},
        "errors": [],
        "unknownKeys": [],
    }
    path = Path(root) / PROJECT_CONFIG_FILENAME
    if not os.path.lexists(path):
        return result
    try:
        if path.is_symlink():
            raise ProjectConfigError(
                "orca.yaml must be a regular file, not a symlink",
                "config_not_regular_file")
        file_stat = path.stat()
        if not stat.S_ISREG(file_stat.st_mode):
            raise ProjectConfigError(
                "orca.yaml must be a regular file", "config_not_regular_file")
        if file_stat.st_size > MAX_PROJECT_CONFIG_BYTES:
            raise ProjectConfigError(
                "orca.yaml exceeds the %s byte limit" %
                MAX_PROJECT_CONFIG_BYTES, "config_too_large")
        with path.open("rb") as handle:
            raw = handle.read(MAX_PROJECT_CONFIG_BYTES + 1)
        if len(raw) > MAX_PROJECT_CONFIG_BYTES:
            raise ProjectConfigError(
                "orca.yaml exceeds the %s byte limit" %
                MAX_PROJECT_CONFIG_BYTES, "config_too_large")
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            raise ProjectConfigError(
                "orca.yaml must be valid UTF-8", "config_invalid_utf8")
        parsed = _parse_yaml_subset(text)
    except ProjectConfigError as exc:
        result["errors"].append(_error(exc.code, exc.message))
        return result
    except OSError:
        result["errors"].append(_error(
            "config_unreadable", "could not read orca.yaml"))
        return result
    config, unknown, validation_errors = _normalize_project_config(parsed)
    result["unknownKeys"] = unknown
    if validation_errors:
        result["errors"] = validation_errors
        return result
    result["config"] = config
    return result


def _normalize_include_pattern(pattern):
    value = re.sub(r"\\#", "#", str(pattern).strip())
    value = value.replace("\\", "/")
    while value.startswith("./"):
        value = value[2:]
    while "//" in value:
        value = value.replace("//", "/")
    return value


def _parse_include_line(raw_line):
    value = raw_line.strip()
    if not value or value.startswith("#"):
        return ""
    out = []
    index = 0
    while index < len(value):
        char = value[index]
        if char == "\\" and index + 1 < len(value) and \
                value[index + 1] == "#":
            out.append("#")
            index += 2
            continue
        if char == "#" and index > 0 and value[index - 1].isspace():
            break
        out.append(char)
        index += 1
    return "".join(out).strip()


def parse_worktree_include(root, extra_patterns=None):
    """Read ``.worktreeinclude`` and merge optional extra patterns.

    Blank lines and comment lines are ignored. Patterns are trimmed,
    backslashes are normalized to ``/``, and duplicates are removed in first
    seen order.
    """
    patterns = []
    seen = set()

    def add_pattern(raw):
        normalized = _normalize_include_pattern(raw)
        if not normalized:
            return
        if len(normalized) > MAX_WORKTREE_INCLUDE_PATTERN_LENGTH:
            raise ProjectConfigError(
                "worktree include pattern exceeds %s characters" %
                MAX_WORKTREE_INCLUDE_PATTERN_LENGTH,
                "worktree_include_pattern_too_long")
        if normalized not in seen:
            seen.add(normalized)
            patterns.append(normalized)
            if len(patterns) > MAX_WORKTREE_INCLUDE_PATTERNS:
                raise ProjectConfigError(
                    "too many worktree include patterns (limit %s)" %
                    MAX_WORKTREE_INCLUDE_PATTERNS,
                    "too_many_worktree_include_patterns")

    include_path = Path(root) / WORKTREE_INCLUDE_FILENAME
    if os.path.lexists(include_path):
        try:
            if include_path.is_symlink():
                raise ProjectConfigError(
                    ".worktreeinclude must be a regular file, not a symlink",
                    "worktree_include_not_regular_file")
            file_stat = include_path.stat()
            if not stat.S_ISREG(file_stat.st_mode):
                raise ProjectConfigError(
                    ".worktreeinclude must be a regular file",
                    "worktree_include_not_regular_file")
            if file_stat.st_size > MAX_WORKTREE_INCLUDE_BYTES:
                raise ProjectConfigError(
                    ".worktreeinclude exceeds the %s byte limit" %
                    MAX_WORKTREE_INCLUDE_BYTES,
                    "worktree_include_too_large")
            with include_path.open("rb") as handle:
                raw = handle.read(MAX_WORKTREE_INCLUDE_BYTES + 1)
            if len(raw) > MAX_WORKTREE_INCLUDE_BYTES:
                raise ProjectConfigError(
                    ".worktreeinclude exceeds the %s byte limit" %
                    MAX_WORKTREE_INCLUDE_BYTES,
                    "worktree_include_too_large")
            try:
                text = raw.decode("utf-8")
            except UnicodeDecodeError:
                raise ProjectConfigError(
                    ".worktreeinclude must be valid UTF-8",
                    "worktree_include_invalid_utf8")
        except ProjectConfigError:
            raise
        except OSError:
            raise ProjectConfigError(
                "could not read .worktreeinclude",
                "worktree_include_unreadable")
        if text.startswith("\ufeff"):
            text = text[1:]
        for line in text.splitlines():
            stripped = _parse_include_line(line)
            if not stripped:
                continue
            add_pattern(stripped)

    if extra_patterns is not None:
        if not isinstance(extra_patterns, (list, tuple)):
            raise ProjectConfigError(
                "worktreeInclude must be a list of strings",
                "bad_worktree_include_pattern")
        for item in extra_patterns:
            if not isinstance(item, str):
                raise ProjectConfigError(
                    "worktreeInclude must be a list of strings",
                    "bad_worktree_include_pattern")
            add_pattern(item)
    return patterns


def config_defaults_for_run(config, body):
    """Return config defaults that are not explicitly supplied by ``body``."""
    config = config if isinstance(config, dict) else {}
    body = body if isinstance(body, dict) else {}
    aliases = {
        "setupCommand": ("setupCommand",),
        "setupMode": ("setupMode", "setup"),
        "baseBranch": ("baseBranch", "base_branch"),
        "runCommand": ("runCommand",),
        "savePolicy": ("savePolicy",),
        "testCommand": ("testCommand",),
        "readinessCommand": ("readinessCommand", "readyCommand"),
        "readinessTimeout": ("readinessTimeout", "readyTimeout"),
        "allowedPaths": ("allowedPaths", "expectedPaths"),
    }
    defaults = {}
    for field, body_keys in aliases.items():
        if field in config and not any(key in body for key in body_keys):
            defaults[field] = config[field]
    return defaults


def _validate_include_pattern(pattern):
    if not pattern:
        return None, "empty_pattern"
    if "\x00" in pattern:
        return None, "null_byte"
    if pattern.startswith("/") or _WINDOWS_ABS_RE.match(pattern) or \
            pattern.startswith("//"):
        return None, "absolute_path"
    if pattern.startswith("!"):
        return None, "unsupported_pattern"
    dir_only = pattern.endswith("/")
    parts = [part for part in pattern.strip("/").split("/") if part]
    if not parts:
        return None, "empty_pattern"
    if any(part == ".." for part in parts):
        return None, "path_traversal"
    if any(part.casefold() == ".git" for part in parts):
        return None, "git_metadata"
    normalized = "/".join(parts)
    return {"pattern": normalized, "dirOnly": dir_only, "parts": parts}, ""


def _glob_regex(pattern):
    out = ["^"]
    index = 0
    while index < len(pattern):
        char = pattern[index]
        if char == "*":
            if index + 1 < len(pattern) and pattern[index + 1] == "*":
                end = index + 2
                while end < len(pattern) and pattern[end] == "*":
                    end += 1
                if end < len(pattern) and pattern[end] == "/":
                    out.append("(?:.*/)?")
                    index = end + 1
                else:
                    out.append(".*")
                    index = end
            else:
                out.append("[^/]*")
                index += 1
        elif char == "?":
            out.append("[^/]")
            index += 1
        else:
            out.append(re.escape(char))
            index += 1
    out.append("$")
    return re.compile("".join(out))


def _path_is_within(child, parent):
    try:
        child.relative_to(parent)
        return True
    except ValueError:
        return False


def _join_rel(parent, name):
    return name if not parent else parent + "/" + name


def _is_excluded_target(rel, target_rel):
    return bool(target_rel and (
        rel == target_rel or rel.startswith(target_rel + "/")))


def _add_skipped(skipped, seen, path, reason):
    key = (path, reason)
    if key in seen:
        return
    seen.add(key)
    skipped.append({"path": path, "reason": reason})


def _collect_directory_files(root, rel_dir, skipped, seen_skipped, budget,
                             target_rel):
    candidates = []
    stack = [rel_dir]
    while stack:
        current = stack.pop()
        absolute = root / current if current else root
        try:
            with os.scandir(absolute) as iterator:
                entries = sorted(iterator, key=lambda entry: entry.name,
                                 reverse=True)
        except OSError:
            _add_skipped(skipped, seen_skipped, current or ".", "unreadable")
            continue
        for entry in entries:
            if entry.name.casefold() == ".git":
                continue
            rel = _join_rel(current, entry.name)
            if _is_excluded_target(rel, target_rel):
                continue
            budget["entries"] += 1
            if budget["entries"] > MAX_WORKTREE_SEARCH_ENTRIES:
                _add_skipped(
                    skipped, seen_skipped, rel, "search_limit")
                return sorted(candidates)
            try:
                is_link = entry.is_symlink()
            except OSError:
                _add_skipped(skipped, seen_skipped, rel, "unreadable")
                continue
            if is_link:
                _add_skipped(skipped, seen_skipped, rel, "symlink")
                continue
            try:
                is_dir = entry.is_dir(follow_symlinks=False)
                is_file = entry.is_file(follow_symlinks=False)
            except OSError:
                _add_skipped(skipped, seen_skipped, rel, "unreadable")
                continue
            if is_dir:
                stack.append(rel)
            elif is_file:
                if len(candidates) < MAX_WORKTREE_CANDIDATE_FILES:
                    candidates.append(rel)
                else:
                    _add_skipped(
                        skipped, seen_skipped, rel, "too_many")
            else:
                _add_skipped(
                    skipped, seen_skipped, rel, "not_regular_file")
    candidates.sort()
    return candidates


def _check_prefix_path(root, parts, pattern_path, skipped, seen_skipped):
    current = root
    rel_parts = []
    for part in parts:
        current = current / part
        rel_parts.append(part)
        rel = "/".join(rel_parts)
        try:
            file_stat = os.lstat(current)
        except FileNotFoundError:
            _add_skipped(skipped, seen_skipped, pattern_path, "not_found")
            return None
        except OSError:
            _add_skipped(skipped, seen_skipped, pattern_path, "unreadable")
            return None
        if stat.S_ISLNK(file_stat.st_mode):
            _add_skipped(skipped, seen_skipped, rel, "symlink")
            return None
        if not stat.S_ISDIR(file_stat.st_mode):
            _add_skipped(skipped, seen_skipped, pattern_path, "not_found")
            return None
    return current


def _expand_pattern(root, pattern_info, skipped, seen_skipped, budget,
                    target_rel):
    pattern = pattern_info["pattern"]
    dir_only = pattern_info["dirOnly"]
    parts = pattern_info["parts"]
    candidates = []
    has_glob = any("*" in part or "?" in part for part in parts)
    pattern_path = pattern.rstrip("/") or "."
    if not has_glob:
        current = root
        rel_parts = []
        for index, part in enumerate(parts):
            current = current / part
            rel_parts.append(part)
            rel = "/".join(rel_parts)
            try:
                file_stat = os.lstat(current)
            except FileNotFoundError:
                _add_skipped(
                    skipped, seen_skipped, pattern_path, "not_found")
                return []
            except OSError:
                _add_skipped(
                    skipped, seen_skipped, pattern_path, "unreadable")
                return []
            if stat.S_ISLNK(file_stat.st_mode):
                _add_skipped(skipped, seen_skipped, rel, "symlink")
                return []
            if index < len(parts) - 1 and \
                    not stat.S_ISDIR(file_stat.st_mode):
                _add_skipped(
                    skipped, seen_skipped, pattern_path, "not_found")
                return []
            if index == len(parts) - 1:
                if stat.S_ISDIR(file_stat.st_mode):
                    return _collect_directory_files(
                        root, rel, skipped, seen_skipped, budget, target_rel)
                if dir_only:
                    _add_skipped(
                        skipped, seen_skipped, rel, "not_directory")
                    return []
                if stat.S_ISREG(file_stat.st_mode):
                    return [rel]
                _add_skipped(
                    skipped, seen_skipped, rel, "not_regular_file")
                return []
        return candidates

    prefix_parts = []
    for part in parts:
        if "*" in part or "?" in part:
            break
        prefix_parts.append(part)
    prefix_rel = "/".join(prefix_parts)
    if prefix_parts:
        prefix_path = _check_prefix_path(
            root, prefix_parts, pattern_path, skipped, seen_skipped)
        if prefix_path is None:
            return []
    else:
        prefix_path = root
    regex = _glob_regex(pattern)
    has_double_star = "**" in pattern
    max_depth = None if has_double_star else len(parts)
    stack = [(prefix_rel, len(prefix_parts))]
    while stack:
        current_rel, depth = stack.pop()
        absolute = root / current_rel if current_rel else root
        try:
            with os.scandir(absolute) as iterator:
                entries = sorted(iterator, key=lambda entry: entry.name,
                                 reverse=True)
        except OSError:
            _add_skipped(
                skipped, seen_skipped, current_rel or ".", "unreadable")
            continue
        for entry in entries:
            if entry.name.casefold() == ".git":
                continue
            rel = _join_rel(current_rel, entry.name)
            if _is_excluded_target(rel, target_rel):
                continue
            budget["entries"] += 1
            if budget["entries"] > MAX_WORKTREE_SEARCH_ENTRIES:
                _add_skipped(
                    skipped, seen_skipped, rel, "search_limit")
                return sorted(set(candidates))
            entry_depth = depth + 1
            try:
                is_link = entry.is_symlink()
            except OSError:
                _add_skipped(skipped, seen_skipped, rel, "unreadable")
                continue
            matched = bool(regex.fullmatch(rel))
            if is_link:
                if matched:
                    _add_skipped(skipped, seen_skipped, rel, "symlink")
                continue
            try:
                is_dir = entry.is_dir(follow_symlinks=False)
                is_file = entry.is_file(follow_symlinks=False)
            except OSError:
                _add_skipped(skipped, seen_skipped, rel, "unreadable")
                continue
            if is_dir:
                if matched:
                    candidates.extend(_collect_directory_files(
                        root, rel, skipped, seen_skipped, budget, target_rel))
                    continue
                if max_depth is None or entry_depth < max_depth:
                    stack.append((rel, entry_depth))
            elif is_file and matched:
                if len(candidates) < MAX_WORKTREE_CANDIDATE_FILES:
                    candidates.append(rel)
                else:
                    _add_skipped(
                        skipped, seen_skipped, rel, "too_many")
            elif matched:
                _add_skipped(
                    skipped, seen_skipped, rel, "not_regular_file")
    return sorted(set(candidates))


def _git_ignored_paths(root, rels):
    if not rels:
        return set(), False
    try:
        toplevel = subprocess.run(
            ["git", "-C", str(root), "rev-parse", "--show-toplevel"],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return set(), True
    if toplevel.returncode != 0 or not toplevel.stdout.strip():
        return set(), True
    try:
        top_path = Path(os.fsdecode(toplevel.stdout.strip())).resolve(
            strict=True)
    except OSError:
        return set(), True
    if top_path != Path(os.path.realpath(str(root))):
        return set(), True
    ignored = set()
    for offset in range(0, len(rels), 1024):
        chunk = rels[offset:offset + 1024]
        payload = b"\x00".join(os.fsencode(rel) for rel in chunk) + b"\x00"
        try:
            result = subprocess.run(
                ["git", "-C", str(root), "check-ignore", "--stdin", "-z",
                 "--"],
                input=payload, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                timeout=30)
        except (OSError, subprocess.TimeoutExpired):
            return set(), True
        if result.returncode not in (0, 1):
            return set(), True
        for raw_path in result.stdout.split(b"\x00"):
            if raw_path:
                ignored.add(os.fsdecode(raw_path))
    return ignored, False


def _ensure_target_parent(target_root, rel):
    parts = rel.split("/")
    if not parts or any(part in ("", ".", "..") for part in parts):
        return None, "unsafe_target"
    target_real = Path(os.path.realpath(str(target_root)))
    current = target_root
    for part in parts[:-1]:
        current = current / part
        try:
            file_stat = os.lstat(current)
        except FileNotFoundError:
            try:
                os.mkdir(current, 0o755)
            except FileExistsError:
                pass
            except OSError:
                return None, "write_failed"
            try:
                file_stat = os.lstat(current)
            except OSError:
                return None, "write_failed"
        except OSError:
            return None, "write_failed"
        if stat.S_ISLNK(file_stat.st_mode) or \
                not stat.S_ISDIR(file_stat.st_mode):
            return None, "unsafe_target"
        try:
            resolved = Path(os.path.realpath(str(current)))
        except OSError:
            return None, "unsafe_target"
        if not _path_is_within(resolved, target_real):
            return None, "unsafe_target"
    destination = current / parts[-1]
    if os.path.lexists(destination):
        return None, "exists"
    try:
        resolved_destination = Path(os.path.realpath(str(destination)))
    except OSError:
        return None, "unsafe_target"
    if not _path_is_within(resolved_destination, target_real):
        return None, "unsafe_target"
    return destination, ""


def _copy_regular_file_no_overwrite(source, destination, max_bytes):
    read_flags = os.O_RDONLY
    if hasattr(os, "O_NOFOLLOW"):
        read_flags |= os.O_NOFOLLOW
    try:
        source_fd = os.open(str(source), read_flags)
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            return "symlink"
        return "read_failed"
    destination_fd = -1
    created = False
    status = "copied"
    try:
        source_stat = os.fstat(source_fd)
        if not stat.S_ISREG(source_stat.st_mode):
            return "not_regular_file"
        if source_stat.st_size > max_bytes:
            return "too_large"
        write_flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
        if hasattr(os, "O_NOFOLLOW"):
            write_flags |= os.O_NOFOLLOW
        try:
            destination_fd = os.open(
                str(destination), write_flags, 0o600)
            created = True
        except FileExistsError:
            return "exists"
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                return "symlink"
            return "write_failed"
        copied = 0
        while True:
            chunk = os.read(
                source_fd, min(1024 * 1024, max_bytes - copied + 1))
            if not chunk:
                break
            copied += len(chunk)
            if copied > max_bytes:
                status = "too_large"
                break
            view = memoryview(chunk)
            while view:
                written = os.write(destination_fd, view)
                if written <= 0:
                    raise OSError("short write")
                view = view[written:]
        if status == "copied":
            os.fsync(destination_fd)
        os.close(destination_fd)
        destination_fd = -1
        if status == "copied":
            os.chmod(
                destination, stat.S_IMODE(source_stat.st_mode) & 0o777)
            os.utime(
                destination,
                ns=(source_stat.st_atime_ns, source_stat.st_mtime_ns))
    except OSError as exc:
        status = "symlink" if exc.errno == errno.ELOOP else "copy_failed"
    finally:
        if destination_fd >= 0:
            try:
                os.close(destination_fd)
            except OSError:
                pass
        try:
            os.close(source_fd)
        except OSError:
            pass
        if created and status != "copied":
            try:
                os.unlink(destination)
            except OSError:
                pass
    return status


def copy_worktree_includes(root, target, patterns=None):
    """Copy explicitly listed, Git-ignored regular files into ``target``.

    Only relative paths are returned. File contents are never read for
    skipped categories and are never included in the result.
    """
    root_path = Path(root).expanduser()
    if not root_path.is_dir():
        raise ProjectConfigError(
            "worktree include source root is not a directory", "bad_root")
    try:
        root_real = root_path.resolve(strict=True)
    except OSError:
        raise ProjectConfigError(
            "could not resolve worktree include source root", "bad_root")
    try:
        target_real = Path(target).expanduser().resolve(strict=False)
    except OSError:
        raise ProjectConfigError(
            "could not resolve worktree include target", "bad_target")
    if target_real == root_real:
        raise ProjectConfigError(
            "worktree include target must differ from the source root",
            "bad_target")
    if os.path.lexists(target_real) and not target_real.is_dir():
        raise ProjectConfigError(
            "worktree include target is not a directory", "bad_target")

    include_patterns = parse_worktree_include(
        root_real, extra_patterns=patterns)
    empty_result = {"copied": [], "skipped": [], "count": 0}
    if not include_patterns:
        return empty_result
    target_rel = None
    if _path_is_within(target_real, root_real):
        relative = target_real.relative_to(root_real).as_posix()
        if relative and relative != ".":
            target_rel = relative

    skipped = []
    seen_skipped = set()
    candidates = []
    seen_candidates = set()
    budget = {"entries": 0}
    for raw_pattern in include_patterns:
        if "\x00" in raw_pattern:
            _add_skipped(skipped, seen_skipped, "<invalid>", "null_byte")
            continue
        if raw_pattern.startswith("/") or \
                _WINDOWS_ABS_RE.match(raw_pattern) or \
                raw_pattern.startswith("//"):
            _add_skipped(skipped, seen_skipped, "<absolute>",
                         "absolute_path")
            continue
        pattern_info, reason = _validate_include_pattern(raw_pattern)
        if not pattern_info:
            display = raw_pattern if not os.path.isabs(raw_pattern) else \
                "<absolute>"
            _add_skipped(skipped, seen_skipped, display, reason)
            continue
        expanded = _expand_pattern(
            root_real, pattern_info, skipped, seen_skipped, budget,
            target_rel)
        for rel in expanded:
            if rel in seen_candidates:
                continue
            if len(candidates) < MAX_WORKTREE_CANDIDATE_FILES:
                seen_candidates.add(rel)
                candidates.append(rel)
            else:
                _add_skipped(skipped, seen_skipped, rel, "too_many")

    if not candidates:
        return {"copied": [], "skipped": skipped, "count": 0}

    ignored, git_failed = _git_ignored_paths(root_real, candidates)
    if git_failed:
        for rel in candidates:
            _add_skipped(skipped, seen_skipped, rel, "git_check_failed")
        return {"copied": [], "skipped": skipped, "count": 0}

    copied = []
    total_bytes = 0
    ignored_count = 0
    for rel in candidates:
        if rel not in ignored:
            _add_skipped(
                skipped, seen_skipped, rel, "tracked_or_not_ignored")
            continue
        ignored_count += 1
        if ignored_count > MAX_WORKTREE_COPY_FILES:
            _add_skipped(skipped, seen_skipped, rel, "too_many")
            continue
        source = root_real / rel
        try:
            source_stat = os.lstat(source)
        except OSError:
            _add_skipped(skipped, seen_skipped, rel, "unreadable")
            continue
        if stat.S_ISLNK(source_stat.st_mode):
            _add_skipped(skipped, seen_skipped, rel, "symlink")
            continue
        if not stat.S_ISREG(source_stat.st_mode):
            _add_skipped(
                skipped, seen_skipped, rel, "not_regular_file")
            continue
        if source_stat.st_size > MAX_WORKTREE_COPY_FILE_BYTES:
            _add_skipped(skipped, seen_skipped, rel, "too_large")
            continue
        remaining_total = MAX_WORKTREE_COPY_TOTAL_BYTES - total_bytes
        if source_stat.st_size > remaining_total:
            _add_skipped(skipped, seen_skipped, rel, "total_too_large")
            continue
        try:
            target_real.mkdir(parents=True, exist_ok=True, mode=0o755)
        except OSError:
            _add_skipped(skipped, seen_skipped, rel, "write_failed")
            continue
        destination, reason = _ensure_target_parent(target_real, rel)
        if destination is None:
            _add_skipped(skipped, seen_skipped, rel, reason)
            continue
        allowed_bytes = min(
            MAX_WORKTREE_COPY_FILE_BYTES, remaining_total)
        status = _copy_regular_file_no_overwrite(
            source, destination, allowed_bytes)
        if status != "copied":
            if status == "too_large" and \
                    allowed_bytes < MAX_WORKTREE_COPY_FILE_BYTES:
                status = "total_too_large"
            _add_skipped(skipped, seen_skipped, rel, status)
            continue
        try:
            total_bytes += os.lstat(destination).st_size
        except OSError:
            total_bytes += source_stat.st_size
        copied.append(rel)
    return {"copied": copied, "skipped": skipped, "count": len(copied)}


def _safe_relative_path(value):
    if not isinstance(value, str):
        return ""
    path = value.strip()
    if not path or "\x00" in path or os.path.isabs(path):
        return ""
    normalized = path.replace("\\", "/")
    if _WINDOWS_ABS_RE.match(normalized):
        return ""
    parts = normalized.split("/")
    if any(part in ("", ".", "..") for part in parts):
        return ""
    return path[:MAX_WORKTREE_INCLUDE_PATTERN_LENGTH]


def summarize_worktree_include(result, limit=WORKTREE_INCLUDE_SUMMARY_LIMIT):
    """Return a bounded, content-free summary suitable for persistence."""
    result = result if isinstance(result, dict) else {}
    raw_copied = result.get("copied")
    raw_copied = raw_copied if isinstance(raw_copied, list) else []
    raw_skipped = result.get("skipped")
    raw_skipped = raw_skipped if isinstance(raw_skipped, list) else []
    try:
        count = int(result.get("copiedCount", result.get("count", 0)) or 0)
    except (TypeError, ValueError):
        count = 0
    try:
        skipped_count = int(
            result.get("skippedCount", len(raw_skipped)) or 0)
    except (TypeError, ValueError):
        skipped_count = len(raw_skipped)
    copied = []
    for item in raw_copied[:max(0, int(limit))]:
        rel = _safe_relative_path(item)
        if rel:
            copied.append(rel)
    skipped = []
    for item in raw_skipped[:max(0, int(limit))]:
        if not isinstance(item, dict):
            continue
        raw_path = item.get("path")
        path = _safe_relative_path(raw_path)
        if not path and isinstance(raw_path, str) and raw_path:
            path = raw_path if raw_path in (
                "<absolute>", "<invalid>", ".",
            ) or raw_path.startswith("../") else "<invalid>"
        reason = str(item.get("reason") or "skipped")[:80]
        skipped.append({"path": path, "reason": reason})
    return {
        "copiedCount": max(count, 0),
        "skippedCount": max(skipped_count, 0),
        "copied": copied,
        "skipped": skipped,
    }
