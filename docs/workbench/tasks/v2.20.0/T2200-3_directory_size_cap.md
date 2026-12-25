# T2200-3 · `_directory_size` 增加遍历文件数上限

## 背景
清理预演用 `code_cleanup._directory_size(path)` 统计可释放工作树体积（`plan.reclaimableBytes`）。当前 `os.walk` 无上限；遇到超大工作树（如带 `node_modules`）会阻塞预演。晨报「建议的下一步」#3。前端文案是「约 X MB」，提前停止得到下界可接受。

## 文件白名单
- `code_cleanup.py`
- `tests/test_worktree_cleanup.py`

不改其它文件；不改变返回值类型（int，字节）、不跟随符号链接（`followlinks=False` + `stat.S_ISREG(os.lstat)`）。

## 要求
1. `code_cleanup.py`：
   - 模块常量 `_DIRECTORY_SIZE_MAX_FILES = 50000`（附一行注释：到达后停止遍历，返回已统计下界）。
   - `_directory_size(path, max_files=_DIRECTORY_SIZE_MAX_FILES)`：
     - 保持现有非法输入（`None`/空串/非字符串/非目录/不存在）返回 0、异常吞掉。
     - 遍历中每统计一个普通文件 `seen += 1` 并把 `st.st_size` 累加；`seen >= max_files` 时立即停止遍历（跳出两层循环，Python 3.9 语法，勿用 3.10+ 特性）。
     - `max_files` 为 `None` 或 ≤0 时视为不限制（仍统计全部），或按你实现写清并在测试覆盖；默认调用 `_directory_size(path)` 行为与之前一致（小目录完整统计）。
   - 调用点 `plan_reclaimable_bytes += _directory_size(...)` 不变。
2. 测试（`tests/test_worktree_cleanup.py`，只用 `tempfile.TemporaryDirectory`）：
   - 现有 `_directory_size` 用例（~898-905 行）保持通过。
   - 新增：目录内 10 个文件各 5 字节 → `_directory_size(root) == 50`，`_directory_size(root, max_files=3) == 15`（不超过上限，下界成立）；`max_files=None` 统计全部 50。
   - 新增/保留：子目录内文件计入、符号链接不跟随（若已有类似用例可复用）。

## 验收命令
- `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup tests.test_stale_worktree_cleanup`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 上限实现说明 / 未完成与风险 / 需主线程接线事项。
